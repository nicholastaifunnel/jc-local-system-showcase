import fs from 'fs';
import path from 'path';
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import { assertSafeId, createLocalId } from './ids';
import {
  HOTSNET_ENGINE_ROOT,
  HOTSNET_LOCKS_ROOT,
  HOTSNET_RUNS_ROOT,
  HOTSNET_RUNTIME_ROOT,
  HOTSNET_VERIFICATIONS_ROOT,
  ensureHotsnetRuntimeDirs,
  isWithin,
  resolveWithin,
} from './paths';
import { readPrepare, rerunPreparedPreflight, writeBatchManifest } from './prepare';
import { largeJobPath, productSafetyForPrepare, readLargeJob } from './large-job-store';
import {
  deferredImageOptimizationItemsForPrepare,
  deferredMissingItemsForPrepare,
  normalizePreflightSummary,
  preflightAllowsProcessing,
  readyItemsForPrepare,
} from './preflight-policy';
import type { PreflightSummary } from './types';

type ManagedMode = 'dry-run' | 'upload' | 'verify-existing';

interface IntegrationRun {
  schemaVersion: 1;
  runId: string;
  prepareId: string;
  exportRunId?: number;
  mode: ManagedMode;
  state: string;
  pid: number | null;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  endedAt?: string;
  exitCode?: number | null;
  sourceManifest: string;
  selectedProductCodes: string[];
  dryRunId?: string;
  lastVerificationId?: string;
  errorMessage?: string;
  prepareSummary?: PreflightSummary;
  deferredMissingImages?: Array<{ productCode: string; productName: string; reason: string }>;
  deferredImageOptimization?: Array<{ productCode: string; productName: string; reason: string }>;
}

function deferredLists(preparedItems: Parameters<typeof deferredMissingItemsForPrepare>[0]) {
  return {
    deferredMissingImages: deferredMissingItemsForPrepare(preparedItems).map((item) => ({
      productCode: item.productCode,
      productName: item.productName ?? item.productCode,
      reason: item.errorMessage || '缺少商品图片',
    })),
    deferredImageOptimization: deferredImageOptimizationItemsForPrepare(preparedItems).map((item) => ({
      productCode: item.productCode,
      productName: item.productName ?? item.productCode,
      reason:
        item.errorMessage ||
        '该商品图片无法在安全限制内完成优化，本次不会进入 Dry Run 或上传。',
    })),
  };
}

const activeChildren = new Map<string, ChildProcess>();

function atomicWrite(filePath: string, value: unknown): void {
  const temporaryPath = `${filePath}.tmp`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(temporaryPath, filePath);
}

function isProcessAlive(pid: number | null | undefined): boolean {
  if (!Number.isInteger(pid) || Number(pid) <= 0) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function integrationPath(runId: string): string {
  return resolveWithin(HOTSNET_RUNS_ROOT, assertSafeId(runId, 'runId'), 'integration.json');
}

function resultsPath(runId: string): string {
  return resolveWithin(HOTSNET_RUNS_ROOT, assertSafeId(runId, 'runId'), 'results.json');
}

function readJsonIfExists<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
}

function writeIntegration(document: IntegrationRun): void {
  document.updatedAt = new Date().toISOString();
  atomicWrite(integrationPath(document.runId), document);
}

function readIntegration(runId: string): IntegrationRun {
  const document = readJsonIfExists<IntegrationRun>(integrationPath(runId));
  if (!document) throw new Error('找不到运行记录。');
  return document;
}

function activeLockPath(): string {
  ensureHotsnetRuntimeDirs();
  return resolveWithin(HOTSNET_LOCKS_ROOT, 'active.json');
}

function acquireActiveLock(runId: string, mode: ManagedMode): void {
  const lockPath = activeLockPath();
  const lock = readJsonIfExists<{ runId: string; pid: number | null; ownerPid?: number | null }>(lockPath);
  if (lock) {
    const integratedParent = lock.runId?.startsWith('large-job-v3-') &&
      fs.existsSync(largeJobPath(lock.runId)) ? readLargeJob(lock.runId) : null;
    const uncertainParent = integratedParent &&
      (integratedParent.state === 'STARTING' || isProcessAlive(integratedParent.pid));
    const legacyRun = lock.runId && !lock.runId.startsWith('large-job-')
      ? readJsonIfExists<{ pid?: number | null }>(integrationPath(lock.runId)) : null;
    if (isProcessAlive(lock.pid) || (lock.pid == null && isProcessAlive(lock.ownerPid)) ||
        uncertainParent || isProcessAlive(legacyRun?.pid)) {
      throw new Error(`已有活动的 Hotsnet 进程：${lock.runId}`);
    }
    fs.unlinkSync(lockPath);
  }
  fs.writeFileSync(
    lockPath,
    `${JSON.stringify({ runId, mode, pid: null, ownerPid: process.pid, acquiredAt: new Date().toISOString() }, null, 2)}\n`,
    { encoding: 'utf8', flag: 'wx' },
  );
}

function updateActiveLock(runId: string, pid: number): void {
  const lockPath = activeLockPath();
  const lock = readJsonIfExists<Record<string, unknown>>(lockPath);
  if (!lock || lock.runId !== runId) throw new Error('活动进程锁不一致。');
  atomicWrite(lockPath, { ...lock, pid });
}

function releaseActiveLock(runId: string): void {
  const lockPath = activeLockPath();
  const lock = readJsonIfExists<{ runId: string }>(lockPath);
  if (lock?.runId === runId) fs.unlinkSync(lockPath);
}

function commandFor(args: string[]): { executable: string; args: string[]; cwd: string } {
  const useFake = process.env.HOTSNET_UPLOADER_FAKE === '1';
  if (useFake) {
    const fakeScript = path.join(process.cwd(), 'tests', 'fixtures', 'fake-hotsnet-uploader.mjs');
    if (!fs.existsSync(fakeScript)) throw new Error('找不到本地 fake uploader。');
    return { executable: process.execPath, args: [fakeScript, ...args], cwd: process.cwd() };
  }
  return { executable: process.execPath, args: ['src/cli.mjs', ...args], cwd: HOTSNET_ENGINE_ROOT };
}

function spawnManaged(document: IntegrationRun, commandArgs: string[]): IntegrationRun {
  acquireActiveLock(document.runId, document.mode);
  try {
    const command = commandFor(commandArgs);
    const useFake = process.env.HOTSNET_UPLOADER_FAKE === '1';
    const child = spawn(command.executable, command.args, {
      cwd: command.cwd,
      shell: false,
      windowsHide: false,
      stdio: ['ignore', 'ignore', useFake ? 'pipe' : 'ignore'],
      env: { ...process.env },
    });
    document.pid = child.pid ?? null;
    document.state = document.mode === 'verify-existing' ? 'VERIFYING' : 'WAITING_FOR_LOGIN';
    document.startedAt = new Date().toISOString();
    document.errorMessage = '';
    writeIntegration(document);
    if (!child.pid) throw new Error('无法取得 uploader 子进程 PID。');
    updateActiveLock(document.runId, child.pid);
    activeChildren.set(document.runId, child);
    let fakeStderr = '';
    if (useFake) {
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => {
        fakeStderr = `${fakeStderr}${chunk}`.slice(-2_000);
      });
    }
    child.once('error', (error) => {
      const latest = readJsonIfExists<IntegrationRun>(integrationPath(document.runId)) ?? document;
      latest.state = 'PROCESS_ERROR';
      latest.errorMessage = error.message;
      latest.endedAt = new Date().toISOString();
      writeIntegration(latest);
      releaseActiveLock(document.runId);
      activeChildren.delete(document.runId);
    });
    child.once('close', (code) => {
      const latest = readJsonIfExists<IntegrationRun>(integrationPath(document.runId)) ?? document;
      latest.exitCode = code;
      latest.endedAt = new Date().toISOString();
      const results = readJsonIfExists<{ state?: string }>(resultsPath(document.runId));
      latest.state = results?.state ?? (code === 0 ? 'EXITED' : 'PROCESS_ERROR');
      if (code !== 0 && !latest.errorMessage) {
        latest.errorMessage = useFake && fakeStderr.trim()
          ? `测试 uploader：${fakeStderr.trim()}`
          : `Uploader 进程退出码：${code}`;
      }
      writeIntegration(latest);
      releaseActiveLock(document.runId);
      activeChildren.delete(document.runId);
    });
    return document;
  } catch (error) {
    releaseActiveLock(document.runId);
    throw error;
  }
}

function assertPreflightReady(prepareId: string): ReturnType<typeof readPrepare> {
  const prepared = readPrepare(prepareId);
  const current = normalizePreflightSummary(rerunPreparedPreflight(prepareId));
  if (prepared.state !== 'READY' || current.blockedItems > 0) {
    throw new Error('Preflight 存在 BLOCKED 商品，禁止启动浏览器。');
  }
  if (!preflightAllowsProcessing(current)) throw new Error('没有可处理商品。');
  if (readyItemsForPrepare(prepared.items).length !== current.readyItems) {
    throw new Error('Prepare READY 集合与当前 Preflight 不一致，禁止启动浏览器。');
  }
  return prepared;
}

function completedSuccessCodes(prepareId: string): Set<string> {
  const safety = productSafetyForPrepare(prepareId);
  const codes = new Set<string>();
  for (const [productCode, value] of safety) {
    if (value.status === 'SUCCESS' || value.status === 'MANUALLY_CONFIRMED_SUCCESS') codes.add(productCode);
  }
  return codes;
}

function hasSavedUnverified(prepareId: string): boolean {
  if (!fs.existsSync(HOTSNET_RUNS_ROOT)) return false;
  for (const entry of fs.readdirSync(HOTSNET_RUNS_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const integration = readJsonIfExists<IntegrationRun>(path.join(HOTSNET_RUNS_ROOT, entry.name, 'integration.json'));
    if (!integration || integration.prepareId !== prepareId) continue;
    const results = readJsonIfExists<{ items?: Array<{ status: string }> }>(
      path.join(HOTSNET_RUNS_ROOT, entry.name, 'results.json'),
    );
    if ((results?.items ?? []).some((item) => item.status === 'SAVED_UNVERIFIED')) return true;
  }
  return false;
}

function reusableDryRun(prepareId: string): IntegrationRun | null {
  if (!fs.existsSync(HOTSNET_RUNS_ROOT)) return null;
  const candidates: IntegrationRun[] = [];
  for (const entry of fs.readdirSync(HOTSNET_RUNS_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const integration = readJsonIfExists<IntegrationRun>(
      path.join(HOTSNET_RUNS_ROOT, entry.name, 'integration.json'),
    );
    if (integration?.prepareId === prepareId && integration.mode === 'dry-run') candidates.push(integration);
  }
  return candidates.sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0] ?? null;
}

export function uploaderHealth(): {
  ready: boolean;
  dependenciesInstalled: boolean;
  chromiumAvailable: boolean;
  message: string;
} {
  if (process.env.HOTSNET_UPLOADER_FAKE === '1') {
    return { ready: true, dependenciesInstalled: true, chromiumAvailable: true, message: '测试 adapter 已就绪。' };
  }
  const dependenciesInstalled = fs.existsSync(path.join(HOTSNET_ENGINE_ROOT, 'node_modules', 'playwright'));
  let chromiumAvailable = false;
  if (dependenciesInstalled) {
    const probe = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', "import('playwright').then(({chromium})=>{import('node:fs').then(fs=>process.exit(fs.existsSync(chromium.executablePath())?0:2))})"],
      { cwd: HOTSNET_ENGINE_ROOT, shell: false, windowsHide: true, timeout: 15_000 },
    );
    chromiumAvailable = probe.status === 0;
  }
  const ready = dependenciesInstalled && chromiumAvailable;
  return {
    ready,
    dependenciesInstalled,
    chromiumAvailable,
    message: ready ? '上传引擎已就绪。' : '请先运行 install.bat 安装上传引擎依赖和 Chromium。',
  };
}

export function startDryRun(rawPrepareId: unknown): IntegrationRun {
  const prepareId = assertSafeId(rawPrepareId, 'prepareId');
  const existing = reusableDryRun(prepareId);
  if (existing) return existing;
  const prepared = assertPreflightReady(prepareId);
  if (!uploaderHealth().ready) throw new Error(uploaderHealth().message);
  const runId = createLocalId('run');
  const priorSafety = productSafetyForPrepare(prepareId);
  const readyItems = readyItemsForPrepare(prepared.items).filter((item) => !priorSafety.has(item.productCode));
  if (readyItems.length === 0) {
    throw new Error('没有可处理商品；READY 商品均已成功或处于禁止自动重试状态。');
  }
  const manifestPath = writeBatchManifest(prepared, runId, readyItems.map((item) => item.productCode));
  const now = new Date().toISOString();
  const document: IntegrationRun = {
    schemaVersion: 1,
    runId,
    prepareId,
    exportRunId: prepared.exportRunId,
    mode: 'dry-run',
    state: 'CREATED',
    pid: null,
    createdAt: now,
    updatedAt: now,
    sourceManifest: manifestPath,
    selectedProductCodes: readyItems.map((item) => item.productCode),
    prepareSummary: prepared.preflight,
    ...deferredLists(prepared.items),
  };
  return spawnManaged(document, [
    'run', '--manifest', manifestPath, '--dry-run', '--runtime-root', HOTSNET_RUNTIME_ROOT,
    '--run-id', runId, '--login-timeout', '600',
  ]);
}

export function startUpload(input: {
  prepareId: unknown;
  dryRunId: unknown;
  productCodes: unknown;
  confirmUpload: unknown;
  importConfirmed: unknown;
}): IntegrationRun {
  const prepareId = assertSafeId(input.prepareId, 'prepareId');
  const dryRunId = assertSafeId(input.dryRunId, 'dryRunId');
  if (input.confirmUpload !== 'UPLOAD') throw new Error('必须输入 UPLOAD 才能真实上传。');
  if (input.importConfirmed !== true) {
    throw new Error('必须确认已将同一份 Live_Import.xlsx 导入直播系统。');
  }
  if (!Array.isArray(input.productCodes)) throw new Error('productCodes 必须是数组。');
  const productCodes = input.productCodes.map((code) => String(code).trim());
  if (productCodes.length < 1 || productCodes.length > 10) throw new Error('真实上传每批必须选择 1-10 件。');
  if (new Set(productCodes).size !== productCodes.length || productCodes.some((code) => !code)) {
    throw new Error('上传商品编号不能为空或重复。');
  }
  const prepared = assertPreflightReady(prepareId);
  if (!uploaderHealth().ready) throw new Error(uploaderHealth().message);
  if (hasSavedUnverified(prepareId)) throw new Error('当前 Prepare 存在 SAVED_UNVERIFIED，必须人工核对后才能继续。');

  const dryIntegration = readIntegration(dryRunId);
  const dryResults = readJsonIfExists<{ state?: string; items?: Array<{ productCode: string; status: string }> }>(
    resultsPath(dryRunId),
  );
  if (dryIntegration.prepareId !== prepareId || dryIntegration.mode !== 'dry-run') {
    throw new Error('Dry Run 不属于当前 prepareId。');
  }
  if (dryResults?.state !== 'COMPLETED') throw new Error('Dry Run 尚未完成。');
  const dryStatuses = new Map((dryResults.items ?? []).map((item) => [item.productCode, item.status]));
  for (const code of productCodes) {
    if (dryStatuses.get(code) !== 'MATCHED') throw new Error(`商品 ${code} 未通过 Dry Run MATCHED。`);
  }
  const priorSuccess = completedSuccessCodes(prepareId);
  const alreadySuccessful = productCodes.filter((code) => priorSuccess.has(code));
  if (alreadySuccessful.length) throw new Error(`SUCCESS 商品禁止再次上传：${alreadySuccessful.join(', ')}`);

  const runId = createLocalId('run');
  const manifestPath = writeBatchManifest(prepared, runId, productCodes);
  const now = new Date().toISOString();
  const document: IntegrationRun = {
    schemaVersion: 1,
    runId,
    prepareId,
    exportRunId: prepared.exportRunId,
    mode: 'upload',
    state: 'CREATED',
    pid: null,
    createdAt: now,
    updatedAt: now,
    sourceManifest: manifestPath,
    selectedProductCodes: productCodes,
    dryRunId,
    prepareSummary: prepared.preflight,
    ...deferredLists(prepared.items),
  };
  return spawnManaged(document, [
    'run', '--manifest', manifestPath, '--upload', '--confirm-upload', 'UPLOAD',
    '--limit', String(productCodes.length), '--runtime-root', HOTSNET_RUNTIME_ROOT,
    '--run-id', runId, '--login-timeout', '600',
  ]);
}

export function getRun(rawRunId: unknown): Record<string, unknown> {
  const runId = assertSafeId(rawRunId, 'runId');
  const integration = readIntegration(runId);
  const results = readJsonIfExists<Record<string, unknown>>(resultsPath(runId));
  const alive = isProcessAlive(integration.pid);
  let effectiveState = String(results?.state ?? integration.state);
  if (!alive && ['WAITING_FOR_LOGIN', 'RUNNING', 'UPLOADING', 'VERIFYING'].includes(effectiveState)) {
    effectiveState = 'INTERRUPTED';
  }
  const productSafety = productSafetyForPrepare(integration.prepareId);
  return {
    ...integration,
    effectiveState,
    processAlive: alive,
    results,
    recordPath: path.dirname(resultsPath(runId)),
    successfulProductCodesForPrepare: [...completedSuccessCodes(integration.prepareId)],
    blockedProductCodesForPrepare: [...productSafety.entries()]
      .filter(([, value]) => value.saveAttempted && !['SUCCESS', 'MANUALLY_CONFIRMED_SUCCESS'].includes(value.status))
      .map(([productCode]) => productCode),
    prepareHasSavedUnverified: hasSavedUnverified(integration.prepareId),
  };
}

export function stopRun(rawRunId: unknown): Record<string, unknown> {
  const runId = assertSafeId(rawRunId, 'runId');
  const integration = readIntegration(runId);
  if (!isProcessAlive(integration.pid)) throw new Error('Uploader 进程已停止。');
  const controlPath = resolveWithin(HOTSNET_RUNS_ROOT, runId, 'control.json');
  atomicWrite(controlPath, { action: 'stop', updatedAt: new Date().toISOString() });
  integration.state = 'STOP_REQUESTED';
  writeIntegration(integration);
  return getRun(runId);
}

function resumeRunInternal(rawRunId: unknown, retryFailed: boolean): IntegrationRun {
  const runId = assertSafeId(rawRunId, 'runId');
  const integration = readIntegration(runId);
  if (isProcessAlive(integration.pid)) throw new Error('运行仍在活动中。');
  const results = readJsonIfExists<{
    mode?: string;
    state?: string;
    items?: Array<{ saveAttempted?: boolean; status?: string }>;
  }>(resultsPath(runId));
  if (!results) throw new Error('找不到可恢复的 results.json。');
  if ((results.items ?? []).some((item) => item.status === 'SAVED_UNVERIFIED')) {
    throw new Error('SAVED_UNVERIFIED 禁止自动恢复或重试。');
  }
  if (retryFailed) {
    const retryable = (results.items ?? []).some(
      (item) => item.status === 'FAILED' && item.saveAttempted !== true,
    );
    if (!retryable) throw new Error('没有可安全重试的 FAILED 项目。');
  } else {
    const resumableStates = new Set([
      'STOPPED_SAFELY',
      'PAUSED_AUTHENTICATION',
      'PAUSED_FAILURE_LIMIT',
      'PAUSED_UPLOAD_FAILURE',
      'PAUSED_UPLOAD_SAFETY_CHECK',
      'FAILED_TO_START',
      'RUNNING',
    ]);
    if (!resumableStates.has(String(results.state ?? ''))) {
      throw new Error(`当前状态不允许恢复：${results.state ?? 'UNKNOWN'}`);
    }
  }
  const controlPath = resolveWithin(HOTSNET_RUNS_ROOT, runId, 'control.json');
  atomicWrite(controlPath, { action: 'run', updatedAt: new Date().toISOString() });
  const args = ['resume', '--run-id', runId, '--runtime-root', HOTSNET_RUNTIME_ROOT, '--login-timeout', '600'];
  if (retryFailed) args.push('--retry-failed');
  if (integration.mode === 'upload') args.push('--confirm-upload', 'UPLOAD');
  return spawnManaged(integration, args);
}

export function resumeRun(rawRunId: unknown): IntegrationRun {
  return resumeRunInternal(rawRunId, false);
}

export function retryFailedRun(rawRunId: unknown): IntegrationRun {
  return resumeRunInternal(rawRunId, true);
}

export function verifyExistingRun(rawRunId: unknown): { verificationId: string; run: IntegrationRun } {
  const runId = assertSafeId(rawRunId, 'runId');
  const integration = readIntegration(runId);
  const results = readJsonIfExists<{ items?: Array<{ saveAttempted?: boolean; status?: string }> }>(resultsPath(runId));
  if (!results) throw new Error('找不到运行结果。');
  if (integration.mode !== 'upload') throw new Error('只读重新验证仅适用于真实上传运行。');
  if (!(results.items ?? []).some((item) => item.saveAttempted === true)) {
    throw new Error('当前运行没有已执行保存的商品，无需只读重新验证。');
  }
  const verificationId = createLocalId('verify');
  integration.lastVerificationId = verificationId;
  writeIntegration(integration);
  const commandArgs = [
    'verify-existing', '--manifest', integration.sourceManifest, '--runtime-root', HOTSNET_RUNTIME_ROOT,
    '--verification-id', verificationId, '--login-timeout', '600',
  ];
  const verificationRun: IntegrationRun = {
    ...integration,
    runId: verificationId,
    mode: 'verify-existing',
    state: 'CREATED',
    pid: null,
    startedAt: undefined,
    endedAt: undefined,
    exitCode: undefined,
  };
  const run = spawnManaged(verificationRun, commandArgs);
  return { verificationId, run };
}

export function readVerification(rawVerificationId: unknown): Record<string, unknown> {
  const verificationId = assertSafeId(rawVerificationId, 'verificationId');
  const filePath = resolveWithin(HOTSNET_VERIFICATIONS_ROOT, verificationId, 'verification.json');
  if (!fs.existsSync(filePath)) throw new Error('找不到只读验证记录。');
  if (!isWithin(HOTSNET_VERIFICATIONS_ROOT, filePath)) throw new Error('验证路径不合法。');
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
}

export function activeProcessSummary(): Record<string, unknown> | null {
  const lock = readJsonIfExists<Record<string, unknown>>(activeLockPath());
  if (!lock) return null;
  const pid = Number(lock.pid);
  if (!isProcessAlive(pid)) return { ...lock, stale: true };
  return { ...lock, stale: false };
}
