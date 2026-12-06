import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { assertSafeId, createLocalId } from './ids';
import {
  HOTSNET_LARGE_JOBS_ROOT,
  HOTSNET_LOCKS_ROOT,
  HOTSNET_PREPARED_ROOT,
  HOTSNET_RUNS_ROOT,
  HOTSNET_RUNTIME_ROOT,
  ensureHotsnetRuntimeDirs,
  isWithin,
  resolveWithin,
} from './paths';
import { readPrepare, rerunPreparedPreflight, writeBatchManifest } from './prepare';
import type {
  LargeJobChildBatch,
  LargeJobDocument,
  LargeJobStatus,
  PrepareDocument,
} from './types';
import {
  deferredImageOptimizationItemsForPrepare,
  deferredMissingItemsForPrepare,
  normalizePreflightSummary,
  preflightAllowsProcessing,
  readyItemsForPrepare,
} from './preflight-policy';

export const LARGE_JOB_MAX_ITEMS = 200;
export const CHILD_BATCH_MAX_ITEMS = 10;
export const LARGE_JOB_MAX_CHILD_BATCHES = 20;

/** Hard-block: another coordinator owns or is about to own the browser. */
const HARD_BLOCKING_STATES = new Set<LargeJobStatus>([
  'STARTING',
  'RUNNING',
  'STOP_REQUESTED',
  'WAITING_FOR_LOGIN',
]);

/** Soft-block only while the coordinator PID is still alive. */
const SOFT_BLOCKING_STATES = new Set<LargeJobStatus>([
  'PAUSED',
  'INTERRUPTED',
  'STOPPED',
]);

function isCoordinatorPidAlive(pid: number | null | undefined): boolean {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function largeJobIdempotencyKey(input: {
  prepareId: string;
  dryRunId: string;
  exportRunId: number;
  productCodes: string[];
  itemFailurePolicy?: string;
  manifestOrDryRunToken?: string;
}): string {
  const codes = [...input.productCodes].map((code) => code.trim()).filter(Boolean).sort();
  const policy = input.itemFailurePolicy ?? 'best-effort-continue';
  const dry = input.manifestOrDryRunToken ?? input.dryRunId;
  return [
    input.prepareId,
    String(input.exportRunId),
    dry,
    policy,
    codes.join('|'),
  ].join('::');
}

type RunIntegration = {
  runId: string;
  prepareId: string;
  mode: string;
};

type RunResultItem = {
  productCode: string;
  status: string;
  saveAttempted?: boolean;
};

type RunResults = {
  state?: string;
  items?: RunResultItem[];
};

export type SelectionCandidate = {
  productCode: string;
  prepareId: string;
  exportRunId: number;
  dryRunStatus: string;
  priorStatus?: string;
  saveAttempted?: boolean;
};

function sleepSync(ms: number): void {
  const buffer = new SharedArrayBuffer(4);
  const view = new Int32Array(buffer);
  Atomics.wait(view, 0, 0, ms);
}

function atomicWrite(filePath: string, value: unknown): void {
  const payload = `${JSON.stringify(value, null, 2)}\n`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  let lastError: unknown;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.${attempt}.tmp`;
    try {
      fs.writeFileSync(temporaryPath, payload, 'utf8');
      // A failed replace-rename must leave the existing authoritative file intact.
      fs.renameSync(temporaryPath, filePath);
      return;
    } catch (error) {
      lastError = error;
      try {
        if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
      } catch {
        // Best-effort temp cleanup.
      }
      sleepSync(20 * (attempt + 1));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function readJsonIfExists<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function jobDirectory(largeJobId: string): string {
  return resolveWithin(HOTSNET_LARGE_JOBS_ROOT, assertSafeId(largeJobId, 'largeJobId'));
}

export function largeJobPath(largeJobId: string): string {
  return resolveWithin(jobDirectory(largeJobId), 'large-job.json');
}

export function largeJobEventsPath(largeJobId: string): string {
  return resolveWithin(jobDirectory(largeJobId), 'large-job-events.jsonl');
}

export function largeJobSummaryPath(largeJobId: string): string {
  return resolveWithin(jobDirectory(largeJobId), 'summary.json');
}

export function largeJobBatchPlanPath(largeJobId: string): string {
  return resolveWithin(jobDirectory(largeJobId), 'batch-plan.json');
}

export function appendLargeJobEvent(
  largeJobId: string,
  event: string,
  details: Record<string, unknown> = {},
): void {
  const filePath = largeJobEventsPath(largeJobId);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(
    filePath,
    `${JSON.stringify({ at: new Date().toISOString(), event, ...details })}\n`,
    'utf8',
  );
}

export function writeLargeJob(document: LargeJobDocument): LargeJobDocument {
  document.updatedAt = new Date().toISOString();
  atomicWrite(largeJobPath(document.largeJobId), document);
  atomicWrite(largeJobSummaryPath(document.largeJobId), {
    largeJobId: document.largeJobId,
    state: document.state,
    totalItems: document.totalItems,
    completedCount: document.completedCount,
    successCount: document.successCount,
    failedCount: document.failedCount,
    savedUnverifiedCount: document.savedUnverifiedCount,
    skippedCount: document.skippedCount,
    currentChildBatch: document.currentChildBatch,
    currentProductCode: document.currentProductCode,
    pauseReason: document.pauseReason,
    prepareSummary: document.prepareSummary,
    deferredMissingImages: document.deferredMissingImages ?? [],
    deferredImageOptimization: document.deferredImageOptimization ?? [],
    metrics: document.metrics,
    updatedAt: document.updatedAt,
  });
  return document;
}

export function readLargeJob(rawLargeJobId: unknown): LargeJobDocument {
  const largeJobId = assertSafeId(rawLargeJobId, 'largeJobId');
  const filePath = largeJobPath(largeJobId);
  if (!fs.existsSync(filePath)) throw new Error('找不到大批量上传任务。');
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as LargeJobDocument;
}

export function updateLargeJob(
  rawLargeJobId: unknown,
  patch: Partial<LargeJobDocument>,
  event?: string,
  details: Record<string, unknown> = {},
): LargeJobDocument {
  const document = readLargeJob(rawLargeJobId);
  Object.assign(document, patch);
  writeLargeJob(document);
  if (event) appendLargeJobEvent(document.largeJobId, event, details);
  return document;
}

export function splitIntoChildBatches(productCodes: string[]): string[][] {
  const batches: string[][] = [];
  for (let index = 0; index < productCodes.length; index += CHILD_BATCH_MAX_ITEMS) {
    batches.push(productCodes.slice(index, index + CHILD_BATCH_MAX_ITEMS));
  }
  return batches;
}

export function validateLargeJobCandidates(candidates: SelectionCandidate[]): void {
  if (candidates.length < 1 || candidates.length > LARGE_JOB_MAX_ITEMS) {
    throw new Error(`大批量任务必须选择 1-${LARGE_JOB_MAX_ITEMS} 件商品。`);
  }
  const codes = candidates.map((item) => item.productCode.trim());
  if (codes.some((code) => !code) || new Set(codes).size !== codes.length) {
    throw new Error('大批量任务商品编号不能为空或重复。');
  }
  if (new Set(candidates.map((item) => item.prepareId)).size !== 1) {
    throw new Error('所选商品必须来自同一个 prepareId。');
  }
  if (new Set(candidates.map((item) => item.exportRunId)).size !== 1) {
    throw new Error('所选商品必须来自同一个 exportRunId。');
  }
  for (const candidate of candidates) {
    if (candidate.dryRunStatus !== 'MATCHED') {
      throw new Error(`商品 ${candidate.productCode} 未通过当前 Dry Run MATCHED。`);
    }
    if (candidate.priorStatus === 'SUCCESS' || candidate.priorStatus === 'MANUALLY_CONFIRMED_SUCCESS') {
      throw new Error(`SUCCESS 商品禁止再次上传：${candidate.productCode}`);
    }
    if (candidate.priorStatus === 'SAVED_UNVERIFIED') {
      throw new Error(`SAVED_UNVERIFIED 商品禁止选择：${candidate.productCode}`);
    }
    if (candidate.saveAttempted === true) {
      throw new Error(`商品 ${candidate.productCode} 已执行保存但未确认成功，禁止选择。`);
    }
  }
  const batches = splitIntoChildBatches(codes);
  if (batches.some((batch) => batch.length > CHILD_BATCH_MAX_ITEMS)) {
    throw new Error(`单个安全子批次不得超过 ${CHILD_BATCH_MAX_ITEMS} 件。`);
  }
  if (batches.length > LARGE_JOB_MAX_CHILD_BATCHES) {
    throw new Error(`父任务不得超过 ${LARGE_JOB_MAX_CHILD_BATCHES} 个子批次。`);
  }
}

function frozenBatchPlan(document: LargeJobDocument) {
  if (document.schemaVersion === 3) {
    return {
      schemaVersion: 2,
      largeJobId: document.largeJobId,
      prepareId: document.prepareId,
      validationMode: document.validationMode,
      exportRunId: document.exportRunId,
      maxItems: document.maxItems,
      childBatchSize: document.childBatchSize,
      maxChildBatches: document.maxChildBatches,
      sourceArtifactHashes: document.sourceArtifactHashes,
      preparedSourceHashes: document.preparedSourceHashes,
      selectedProductCodes: document.selectedProductCodes,
      batches: document.batchPlan.map((batch) => ({
        batchId: batch.batchId,
        batchNumber: batch.batchNumber,
        productCodes: batch.productCodes,
        itemCount: batch.itemCount,
        runId: batch.runId,
        manifestPath: batch.manifestPath,
        recordPath: batch.recordPath,
      })),
    };
  }
  return {
    schemaVersion: 1,
    largeJobId: document.largeJobId,
    prepareId: document.prepareId,
    dryRunId: document.dryRunId,
    exportRunId: document.exportRunId,
    maxItems: document.maxItems,
    childBatchSize: document.childBatchSize,
    maxChildBatches: document.maxChildBatches,
    sourceArtifactHashes: document.sourceArtifactHashes,
    selectedProductCodes: document.selectedProductCodes,
    batches: document.batchPlan.map((batch) => ({
      batchId: batch.batchId,
      batchNumber: batch.batchNumber,
      productCodes: batch.productCodes,
      itemCount: batch.itemCount,
      runId: batch.runId,
      manifestPath: batch.manifestPath,
      recordPath: batch.recordPath,
    })),
  };
}

export function assertFrozenBatchPlan(document: LargeJobDocument): void {
  const flattened = document.batchPlan.flatMap((batch) => batch.productCodes);
  if (JSON.stringify(flattened) !== JSON.stringify(document.selectedProductCodes)) {
    throw new Error('父任务批次计划与冻结商品顺序不一致。');
  }
  if (
    document.batchPlan.length < 1 ||
    document.batchPlan.length > (document.maxChildBatches ?? document.childBatchCount) ||
    document.batchPlan.some((batch) => batch.productCodes.length < 1 || batch.productCodes.length > CHILD_BATCH_MAX_ITEMS)
  ) {
    throw new Error('父任务冻结批次大小或数量不合法。');
  }
  if (!document.batchPlanPath && !document.batchPlanSha256) return;
  if (!document.batchPlanPath || !document.batchPlanSha256) throw new Error('父任务冻结批次证据不完整。');
  const expectedPath = largeJobBatchPlanPath(document.largeJobId);
  if (path.resolve(document.batchPlanPath) !== path.resolve(expectedPath) || !fs.existsSync(expectedPath)) {
    throw new Error('父任务 batch-plan.json 路径或文件不合法。');
  }
  if (sha256File(expectedPath) !== document.batchPlanSha256) throw new Error('父任务 batch-plan.json 已改变。');
  const persisted = readJsonIfExists<ReturnType<typeof frozenBatchPlan>>(expectedPath);
  if (!persisted || JSON.stringify(persisted) !== JSON.stringify(frozenBatchPlan(document))) {
    throw new Error('父任务批次计划与冻结证据不一致。');
  }
}

function preparedPreflightPassed(prepared: PrepareDocument): boolean {
  const current = normalizePreflightSummary(rerunPreparedPreflight(prepared.prepareId));
  return (
    prepared.state === 'READY' &&
    preflightAllowsProcessing(current) &&
    readyItemsForPrepare(prepared.items).length === current.readyItems
  );
}

function assertArtifactHashes(prepared: PrepareDocument): void {
  const actual = {
    excelSha256: sha256File(prepared.artifactPaths.excel),
    zipSha256: sha256File(prepared.artifactPaths.zip),
    summarySha256: sha256File(prepared.artifactPaths.summary),
  };
  if (
    actual.excelSha256 !== prepared.artifactHashes.excelSha256 ||
    actual.zipSha256 !== prepared.artifactHashes.zipSha256 ||
    actual.summarySha256 !== prepared.artifactHashes.summarySha256
  ) {
    throw new Error('Formal Export artifact hash 已改变，禁止建立或启动大批量任务。');
  }
}

function preparedSourceHashes(prepared: PrepareDocument, codes: string[]): NonNullable<LargeJobDocument['preparedSourceHashes']> {
  const preparedRoot = resolveWithin(HOTSNET_PREPARED_ROOT, prepared.prepareId);
  const preparePath = resolveWithin(preparedRoot, 'prepare.json');
  if (!isWithin(preparedRoot, prepared.manifestPath)) throw new Error('Prepared manifest 路径不合法。');
  const ready = new Map(readyItemsForPrepare(prepared.items).map((item) => [item.productCode, item]));
  const imageSha256ByCode: Record<string, string> = {};
  for (const code of codes) {
    const item = ready.get(code);
    if (!item?.imagePath || !isWithin(preparedRoot, item.imagePath)) {
      throw new Error(`商品 ${code} 的准备图片路径不合法。`);
    }
    const actual = sha256File(item.imagePath);
    if (item.exportImageSha256 && actual !== item.exportImageSha256) {
      throw new Error(`商品 ${code} 的准备图片 SHA-256 已改变。`);
    }
    imageSha256ByCode[code] = actual;
  }
  return {
    prepareSha256: sha256File(preparePath),
    manifestSha256: sha256File(prepared.manifestPath),
    imageSha256ByCode,
  };
}

export function integratedLargeJobIdempotencyHash(input: {
  prepareId: string;
  exportRunId: number;
  sourceArtifactHashes: PrepareDocument['artifactHashes'];
  productCodes: string[];
  itemFailurePolicy: 'best-effort-continue';
  validationMode: 'inline-exact-match';
}): string {
  const canonical = JSON.stringify({
    prepareId: input.prepareId,
    exportRunId: input.exportRunId,
    sourceArtifactHashes: input.sourceArtifactHashes,
    productCodes: [...input.productCodes].sort(),
    itemFailurePolicy: input.itemFailurePolicy,
    validationMode: input.validationMode,
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function validateIntegratedLargeJobCandidates(
  prepared: PrepareDocument,
  productCodes: string[],
  excludedRunIds: ReadonlySet<string> = new Set(),
): void {
  if (productCodes.length < 1 || productCodes.length > LARGE_JOB_MAX_ITEMS) {
    throw new Error(`大批量任务必须选择 1-${LARGE_JOB_MAX_ITEMS} 件商品。`);
  }
  if (productCodes.some((code) => !code) || new Set(productCodes).size !== productCodes.length) {
    throw new Error('大批量任务商品编号不能为空或重复。');
  }
  const ready = new Set(readyItemsForPrepare(prepared.items).map((item) => item.productCode));
  const prior = productSafetyForPrepare(prepared.prepareId, excludedRunIds);
  for (const code of productCodes) {
    if (!ready.has(code)) throw new Error(`商品不是当前 prepareId 的 READY 商品：${code}`);
    const previous = prior.get(code);
    if (previous?.status === 'SUCCESS' || previous?.status === 'MANUALLY_CONFIRMED_SUCCESS') {
      throw new Error(`SUCCESS 商品禁止再次上传：${code}`);
    }
    if (previous?.status === 'SAVED_UNVERIFIED' || previous?.saveAttempted) {
      throw new Error(`商品 ${code} 已执行保存但未确认成功，禁止选择。`);
    }
  }
  if (splitIntoChildBatches(productCodes).length > LARGE_JOB_MAX_CHILD_BATCHES) {
    throw new Error(`父任务不得超过 ${LARGE_JOB_MAX_CHILD_BATCHES} 个子批次。`);
  }
}

function readRunIntegration(runId: string): RunIntegration {
  const filePath = resolveWithin(HOTSNET_RUNS_ROOT, assertSafeId(runId, 'dryRunId'), 'integration.json');
  const integration = readJsonIfExists<RunIntegration>(filePath);
  if (!integration) throw new Error('找不到 Dry Run 集成记录。');
  return integration;
}

function readRunResults(runId: string): RunResults {
  const filePath = resolveWithin(HOTSNET_RUNS_ROOT, assertSafeId(runId, 'dryRunId'), 'results.json');
  const results = readJsonIfExists<RunResults>(filePath);
  if (!results) throw new Error('找不到 Dry Run results.json。');
  return results;
}

export function productSafetyForPrepare(
  _prepareId: string,
  excludedRunIds: ReadonlySet<string> = new Set(),
): Map<string, { status: string; saveAttempted: boolean }> {
  const safety = new Map<string, { status: string; saveAttempted: boolean }>();
  if (!fs.existsSync(HOTSNET_RUNS_ROOT)) return safety;
  for (const entry of fs.readdirSync(HOTSNET_RUNS_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = path.join(HOTSNET_RUNS_ROOT, entry.name);
    const integration = readJsonIfExists<RunIntegration>(path.join(directory, 'integration.json'));
    if (
      !integration ||
      integration.mode !== 'upload' ||
      excludedRunIds.has(integration.runId)
    ) continue;
    const results = readJsonIfExists<RunResults>(path.join(directory, 'results.json'));
    for (const item of results?.items ?? []) {
      const previous = safety.get(item.productCode);
      const confirmed = item.status === 'SUCCESS' || item.status === 'MANUALLY_CONFIRMED_SUCCESS';
      const unsafe = item.status === 'SAVED_UNVERIFIED' || item.saveAttempted === true;
      if (confirmed || (!previous && unsafe)) {
        safety.set(item.productCode, {
          status: confirmed ? item.status : item.status || 'SAVED_UNVERIFIED',
          saveAttempted: item.saveAttempted === true,
        });
      }
    }
    const reconciliation = readJsonIfExists<{
      entries?: Array<{ productCode: string; finalDisposition?: string }>;
    }>(path.join(directory, 'reconciliation.json'));
    for (const item of reconciliation?.entries ?? []) {
      if (item.finalDisposition === 'SUCCESS') {
        safety.set(item.productCode, { status: 'MANUALLY_CONFIRMED_SUCCESS', saveAttempted: true });
      }
    }
  }
  return safety;
}

function buildCandidates(
  prepared: PrepareDocument,
  dryResults: RunResults,
  productCodes: string[],
  excludedRunIds: ReadonlySet<string> = new Set(),
): SelectionCandidate[] {
  const allowed = new Set(readyItemsForPrepare(prepared.items).map((item) => item.productCode));
  const dryStatuses = new Map((dryResults.items ?? []).map((item) => [item.productCode, item.status]));
  const prior = productSafetyForPrepare(prepared.prepareId, excludedRunIds);
  return productCodes.map((productCode) => {
    if (!allowed.has(productCode)) throw new Error(`商品不是当前 prepareId 的 READY 商品：${productCode}`);
    const previous = prior.get(productCode);
    return {
      productCode,
      prepareId: prepared.prepareId,
      exportRunId: prepared.exportRunId,
      dryRunStatus: dryStatuses.get(productCode) ?? '',
      priorStatus: previous?.status,
      saveAttempted: previous?.saveAttempted,
    };
  });
}

export function assertLargeJobSourceStillValid(document: LargeJobDocument): PrepareDocument {
  assertFrozenBatchPlan(document);
  const prepared = readPrepare(document.prepareId);
  if (prepared.exportRunId !== document.exportRunId) throw new Error('prepareId 与 exportRunId 不一致。');
  if (!preparedPreflightPassed(prepared)) throw new Error('Preflight 未完整通过，禁止启动大批量任务。');
  assertArtifactHashes(prepared);
  if (JSON.stringify(prepared.artifactHashes) !== JSON.stringify(document.sourceArtifactHashes)) {
    throw new Error('父任务 source artifact hashes 与 prepare 记录不一致。');
  }
  if (document.schemaVersion === 3) {
    if (document.validationMode !== 'inline-exact-match' || document.dryRunId) {
      throw new Error('Integrated 父任务 validationMode 不合法。');
    }
    validateIntegratedLargeJobCandidates(prepared, document.selectedProductCodes, new Set(document.childRunIds));
    const current = preparedSourceHashes(prepared, document.selectedProductCodes);
    if (JSON.stringify(current) !== JSON.stringify(document.preparedSourceHashes)) {
      throw new Error('Prepared manifest 或图片 hash 已改变，禁止启动或恢复。');
    }
    return prepared;
  }
  if (!document.dryRunId) throw new Error('历史父任务缺少 dryRunId。');
  const dryIntegration = readRunIntegration(document.dryRunId);
  const dryResults = readRunResults(document.dryRunId);
  if (dryIntegration.prepareId !== document.prepareId || dryIntegration.mode !== 'dry-run') {
    throw new Error('Dry Run 不属于当前 prepareId。');
  }
  if (dryResults.state !== 'COMPLETED') throw new Error('Dry Run 尚未完成。');
  validateLargeJobCandidates(buildCandidates(
    prepared,
    dryResults,
    document.selectedProductCodes,
    new Set(document.childRunIds),
  ));
  return prepared;
}

function withExclusiveRuntimeLock<T>(name: string, action: () => T): T {
  const lockPath = resolveWithin(HOTSNET_LOCKS_ROOT, name);
  const deadline = Date.now() + 5_000;
  while (true) {
    try {
      fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }), {
        encoding: 'utf8', flag: 'wx',
      });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      let owner: { pid?: number } | null = null;
      try { owner = readJsonIfExists<{ pid?: number }>(lockPath); } catch { /* Writer may still be creating the lease. */ }
      if (owner?.pid && !isCoordinatorPidAlive(owner.pid)) {
        try { fs.unlinkSync(lockPath); } catch { /* Another requester may own it now. */ }
        continue;
      }
      if (Date.now() >= deadline) throw new Error('相同 Hotsnet 任务正在创建或启动，请稍后重试。');
      sleepSync(25);
    }
  }
  try {
    return action();
  } finally {
    try { fs.unlinkSync(lockPath); } catch { /* A crashed process may already have released it. */ }
  }
}

export function withIntegratedStartLease<T>(largeJobId: string, action: () => T): T {
  ensureHotsnetRuntimeDirs();
  return withExclusiveRuntimeLock(`start-${assertSafeId(largeJobId, 'largeJobId')}.lock`, action);
}

export function createIntegratedLargeJob(input: {
  prepareId: unknown;
  productCodes: unknown;
}): LargeJobDocument & { recoveredExisting?: boolean } {
  ensureHotsnetRuntimeDirs();
  const prepareId = assertSafeId(input.prepareId, 'prepareId');
  if (!Array.isArray(input.productCodes)) throw new Error('productCodes 必须是数组。');
  if (input.productCodes.some((code) => typeof code !== 'string')) throw new Error('productCodes 必须是商品编号字符串。');
  const productCodes = input.productCodes.map((code: string) => code.trim());
  if (productCodes.length < 1 || productCodes.length > LARGE_JOB_MAX_ITEMS ||
      productCodes.some((code: string) => !code) || new Set(productCodes).size !== productCodes.length) {
    throw new Error(`大批量任务必须选择 1-${LARGE_JOB_MAX_ITEMS} 件不重复的商品。`);
  }
  const prepared = readPrepare(prepareId);
  if (!preparedPreflightPassed(prepared)) throw new Error('Preflight 未完整通过，禁止建立任务。');
  assertArtifactHashes(prepared);
  const hashes = preparedSourceHashes(prepared, productCodes);
  const idempotencyHash = integratedLargeJobIdempotencyHash({
    prepareId,
    exportRunId: prepared.exportRunId,
    sourceArtifactHashes: prepared.artifactHashes,
    productCodes,
    itemFailurePolicy: 'best-effort-continue',
    validationMode: 'inline-exact-match',
  });
  const largeJobId = `large-job-v3-${idempotencyHash}`;
  const reservationsRoot = resolveWithin(HOTSNET_RUNTIME_ROOT, 'large-job-idempotency');
  fs.mkdirSync(reservationsRoot, { recursive: true });
  return withExclusiveRuntimeLock(`plan-v3-${idempotencyHash}.lock`, () => {
    const reservationPath = resolveWithin(reservationsRoot, `${idempotencyHash}.json`);
    const reservation = {
      idempotencyHash, largeJobId, prepareId, exportRunId: prepared.exportRunId,
      validationMode: 'inline-exact-match', createdAt: new Date().toISOString(),
    };
    try {
      fs.writeFileSync(reservationPath, `${JSON.stringify(reservation, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const existing = readJsonIfExists<typeof reservation>(reservationPath);
      if (!existing || existing.idempotencyHash !== idempotencyHash || existing.largeJobId !== largeJobId ||
          existing.prepareId !== prepareId || existing.exportRunId !== prepared.exportRunId ||
          existing.validationMode !== 'inline-exact-match') {
        throw new Error('Integrated 任务幂等预留记录不一致，禁止创建第二个任务。');
      }
    }
    if (fs.existsSync(largeJobPath(largeJobId))) {
      const existing = readLargeJob(largeJobId);
      if (existing.schemaVersion !== 3 || existing.idempotencyHash !== idempotencyHash) {
        throw new Error('Integrated 父任务记录不一致，禁止重建。');
      }
      assertLargeJobSourceStillValid(existing);
      return { ...existing, recoveredExisting: true };
    }
    validateIntegratedLargeJobCandidates(prepared, productCodes);
    // A reservation with no parent can only have been interrupted before coordinator startup.
    const directory = jobDirectory(largeJobId);
    fs.mkdirSync(resolveWithin(directory, 'children'), { recursive: true });
    const batches = splitIntoChildBatches(productCodes);
    const batchPlan: LargeJobChildBatch[] = batches.map((codes, index) => {
      const batchNumber = index + 1;
      const batchId = `batch-${String(batchNumber).padStart(3, '0')}`;
      const runId = `run-v3-${idempotencyHash.slice(0, 32)}-${batchId}`;
      if (fs.existsSync(resolveWithin(HOTSNET_RUNS_ROOT, runId, 'results.json'))) {
        throw new Error('父任务记录缺失但子批次已有结果，禁止自动重建。');
      }
      const manifestPath = writeBatchManifest(prepared, runId, codes);
      const childDirectory = resolveWithin(directory, 'children', batchId);
      fs.mkdirSync(childDirectory, { recursive: true });
      const child: LargeJobChildBatch = {
        batchId, batchNumber, state: 'PENDING', productCodes: codes, itemCount: codes.length,
        runId, manifestPath, recordPath: resolveWithin(HOTSNET_RUNS_ROOT, runId),
        completedCount: 0, successCount: 0, failedCount: 0, savedUnverifiedCount: 0, skippedCount: 0,
      };
      atomicWrite(resolveWithin(childDirectory, 'child.json'), child);
      return child;
    });
    const now = new Date().toISOString();
    const document: LargeJobDocument = {
      schemaVersion: 3, validationMode: 'inline-exact-match', idempotencyHash,
      largeJobId, prepareId, exportRunId: prepared.exportRunId, createdAt: now, updatedAt: now,
      pid: null, totalItems: productCodes.length, childBatchCount: batchPlan.length,
      currentChildBatch: 0, currentProductCode: '', completedCount: 0, successCount: 0,
      failedCount: 0, savedUnverifiedCount: 0, skippedCount: 0, stopRequested: false,
      state: 'PREPARED', pauseReason: '', childRunIds: batchPlan.map((batch) => batch.runId),
      sourceArtifactHashes: prepared.artifactHashes, preparedSourceHashes: hashes,
      selectedProductCodes: productCodes, batchPlan, maxItems: LARGE_JOB_MAX_ITEMS,
      childBatchSize: CHILD_BATCH_MAX_ITEMS, maxChildBatches: LARGE_JOB_MAX_CHILD_BATCHES,
      metrics: {
        elapsedMs: 0, averageItemMs: 0, averageBatchMs: 0, estimatedRemainingMs: 0,
        totalNavigationTimeouts: 0, totalCdnRetries: 0, loginWaitCount: 0,
        runtimeBytes: 0, maxObservedPageCount: 0,
      },
      browserCheckpoints: [],
      prepareSummary: prepared.preflight,
      deferredMissingImages: deferredMissingItemsForPrepare(prepared.items).map((item) => ({
        productCode: item.productCode, productName: item.productName ?? item.productCode,
        reason: item.errorMessage || '缺少商品图片',
      })),
      deferredImageOptimization: deferredImageOptimizationItemsForPrepare(prepared.items).map((item) => ({
        productCode: item.productCode, productName: item.productName ?? item.productCode,
        reason: item.errorMessage || '原始图片无效或无法解码，本次不会上传。',
      })),
      itemFailurePolicy: 'best-effort-continue',
    };
    const batchPlanPath = largeJobBatchPlanPath(largeJobId);
    atomicWrite(batchPlanPath, frozenBatchPlan(document));
    document.batchPlanPath = batchPlanPath;
    document.batchPlanSha256 = sha256File(batchPlanPath);
    writeLargeJob(document);
    appendLargeJobEvent(largeJobId, 'INTEGRATED_JOB_PREPARED', { prepareId, totalItems: productCodes.length });
    return document;
  });
}

function listLargeJobDocuments(): LargeJobDocument[] {
  if (!fs.existsSync(HOTSNET_LARGE_JOBS_ROOT)) return [];
  const documents: LargeJobDocument[] = [];
  for (const entry of fs.readdirSync(HOTSNET_LARGE_JOBS_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const document = readJsonIfExists<LargeJobDocument>(path.join(HOTSNET_LARGE_JOBS_ROOT, entry.name, 'large-job.json'));
    if (document) documents.push(document);
  }
  return documents;
}

export function findReusableLargeJob(input: {
  prepareId: string;
  dryRunId: string;
  exportRunId: number;
  productCodes: string[];
  itemFailurePolicy?: string;
}): LargeJobDocument | null {
  const wanted = largeJobIdempotencyKey({
    prepareId: input.prepareId,
    dryRunId: input.dryRunId,
    exportRunId: input.exportRunId,
    productCodes: input.productCodes,
    itemFailurePolicy: input.itemFailurePolicy ?? 'best-effort-continue',
  });
  const reusableStates = new Set<LargeJobStatus>([
    'WAITING_CONFIRMATION',
    'PREPARED',
    'RUNNING',
    'STOP_REQUESTED',
    'WAITING_FOR_LOGIN',
    'PAUSED',
    'INTERRUPTED',
    'STOPPED',
  ]);
  for (const document of listLargeJobDocuments()) {
    if (!reusableStates.has(document.state)) continue;
    if (document.schemaVersion === 3 || !document.dryRunId) continue;
    const actual = largeJobIdempotencyKey({
      prepareId: document.prepareId,
      dryRunId: document.dryRunId,
      exportRunId: document.exportRunId,
      productCodes: document.selectedProductCodes,
      itemFailurePolicy: document.itemFailurePolicy ?? 'best-effort-continue',
    });
    if (actual === wanted) return document;
  }
  return null;
}

export function planLargeJob(input: {
  prepareId: unknown;
  dryRunId: unknown;
  productCodes: unknown;
}): LargeJobDocument & { recoveredExisting?: boolean } {
  ensureHotsnetRuntimeDirs();
  const prepareId = assertSafeId(input.prepareId, 'prepareId');
  const dryRunId = assertSafeId(input.dryRunId, 'dryRunId');
  if (!Array.isArray(input.productCodes)) throw new Error('productCodes 必须是数组。');
  const productCodes = input.productCodes.map((code) => String(code).trim());
  const prepared = readPrepare(prepareId);
  if (!preparedPreflightPassed(prepared)) throw new Error('Preflight 未完整通过，禁止规划大批量任务。');
  assertArtifactHashes(prepared);
  const dryIntegration = readRunIntegration(dryRunId);
  const dryResults = readRunResults(dryRunId);
  if (dryIntegration.prepareId !== prepareId || dryIntegration.mode !== 'dry-run') {
    throw new Error('Dry Run 不属于当前 prepareId。');
  }
  if (dryResults.state !== 'COMPLETED') throw new Error('Dry Run 尚未完成。');
  validateLargeJobCandidates(buildCandidates(prepared, dryResults, productCodes));

  const reusable = findReusableLargeJob({
    prepareId,
    dryRunId,
    exportRunId: prepared.exportRunId,
    productCodes,
    itemFailurePolicy: 'best-effort-continue',
  });
  if (reusable) {
    appendLargeJobEvent(reusable.largeJobId, 'LARGE_JOB_PLAN_REUSED', {
      prepareId,
      dryRunId,
      exportRunId: prepared.exportRunId,
      totalItems: productCodes.length,
      state: reusable.state,
    });
    return { ...reusable, recoveredExisting: true };
  }

  const largeJobId = createLocalId('large-job');
  const directory = jobDirectory(largeJobId);
  fs.mkdirSync(resolveWithin(directory, 'children'), { recursive: true });
  const batches = splitIntoChildBatches(productCodes);
  const batchPlan: LargeJobChildBatch[] = batches.map((codes, index) => {
    const batchNumber = index + 1;
    const batchId = `batch-${String(batchNumber).padStart(3, '0')}`;
    const runId = createLocalId('run');
    const manifestPath = writeBatchManifest(prepared, runId, codes);
    const childDirectory = resolveWithin(directory, 'children', batchId);
    fs.mkdirSync(childDirectory, { recursive: true });
    const child: LargeJobChildBatch = {
      batchId,
      batchNumber,
      state: 'PENDING',
      productCodes: codes,
      itemCount: codes.length,
      runId,
      manifestPath,
      recordPath: resolveWithin(HOTSNET_RUNS_ROOT, runId),
      completedCount: 0,
      successCount: 0,
      failedCount: 0,
      savedUnverifiedCount: 0,
      skippedCount: 0,
    };
    atomicWrite(resolveWithin(childDirectory, 'child.json'), child);
    return child;
  });
  const now = new Date().toISOString();
  const document: LargeJobDocument = {
    schemaVersion: 2,
    largeJobId,
    prepareId,
    dryRunId,
    exportRunId: prepared.exportRunId,
    createdAt: now,
    updatedAt: now,
    pid: null,
    totalItems: productCodes.length,
    childBatchCount: batchPlan.length,
    currentChildBatch: 0,
    currentProductCode: '',
    completedCount: 0,
    successCount: 0,
    failedCount: 0,
    savedUnverifiedCount: 0,
    skippedCount: 0,
    stopRequested: false,
    state: 'WAITING_CONFIRMATION',
    pauseReason: '',
    childRunIds: batchPlan.map((batch) => batch.runId),
    sourceArtifactHashes: prepared.artifactHashes,
    selectedProductCodes: productCodes,
    batchPlan,
    maxItems: LARGE_JOB_MAX_ITEMS,
    childBatchSize: CHILD_BATCH_MAX_ITEMS,
    maxChildBatches: LARGE_JOB_MAX_CHILD_BATCHES,
    metrics: {
      elapsedMs: 0,
      averageItemMs: 0,
      averageBatchMs: 0,
      estimatedRemainingMs: 0,
      totalNavigationTimeouts: 0,
      totalCdnRetries: 0,
      loginWaitCount: 0,
      runtimeBytes: 0,
      maxObservedPageCount: 0,
    },
    browserCheckpoints: [],
    prepareSummary: prepared.preflight,
    deferredMissingImages: deferredMissingItemsForPrepare(prepared.items).map((item) => ({
      productCode: item.productCode,
      productName: item.productName ?? item.productCode,
      reason: item.errorMessage || '缺少商品图片',
    })),
    deferredImageOptimization: deferredImageOptimizationItemsForPrepare(prepared.items).map((item) => ({
      productCode: item.productCode,
      productName: item.productName ?? item.productCode,
      reason:
        item.errorMessage ||
        '原始图片无效或无法解码，本次不会进入 Dry Run 或上传。',
    })),
    itemFailurePolicy: 'best-effort-continue',
  };
  const batchPlanPath = largeJobBatchPlanPath(largeJobId);
  atomicWrite(batchPlanPath, frozenBatchPlan(document));
  document.batchPlanPath = batchPlanPath;
  document.batchPlanSha256 = sha256File(batchPlanPath);
  writeLargeJob(document);
  appendLargeJobEvent(largeJobId, 'LARGE_JOB_PLANNED', {
    prepareId,
    dryRunId,
    exportRunId: prepared.exportRunId,
    totalItems: productCodes.length,
    childBatchCount: batchPlan.length,
  });
  return document;
}

export function findBlockingLargeJob(exceptLargeJobId?: string): LargeJobDocument | null {
  for (const document of listLargeJobDocuments()) {
    if (document.largeJobId === exceptLargeJobId) continue;
    // WAITING_CONFIRMATION / PREPARED / NEEDS_ATTENTION / COMPLETED* never block new starts.
    // Historical NEEDS_ATTENTION (e.g. A9093) must not permanently prevent new batches.
    if (HARD_BLOCKING_STATES.has(document.state)) return document;
    if (SOFT_BLOCKING_STATES.has(document.state) && isCoordinatorPidAlive(document.pid)) {
      return document;
    }
  }
  return null;
}
