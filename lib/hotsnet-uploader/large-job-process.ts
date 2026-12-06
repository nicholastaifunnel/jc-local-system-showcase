import fs from 'fs';
import path from 'path';
import { spawn, type ChildProcess } from 'child_process';
import { assertSafeId } from './ids';
import {
  HOTSNET_ENGINE_ROOT,
  HOTSNET_LOCKS_ROOT,
  HOTSNET_RUNS_ROOT,
  HOTSNET_RUNTIME_ROOT,
  ensureHotsnetRuntimeDirs,
  resolveWithin,
} from './paths';
import {
  appendLargeJobEvent,
  assertLargeJobSourceStillValid,
  createIntegratedLargeJob,
  findBlockingLargeJob,
  largeJobPath,
  readLargeJob,
  updateLargeJob,
  writeLargeJob,
  withIntegratedStartLease,
} from './large-job-store';
import { verifyExistingRun } from './process-manager';
import type { LargeJobChildBatch, LargeJobDocument, LargeJobStatus } from './types';

type ResultItem = {
  productCode: string;
  status: string;
  saveAttempted?: boolean;
  saveAttemptCount?: number;
  [key: string]: unknown;
};

type ResultsDocument = {
  state?: string;
  items?: ResultItem[];
  updatedAt?: string;
};

const activeLargeChildren = new Map<string, ChildProcess>();
const ACTIVE_STATES = new Set<LargeJobStatus>(['RUNNING', 'STOP_REQUESTED']);

function atomicWrite(filePath: string, value: unknown): void {
  const temporaryPath = `${filePath}.tmp`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(temporaryPath, filePath);
}

function readJsonIfExists<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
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

function globalLockPath(): string {
  ensureHotsnetRuntimeDirs();
  return resolveWithin(HOTSNET_LOCKS_ROOT, 'active.json');
}

function acquireGlobalLock(largeJobId: string): void {
  const filePath = globalLockPath();
  const current = readJsonIfExists<{ runId?: string; pid?: number | null; ownerPid?: number | null }>(filePath);
  if (current) {
    const integratedParent = current.runId?.startsWith('large-job-v3-') &&
      fs.existsSync(largeJobPath(current.runId)) ? readLargeJob(current.runId) : null;
    const uncertainParent = integratedParent &&
      (integratedParent.state === 'STARTING' || isProcessAlive(integratedParent.pid));
    const legacyRunPath = current.runId && !current.runId.startsWith('large-job-')
      ? resolveWithin(HOTSNET_RUNS_ROOT, assertSafeId(current.runId, 'runId'), 'integration.json') : null;
    const legacyRun = legacyRunPath ? readJsonIfExists<{ pid?: number | null }>(legacyRunPath) : null;
    // ownerPid covers the short pre-spawn gap only. Once a child PID was recorded,
    // a dead child makes this lock stale even if the API process is still alive.
    if (isProcessAlive(current.pid) || (current.pid == null && isProcessAlive(current.ownerPid)) ||
        uncertainParent || isProcessAlive(legacyRun?.pid)) {
      throw new Error(`已有活动或启动状态不确定的 Hotsnet 进程：${current.runId ?? 'unknown'}`);
    }
    fs.unlinkSync(filePath);
  }
  fs.writeFileSync(
    filePath,
    `${JSON.stringify({ runId: largeJobId, mode: 'large-upload', pid: null, ownerPid: process.pid, acquiredAt: new Date().toISOString() }, null, 2)}\n`,
    { encoding: 'utf8', flag: 'wx' },
  );
}

function updateGlobalLock(largeJobId: string, pid: number): void {
  const filePath = globalLockPath();
  const current = readJsonIfExists<Record<string, unknown>>(filePath);
  if (!current || current.runId !== largeJobId) throw new Error('父任务活动锁不一致。');
  atomicWrite(filePath, { ...current, pid });
}

function releaseGlobalLock(largeJobId: string): void {
  const filePath = globalLockPath();
  const current = readJsonIfExists<{ runId?: string }>(filePath);
  if (current?.runId === largeJobId) fs.unlinkSync(filePath);
}

function childResults(batch: LargeJobChildBatch): ResultsDocument | null {
  return readJsonIfExists<ResultsDocument>(resolveWithin(HOTSNET_RUNS_ROOT, batch.runId, 'results.json'));
}

function aggregate(document: LargeJobDocument): {
  batches: Array<LargeJobChildBatch & { results: ResultsDocument | null }>;
  items: ResultItem[];
  completedCount: number;
  successCount: number;
  failedCount: number;
  savedUnverifiedCount: number;
  skippedCount: number;
} {
  const resultByCode = new Map<string, ResultItem>();
  const batches = document.batchPlan.map((batch) => {
    const results = childResults(batch);
    const items = results?.items ?? [];
    for (const item of items) resultByCode.set(item.productCode, item);
    const terminal = items.filter((item) =>
      [
        'SUCCESS',
        'MANUALLY_CONFIRMED_SUCCESS',
        'SAVED_UNVERIFIED',
        'FAILED',
        'FAILED_MANUAL',
        'SKIPPED',
        'SKIPPED_EXISTING_SUCCESS',
      ].includes(item.status),
    );
    return {
      ...batch,
      state: results?.state ?? batch.state,
      completedCount: terminal.length,
      successCount: items.filter((item) => ['SUCCESS', 'MANUALLY_CONFIRMED_SUCCESS'].includes(item.status)).length,
      failedCount: items.filter((item) => item.status === 'FAILED' || item.status === 'FAILED_MANUAL').length,
      savedUnverifiedCount: items.filter((item) => item.status === 'SAVED_UNVERIFIED').length,
      skippedCount: items.filter((item) => item.status === 'SKIPPED' || item.status === 'SKIPPED_EXISTING_SUCCESS').length,
      results,
    };
  });
  const items = document.selectedProductCodes.map((productCode) =>
    resultByCode.get(productCode) ?? { productCode, status: 'PENDING', saveAttempted: false, saveAttemptCount: 0 },
  );
  return {
    batches,
    items,
    completedCount: items.filter((item) =>
      [
        'SUCCESS',
        'MANUALLY_CONFIRMED_SUCCESS',
        'SAVED_UNVERIFIED',
        'FAILED',
        'FAILED_MANUAL',
        'SKIPPED',
        'SKIPPED_EXISTING_SUCCESS',
      ].includes(item.status),
    ).length,
    successCount: items.filter((item) => ['SUCCESS', 'MANUALLY_CONFIRMED_SUCCESS'].includes(item.status)).length,
    failedCount: items.filter((item) => item.status === 'FAILED' || item.status === 'FAILED_MANUAL').length,
    savedUnverifiedCount: items.filter((item) => item.status === 'SAVED_UNVERIFIED').length,
    skippedCount: items.filter((item) => item.status === 'SKIPPED' || item.status === 'SKIPPED_EXISTING_SUCCESS').length,
  };
}

function hasUnsafeSavedItem(items: ResultItem[]): boolean {
  return items.some(
    (item) =>
      item.saveAttempted === true &&
      !['SUCCESS', 'MANUALLY_CONFIRMED_SUCCESS'].includes(item.status),
  );
}

function commandForLargeJob(action: 'start' | 'resume' | 'retry-safe-failed', document: LargeJobDocument) {
  const common = [
    '--large-job', largeJobPath(document.largeJobId),
    '--runtime-root', HOTSNET_RUNTIME_ROOT,
    '--action', action,
    '--confirm-upload', 'UPLOAD',
    '--login-timeout', '600',
    '--item-delay-ms', '250',
  ];
  if (process.env.HOTSNET_UPLOADER_FAKE === '1') {
    const script = path.join(process.cwd(), 'tests', 'fixtures', 'fake-hotsnet-large-job.mjs');
    if (!fs.existsSync(script)) throw new Error('找不到本地 fake large job uploader。');
    return { executable: process.execPath, args: [script, ...common], cwd: process.cwd(), fake: true };
  }
  return {
    executable: process.execPath,
    args: ['src/large-job-cli.mjs', ...common],
    cwd: HOTSNET_ENGINE_ROOT,
    fake: false,
  };
}

function spawnLargeJob(
  document: LargeJobDocument,
  action: 'start' | 'resume' | 'retry-safe-failed',
  integrated = false,
): LargeJobDocument {
  acquireGlobalLock(document.largeJobId);
  try {
    if (integrated) {
      document.state = 'STARTING';
      document.pauseReason = 'Coordinator 正在启动；若进程中断且 PID 未记录，不会自动重启。';
      writeLargeJob(document);
      appendLargeJobEvent(document.largeJobId, 'COORDINATOR_STARTING');
    }
    const command = commandForLargeJob(action, document);
    const child = spawn(command.executable, command.args, {
      cwd: command.cwd,
      shell: false,
      windowsHide: command.fake,
      stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...process.env },
    });
    if (!child.pid) throw new Error('无法取得父任务 coordinator PID。');
    document.pid = child.pid;
    document.startedAt ||= new Date().toISOString();
    document.stopRequested = false;
    // Coordinator starts as RUNNING; only the engine/fake may enter WAITING_FOR_LOGIN
    // when authentication is actually required. Spawning as WAITING_FOR_LOGIN races the
    // E2E resume path (UI thinks login is needed while the child is still starting).
    document.state = 'RUNNING';
    document.pauseReason = '';
    writeLargeJob(document);
    appendLargeJobEvent(document.largeJobId, 'COORDINATOR_STARTED', { pid: child.pid, action });
    updateGlobalLock(document.largeJobId, child.pid);
    activeLargeChildren.set(document.largeJobId, child);
    let stderr = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-4_000);
    });
    child.once('error', (error) => {
      const latest = readLargeJob(document.largeJobId);
      const evidence = aggregate(latest);
      latest.state = hasUnsafeSavedItem(evidence.items)
        ? 'NEEDS_ATTENTION'
        : evidence.items.some((item) => item.saveAttempted === true)
          ? 'INTERRUPTED'
          : 'FAILED_BEFORE_WRITE';
      latest.pauseReason = error.message;
      latest.pid = null;
      writeLargeJob(latest);
      appendLargeJobEvent(latest.largeJobId, 'COORDINATOR_ERROR', { error: error.message });
      releaseGlobalLock(latest.largeJobId);
      activeLargeChildren.delete(latest.largeJobId);
    });
    child.once('close', (code) => {
      const latest = readLargeJob(document.largeJobId);
      if (ACTIVE_STATES.has(latest.state)) {
        const evidence = aggregate(latest);
        latest.state = hasUnsafeSavedItem(evidence.items) ? 'NEEDS_ATTENTION' : 'INTERRUPTED';
        latest.pauseReason = stderr.trim() || `Coordinator 异常结束，退出码 ${code ?? 'unknown'}。`;
      }
      latest.pid = null;
      writeLargeJob(latest);
      appendLargeJobEvent(latest.largeJobId, 'COORDINATOR_EXITED', { code, state: latest.state });
      releaseGlobalLock(latest.largeJobId);
      activeLargeChildren.delete(latest.largeJobId);
    });
    return document;
  } catch (error) {
    // Once an integrated parent enters STARTING, spawn may have succeeded even
    // when persisting its PID failed. Keep the lock until a human reconciles
    // that uncertain window; releasing it could start a second browser.
    if (!integrated) releaseGlobalLock(document.largeJobId);
    throw error;
  }
}

export function startLargeJob(input: {
  largeJobId: unknown;
  confirmUpload: unknown;
  importConfirmed: unknown;
}): LargeJobDocument & { recoveredExisting?: boolean } {
  const document = readLargeJob(input.largeJobId);
  if (document.schemaVersion === 3) throw new Error('Integrated 父任务必须通过单次启动接口。');
  if (input.confirmUpload !== 'UPLOAD') throw new Error('必须输入 UPLOAD 才能启动真实上传。');
  if (input.importConfirmed !== true) {
    throw new Error('必须确认已将同一份 Live_Import.xlsx 导入直播系统。');
  }
  // Idempotent re-submit while the same job is already active.
  if (
    ['RUNNING', 'STOP_REQUESTED', 'WAITING_FOR_LOGIN'].includes(document.state) &&
    isProcessAlive(document.pid)
  ) {
    return { ...document, recoveredExisting: true };
  }
  if (document.state !== 'WAITING_CONFIRMATION' && document.state !== 'PREPARED') {
    throw new Error(`当前父任务状态不允许启动：${document.state}`);
  }
  const blocking = findBlockingLargeJob(document.largeJobId);
  if (blocking) {
    throw new Error(
      `已有活动中的大批量任务：${blocking.largeJobId}（状态 ${blocking.state}）。请先停止或完成该任务后再启动新任务。历史 NEEDS_ATTENTION 不会阻断新任务。`,
    );
  }
  assertLargeJobSourceStillValid(document);
  return spawnLargeJob(document, 'start');
}

export function startIntegratedLargeJob(input: {
  prepareId: unknown;
  productCodes: unknown;
  confirmUpload: unknown;
  importConfirmed: unknown;
}): LargeJobDocument & { recoveredExisting?: boolean } {
  if (input.confirmUpload !== 'UPLOAD') throw new Error('必须由明确的审核并上传操作提交 UPLOAD 标记。');
  if (input.importConfirmed !== true) throw new Error('必须确认已将同一份 Live_Import.xlsx 导入直播系统。');
  const planned = createIntegratedLargeJob(input);
  return withIntegratedStartLease(planned.largeJobId, () => {
    const document = readLargeJob(planned.largeJobId);
    if (document.schemaVersion !== 3 || document.validationMode !== 'inline-exact-match') {
      throw new Error('Integrated 父任务 schema 不合法。');
    }
    if (document.state !== 'PREPARED') {
      return { ...document, recoveredExisting: true };
    }
    if (document.pid !== null) throw new Error('PREPARED 父任务存在 PID，禁止再次启动。');
    const blocking = findBlockingLargeJob(document.largeJobId);
    if (blocking) throw new Error(`已有活动中的大批量任务：${blocking.largeJobId}`);
    assertLargeJobSourceStillValid(document);
    return { ...spawnLargeJob(document, 'start', true), recoveredExisting: Boolean(planned.recoveredExisting) };
  });
}

export function getLargeJob(rawLargeJobId: unknown): Record<string, unknown> {
  let document = readLargeJob(rawLargeJobId);
  const processAlive = isProcessAlive(document.pid);
  if (!processAlive && ACTIVE_STATES.has(document.state)) {
    const evidence = aggregate(document);
    const bestEffort = document.itemFailurePolicy === 'best-effort-continue';
    const unsafeHistorical = !bestEffort && hasUnsafeSavedItem(evidence.items);
    const stopRequested = document.stopRequested === true || document.state === 'STOP_REQUESTED';
    document = updateLargeJob(
      document.largeJobId,
      {
        state: stopRequested
          ? 'STOPPED'
          : unsafeHistorical
            ? 'NEEDS_ATTENTION'
            : 'INTERRUPTED',
        pauseReason: stopRequested
          ? '用户已请求安全停止。'
          : unsafeHistorical
            ? 'Coordinator 已中断，且当前证据显示已有 saveAttempted=true 项目。禁止自动重做。'
            : 'Coordinator PID 已不存在，父任务已标记 INTERRUPTED。',
        pid: null,
      },
      stopRequested ? 'STALE_PID_AFTER_STOP' : 'STALE_PID_DETECTED',
    );
  }
  const evidence = aggregate(document);
  return {
    ...document,
    frozenMaxItems: document.maxItems ?? document.totalItems,
    frozenMaxChildBatches: document.maxChildBatches ?? document.childBatchCount,
    frozenChildBatchSize: document.childBatchSize ?? Math.max(...document.batchPlan.map((batch) => batch.itemCount), 1),
    effectiveState: document.state,
    processAlive,
    recordPath: path.dirname(largeJobPath(document.largeJobId)),
    batches: evidence.batches,
    items: evidence.items,
    completedCount: evidence.completedCount,
    successCount: evidence.successCount,
    failedCount: evidence.failedCount,
    savedUnverifiedCount: evidence.savedUnverifiedCount,
    skippedCount: evidence.skippedCount,
  };
}

export function stopLargeJob(rawLargeJobId: unknown): Record<string, unknown> {
  const document = readLargeJob(rawLargeJobId);
  if (!isProcessAlive(document.pid)) throw new Error('父任务 coordinator 已停止。');
  const batch = document.batchPlan.find((item) => item.batchNumber === document.currentChildBatch);
  if (batch) {
    atomicWrite(resolveWithin(HOTSNET_RUNS_ROOT, batch.runId, 'control.json'), {
      action: 'stop',
      updatedAt: new Date().toISOString(),
    });
  }
  updateLargeJob(
    document.largeJobId,
    { stopRequested: true, state: 'STOP_REQUESTED' },
    'STOP_REQUESTED',
  );
  return getLargeJob(document.largeJobId);
}

function resumeLargeJob(
  rawLargeJobId: unknown,
  action: 'resume' | 'retry-safe-failed',
): LargeJobDocument {
  const document = readLargeJob(rawLargeJobId);
  if (isProcessAlive(document.pid)) throw new Error('父任务仍在活动中。');
  if (
    ![
      'STOPPED',
      'INTERRUPTED',
      'PAUSED',
      'WAITING_FOR_LOGIN',
      'NEEDS_ATTENTION',
      'FAILED_BEFORE_WRITE',
      'FAILED_FATAL',
    ].includes(document.state)
  ) {
    throw new Error(`当前父任务状态不允许恢复：${document.state}`);
  }
  const evidence = aggregate(document);
  const bestEffort = document.itemFailurePolicy === 'best-effort-continue';
  // Historical jobs (no best-effort policy) keep the old hard gate around SAVED_UNVERIFIED.
  if (!bestEffort && (hasUnsafeSavedItem(evidence.items) || evidence.savedUnverifiedCount > 0)) {
    throw new Error('存在 saveAttempted=true 或 SAVED_UNVERIFIED 项目，禁止自动恢复或重试。');
  }
  if (action === 'retry-safe-failed' && !evidence.items.some((item) => item.status === 'FAILED' && item.saveAttempted !== true)) {
    throw new Error('没有可安全重试的 FAILED 项目。FAILED_MANUAL 与 SAVED_UNVERIFIED 禁止自动重试。');
  }
  const blocking = findBlockingLargeJob(document.largeJobId);
  if (blocking) throw new Error(`已有未结束的大批量任务：${blocking.largeJobId}`);
  assertLargeJobSourceStillValid(document);
  document.stopRequested = false;
  document.state = 'INTERRUPTED';
  document.pauseReason = '';
  writeLargeJob(document);
  return spawnLargeJob(document, action);
}

export function resumeLargeUploadJob(rawLargeJobId: unknown): LargeJobDocument {
  return resumeLargeJob(rawLargeJobId, 'resume');
}

export function retrySafeFailedLargeJob(rawLargeJobId: unknown): LargeJobDocument {
  return resumeLargeJob(rawLargeJobId, 'retry-safe-failed');
}

export function verifyExistingLargeJob(rawLargeJobId: unknown): { verificationId: string } {
  const document = readLargeJob(rawLargeJobId);
  if (isProcessAlive(document.pid)) throw new Error('父任务仍在活动中，禁止同时启动只读验证。');
  const batches = [...document.batchPlan].reverse();
  const batch = batches.find((candidate) =>
    (childResults(candidate)?.items ?? []).some((item) => item.saveAttempted === true),
  );
  if (!batch) throw new Error('父任务没有已执行保存的商品，无需只读重新验证。');
  const result = verifyExistingRun(batch.runId);
  appendLargeJobEvent(document.largeJobId, 'READ_ONLY_VERIFICATION_STARTED', {
    childRunId: batch.runId,
    verificationId: result.verificationId,
  });
  return { verificationId: result.verificationId };
}

export function largeJobProcessAlive(largeJobId: string): boolean {
  return isProcessAlive(readLargeJob(assertSafeId(largeJobId, 'largeJobId')).pid);
}
