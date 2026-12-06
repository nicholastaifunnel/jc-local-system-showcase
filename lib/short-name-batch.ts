import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { getDb } from '@/lib/db';
import {
  callDeepSeekForProduct,
  clampShortNameConcurrency,
  isContaminatedShortName,
  SHORT_NAME_MAX_TOKENS,
  SHORT_NAME_TEMPERATURE,
  DEFAULT_DEEPSEEK_MODEL,
  DEFAULT_DEEPSEEK_PROMPT,
  type DeepSeekCallResult,
} from '@/lib/deepseek';
import {
  DEFAULT_SHORT_NAME_RULE_PRESET,
  SHORT_NAME_RULE_PRESETS,
  normalizeShortNameRulePreset,
  type ShortNameRulePreset,
} from '@/lib/short-name-v2/preset';
import { buildShortNameV2Input } from '@/lib/short-name-v2/input';
import {
  SHORT_NAME_V2_CONTRACT_VERSION,
  SHORT_NAME_V2_RULE_METADATA,
  SHORT_NAME_V2_RULE_VERSION,
  SHORT_NAME_V2_PROMPT_VERSION,
  sha256Text,
} from '@/lib/short-name-v2/rules';
import {
  buildV2CorrectionInstruction,
  classifyV2QualityDisposition,
  validateShortNameV2,
} from '@/lib/short-name-v2/quality';

export const SHORT_NAME_CONCURRENCY = 4;
export const STALE_RUNNING_MS = 2 * 60 * 1000;
export const MAX_ATTEMPTS = 2;

export type BatchStatus =
  | 'queued'
  | 'running'
  | 'stopping'
  | 'completed'
  | 'completed_with_failures'
  | 'cancelled'
  | 'blocked_configuration';
export type BatchItemStatus = 'waiting' | 'running' | 'retrying' | 'success' | 'final_failed' | 'skipped_changed' | 'cancelled';
type Db = Database.Database;

type BatchItem = {
  id: number; batch_id: number; product_id: number; status: BatchItemStatus; attempt_count: number;
  expected_updated_at: string; expected_revision: number; expected_short_name: string;
};
type EligibleProduct = {
  id: number; updated_at: string; short_name_revision: number; short_name: string;
};
const runs = new Map<number, { stopRequested: boolean }>();

export function hashPrompt(prompt: string): string {
  return crypto.createHash('sha256').update(prompt).digest('hex').slice(0, 16);
}
export function setBatchStopRequested(batchId: number, stopRequested = true): void {
  runs.set(batchId, { stopRequested });
}
export function isBatchStopRequested(batchId: number): boolean {
  return runs.get(batchId)?.stopRequested === true;
}

export function listEligiblePendingProducts(db: Db): EligibleProduct[] {
  return db.prepare(`
    SELECT p.id, p.updated_at, p.short_name_revision, p.short_name
    FROM products p
    WHERE p.active = 1
      AND p.source_type != 'split_parent'
      AND (p.short_name_status IN ('pending', 'failed') OR trim(p.short_name) = '')
      AND NOT EXISTS (
        SELECT 1 FROM short_name_batch_items i
        JOIN short_name_batches b ON b.id = i.batch_id
        WHERE i.product_id = p.id
          AND b.status IN ('queued', 'running', 'stopping')
          AND i.status IN ('waiting', 'running', 'retrying')
      )
      AND NOT (trim(p.short_name) != '' AND p.short_name_status = 'completed')
    ORDER BY p.id
  `).all() as EligibleProduct[];
}

export type CreateBatchOptions = {
  model: string;
  prompt: string;
  concurrency?: number;
  rulePreset?: ShortNameRulePreset;
};

type FrozenBatchConfig = {
  model: string;
  prompt: string;
  promptHash: string;
  concurrency: number;
  rulePreset: ShortNameRulePreset;
  ruleVersion: string;
  promptVersion: string;
  contractVersion: string;
  maxTokens: number;
  temperature: number;
  maxAttempts: number;
  maxLength: number;
  configSource: 'snapshot' | 'legacy_unfrozen';
};

function settingFromDb(db: Db, key: string, fallback = ''): string {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value?: string } | undefined;
  return row?.value ?? fallback;
}

function insertAuditLog(db: Db, action: string, entityType: string, entityId: number | null, detail: Record<string, unknown>): void {
  db.prepare(`INSERT INTO lightweight_audit_logs (action, entity_type, entity_id, detail_json) VALUES (?, ?, ?, ?)`)
    .run(action, entityType, entityId, JSON.stringify(detail));
}

function effectiveConfigSnapshot(opts: CreateBatchOptions): Omit<FrozenBatchConfig, 'configSource'> {
  const rulePreset = opts.rulePreset ?? DEFAULT_SHORT_NAME_RULE_PRESET;
  const isV2 = rulePreset === SHORT_NAME_RULE_PRESETS.V2_CANDIDATE;
  const prompt = isV2 ? SHORT_NAME_V2_RULE_METADATA.prompt : opts.prompt.trim() || DEFAULT_DEEPSEEK_PROMPT;
  return {
    model: opts.model.trim() || DEFAULT_DEEPSEEK_MODEL,
    prompt,
    promptHash: sha256Text(prompt),
    concurrency: clampShortNameConcurrency(opts.concurrency ?? SHORT_NAME_CONCURRENCY),
    rulePreset,
    ruleVersion: isV2 ? SHORT_NAME_V2_RULE_VERSION : 'legacy',
    promptVersion: isV2 ? SHORT_NAME_V2_PROMPT_VERSION : 'legacy-current-config',
    contractVersion: isV2 ? SHORT_NAME_V2_CONTRACT_VERSION : 'legacy-deepseek-output-contract-v1',
    maxTokens: SHORT_NAME_MAX_TOKENS,
    temperature: SHORT_NAME_TEMPERATURE,
    maxAttempts: MAX_ATTEMPTS,
    maxLength: 80,
  };
}

function readFrozenBatchConfig(db: Db, batchId: number, batch: { model: string; concurrency: number; prompt_hash: string }): FrozenBatchConfig {
  const snapshot = db.prepare(`
    SELECT detail_json FROM lightweight_audit_logs
    WHERE action = 'short_name_batch_config_snapshot' AND entity_type = 'short_name_batch' AND entity_id = ?
    ORDER BY id DESC LIMIT 1
  `).get(batchId) as { detail_json?: string } | undefined;
  if (snapshot?.detail_json) {
    try {
      const detail = JSON.parse(snapshot.detail_json) as Partial<FrozenBatchConfig>;
      if (typeof detail.prompt === 'string' && typeof detail.model === 'string' && typeof detail.rulePreset === 'string') {
        return {
          model: detail.model,
          prompt: detail.prompt,
          promptHash: typeof detail.promptHash === 'string' ? detail.promptHash : sha256Text(detail.prompt),
          concurrency: clampShortNameConcurrency(Number(detail.concurrency ?? batch.concurrency)),
          rulePreset: normalizeShortNameRulePreset(detail.rulePreset),
          ruleVersion: String(detail.ruleVersion ?? 'legacy'),
          promptVersion: String(detail.promptVersion ?? 'legacy-current-config'),
          contractVersion: String(detail.contractVersion ?? 'legacy-deepseek-output-contract-v1'),
          maxTokens: Number(detail.maxTokens ?? SHORT_NAME_MAX_TOKENS),
          temperature: Number(detail.temperature ?? SHORT_NAME_TEMPERATURE),
          maxAttempts: Number(detail.maxAttempts ?? MAX_ATTEMPTS),
          maxLength: Number(detail.maxLength ?? 80),
          configSource: 'snapshot',
        };
      }
    } catch {
      // Fall through to the explicit legacy-unfrozen path.
    }
  }

  const currentPrompt = settingFromDb(db, 'deepseek_prompt', DEFAULT_DEEPSEEK_PROMPT).trim() || DEFAULT_DEEPSEEK_PROMPT;
  // An old batch has no trustworthy rule snapshot. It may use the current
  // model/prompt as the only available fallback, but it must never inherit a
  // later V2 preset that was explicitly saved for future batches.
  return {
    model: settingFromDb(db, 'deepseek_model', batch.model).trim() || batch.model.trim() || DEFAULT_DEEPSEEK_MODEL,
    prompt: currentPrompt,
    promptHash: sha256Text(currentPrompt),
    concurrency: clampShortNameConcurrency(batch.concurrency),
    rulePreset: SHORT_NAME_RULE_PRESETS.LEGACY,
    ruleVersion: 'legacy',
    promptVersion: 'legacy-current-config',
    contractVersion: 'legacy-deepseek-output-contract-v1',
    maxTokens: SHORT_NAME_MAX_TOKENS,
    temperature: SHORT_NAME_TEMPERATURE,
    maxAttempts: MAX_ATTEMPTS,
    maxLength: 80,
    configSource: 'legacy_unfrozen',
  };
}
function createBatchFromRows(db: Db, products: EligibleProduct[], opts: CreateBatchOptions): number {
  const create = db.transaction(() => {
    const snapshot = effectiveConfigSnapshot(opts);
    const batch = db.prepare(`
      INSERT INTO short_name_batches (status, total_count, waiting_count, concurrency, model, prompt_hash)
      VALUES ('queued', ?, ?, ?, ?, ?)
    `).run(products.length, products.length, snapshot.concurrency, snapshot.model, snapshot.promptHash.slice(0, 16));
    const batchId = Number(batch.lastInsertRowid);
    const insertItem = db.prepare(`
      INSERT INTO short_name_batch_items (batch_id, product_id, expected_updated_at, expected_revision, expected_short_name)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const product of products) insertItem.run(batchId, product.id, product.updated_at, product.short_name_revision, product.short_name ?? '');
    insertAuditLog(db, 'short_name_batch_config_snapshot', 'short_name_batch', batchId, {
      schemaVersion: 'short-name-batch-config-v1',
      batchId,
      configSource: 'snapshot',
      model: snapshot.model,
      prompt: snapshot.prompt,
      promptHash: snapshot.promptHash,
      rulePreset: snapshot.rulePreset,
      ruleVersion: snapshot.ruleVersion,
      promptVersion: snapshot.promptVersion,
      contractVersion: snapshot.contractVersion,
      temperature: snapshot.temperature,
      maxTokens: snapshot.maxTokens,
      concurrency: snapshot.concurrency,
      maxAttempts: snapshot.maxAttempts,
      maxLength: snapshot.maxLength,
    });
    return batchId;
  });
  return create();
}
export function createBatch(db: Db, opts: CreateBatchOptions): number {
  return createBatchFromRows(db, listEligiblePendingProducts(db), opts);
}
export function createBatchForProductIds(db: Db, productIds: number[], opts: CreateBatchOptions): number {
  if (!productIds.length) return createBatchFromRows(db, [], opts);
  const placeholders = productIds.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT id, updated_at, short_name_revision, short_name FROM products
    WHERE id IN (${placeholders}) AND active = 1 AND source_type != 'split_parent'
    ORDER BY id
  `).all(...productIds) as EligibleProduct[];
  return createBatchFromRows(db, rows, opts);
}

export function recomputeBatchCounters(db: Db, batchId: number): void {
  const rows = db.prepare(`
    SELECT status, attempt_count, error_code, duration_ms, prompt_tokens, completion_tokens,
           prompt_cache_hit_tokens, prompt_cache_miss_tokens
    FROM short_name_batch_items WHERE batch_id = ?
  `).all(batchId) as Array<Record<string, number | string | null>>;
  const count = (status: BatchItemStatus) => rows.filter((row) => row.status === status).length;
  const errors: Record<string, number> = {};
  for (const row of rows) if (row.status === 'final_failed' && row.error_code) errors[String(row.error_code)] = (errors[String(row.error_code)] ?? 0) + 1;
  const sum = (key: string) => rows.reduce((total, row) => total + Number(row[key] ?? 0), 0);
  db.prepare(`
    UPDATE short_name_batches SET success_count=?, final_failed_count=?, skipped_changed_count=?, cancelled_count=?,
      retry_count=?, waiting_count=?, running_count=?, total_duration_ms=?, prompt_tokens=?, completion_tokens=?,
      prompt_cache_hit_tokens=?, prompt_cache_miss_tokens=?, error_summary_json=?
    WHERE id=?
  `).run(
    count('success'), count('final_failed'), count('skipped_changed'), count('cancelled'),
    rows.reduce((total, row) => total + Math.max(0, Number(row.attempt_count) - 1), 0),
    count('waiting'),
    count('running') + count('retrying'),
    sum('duration_ms'), sum('prompt_tokens'), sum('completion_tokens'), sum('prompt_cache_hit_tokens'), sum('prompt_cache_miss_tokens'),
    JSON.stringify(errors), batchId,
  );
}
export function getBatchSnapshot(db: Db, batchId: number) {
  recomputeBatchCounters(db, batchId);
  const batch = db.prepare(`SELECT * FROM short_name_batches WHERE id = ?`).get(batchId) as Record<string, unknown> | undefined;
  if (!batch) return null;
  const items = db.prepare(`
    SELECT i.*, p.original_name FROM short_name_batch_items i
    LEFT JOIN products p ON p.id = i.product_id WHERE i.batch_id = ? ORDER BY i.id
  `).all(batchId);
  return { ...batch, items };
}
export function getActiveBatch(db: Db) {
  const row = db.prepare(`SELECT id FROM short_name_batches WHERE status IN ('queued', 'running', 'stopping') ORDER BY id DESC LIMIT 1`).get() as { id: number } | undefined;
  return row ? getBatchSnapshot(db, row.id) : null;
}
export function requestStopBatch(db: Db, batchId: number): boolean {
  const changed = db.prepare(`UPDATE short_name_batches SET status='stopping' WHERE id=? AND status IN ('queued','running','stopping')`).run(batchId).changes > 0;
  if (changed) setBatchStopRequested(batchId);
  return changed;
}
export function recoverStaleRunningItems(db: Db, batchId: number): void {
  db.prepare(`
    UPDATE short_name_batch_items
    SET status = CASE WHEN attempt_count < ? THEN 'waiting' ELSE 'final_failed' END,
        error_code = CASE WHEN attempt_count < ? THEN NULL ELSE 'request_timeout' END,
        updated_at = datetime('now'), finished_at = CASE WHEN attempt_count < ? THEN NULL ELSE datetime('now') END
    WHERE batch_id = ? AND status IN ('running','retrying')
      AND started_at IS NOT NULL
      AND (julianday('now') - julianday(started_at)) * 86400000 > ?
  `).run(MAX_ATTEMPTS, MAX_ATTEMPTS, MAX_ATTEMPTS, batchId, STALE_RUNNING_MS);
}
export function claimNextWaitingItem(db: Db, batchId: number): BatchItem | null {
  for (;;) {
    const candidate = db.prepare(`SELECT * FROM short_name_batch_items WHERE batch_id=? AND status='waiting' ORDER BY id LIMIT 1`).get(batchId) as BatchItem | undefined;
    if (!candidate) return null;
    const changed = db.prepare(`
      UPDATE short_name_batch_items SET status='running', attempt_count=attempt_count+1,
        started_at=datetime('now'), updated_at=datetime('now'), error_code=NULL
      WHERE id=? AND status='waiting'
    `).run(candidate.id).changes;
    if (changed === 1) return { ...candidate, status: 'running', attempt_count: candidate.attempt_count + 1 };
  }
}

class SerialWriteQueue {
  private chain = Promise.resolve();
  enqueue<T>(work: () => T | Promise<T>): Promise<T> {
    const next = this.chain.then(work, work);
    this.chain = next.then(() => undefined, () => undefined);
    return next;
  }
}
export function tryWriteShortName(db: Db, input: {
  productId: number; shortName: string; expectedRevision: number; expectedShortName: string; expectedUpdatedAt: string;
  audit?: {
    batchId: number;
    batchItemId: number;
    model: string;
    promptHash: string;
    rulePreset: ShortNameRulePreset;
    configSource: FrozenBatchConfig['configSource'];
    inputHash?: string;
  };
}): 'written' | 'skipped_changed' | 'missing' | 'audit_failed' {
  const write = db.transaction(() => {
    const exists = db.prepare(`SELECT id FROM products WHERE id=?`).get(input.productId);
    if (!exists) return 'missing' as const;
    const update = db.prepare(`
      UPDATE products SET short_name=?, short_name_status='completed', short_name_error=NULL,
        short_name_revision=short_name_revision+1, updated_at=datetime('now')
      WHERE id=? AND short_name_revision=? AND short_name=? AND updated_at=?
    `).run(input.shortName, input.productId, input.expectedRevision, input.expectedShortName, input.expectedUpdatedAt);
    if (update.changes !== 1) return 'skipped_changed' as const;
    if (input.audit) {
      const after = db.prepare(`SELECT short_name_revision, updated_at FROM products WHERE id=?`).get(input.productId) as { short_name_revision: number; updated_at: string };
      insertAuditLog(db, 'short_name_ai_applied', 'product', input.productId, {
        schemaVersion: 'short-name-ai-applied-v1',
        source: 'ai',
        productId: input.productId,
        batchId: input.audit.batchId,
        batchItemId: input.audit.batchItemId,
        beforeShortName: input.expectedShortName,
        afterShortName: input.shortName,
        beforeSource: 'unknown',
        afterSource: 'ai',
        revisionBefore: input.expectedRevision,
        revisionAfter: after.short_name_revision,
        updatedAtAfter: after.updated_at,
        model: input.audit.model,
        promptHash: input.audit.promptHash,
        rulePreset: input.audit.rulePreset,
        configSource: input.audit.configSource,
        inputHash: input.audit.inputHash ?? null,
      });
    }
    return 'written' as const;
  });
  try {
    return write();
  } catch {
    return 'audit_failed';
  }
}

const retryableCodes = new Set(['http_429', 'http_5xx', 'network_error', 'request_timeout', 'empty_final_content', 'invalid_json_output', 'reasoning_output_detected', 'invalid_json']);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function saveAttempt(db: Db, itemId: number, result: DeepSeekCallResult): void {
  const usage = result.usage ?? { prompt_tokens: 0, completion_tokens: 0, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 0 };
  db.prepare(`
    UPDATE short_name_batch_items SET duration_ms=duration_ms+?, error_code=?, http_status=?, finish_reason=?,
      reasoning_content_present=?, prompt_tokens=prompt_tokens+?, completion_tokens=completion_tokens+?,
      prompt_cache_hit_tokens=prompt_cache_hit_tokens+?, prompt_cache_miss_tokens=prompt_cache_miss_tokens+?, updated_at=datetime('now')
    WHERE id=?
  `).run(result.durationMs, result.errorCode ?? null, result.httpStatus ?? null, result.finishReason ?? null, result.reasoningContentPresent ? 1 : 0,
    usage.prompt_tokens ?? 0, usage.completion_tokens ?? 0, usage.prompt_cache_hit_tokens ?? 0, usage.prompt_cache_miss_tokens ?? 0, itemId);
}
function finalizeItem(db: Db, itemId: number, status: BatchItemStatus, errorCode?: string): void {
  db.prepare(`UPDATE short_name_batch_items SET status=?, error_code=COALESCE(?, error_code), finished_at=datetime('now'), updated_at=datetime('now') WHERE id=?`)
    .run(status, errorCode ?? null, itemId);
}

function insertV2CandidateAudit(
  db: Db,
  action: 'short_name_ai_candidate' | 'short_name_ai_candidate_rejected',
  item: BatchItem,
  batchId: number,
  config: FrozenBatchConfig,
  input: ReturnType<typeof buildShortNameV2Input>,
  result: DeepSeekCallResult,
  quality: ReturnType<typeof validateShortNameV2>,
): void {
  insertAuditLog(db, action, 'short_name_batch_item', item.id, {
    schemaVersion: 'short-name-ai-candidate-v1',
    source: 'ai', productId: item.product_id, batchId, batchItemId: item.id,
    input: {
      cleaned: input.cleaned,
      inputHash: input.inputHash,
      ambiguities: input.ambiguities.map((ambiguity) => ambiguity.code),
      evidence: input.facts.map((fact) => ({ kind: fact.kind, value: fact.value, evidenceClass: fact.evidenceClass, selected: fact.selected })),
    },
    candidateRaw: result.finalContent ?? null,
    candidateShortName: result.shortName ?? null,
    qualityStatus: quality.status,
    disposition: quality.disposition ?? null,
    reasonCodes: quality.reasonCodes,
    model: config.model, promptHash: config.promptHash, promptVersion: config.promptVersion,
    ruleVersion: config.ruleVersion, rulePreset: config.rulePreset, configSource: config.configSource,
    finishReason: result.finishReason ?? null,
  });
}

function insertV2WarningAudit(
  db: Db,
  item: BatchItem,
  batchId: number,
  config: FrozenBatchConfig,
  quality: ReturnType<typeof validateShortNameV2>,
  candidate: string,
): void {
  insertAuditLog(db, 'short_name_ai_quality_warning', 'short_name_batch_item', item.id, {
    schemaVersion: 'short-name-ai-quality-warning-v1',
    productId: item.product_id,
    batchId,
    batchItemId: item.id,
    ruleVersion: config.ruleVersion,
    promptVersion: config.promptVersion,
    warningCodes: quality.reasonCodes,
    candidateHash: sha256Text(candidate),
  });
}

export async function runBatch(batchId: number, deps: { callApi?: typeof callDeepSeekForProduct; db?: Db } = {}) {
  const db = deps.db ?? getDb();
  const callApi = deps.callApi ?? callDeepSeekForProduct;
  const batch = db.prepare(`SELECT * FROM short_name_batches WHERE id=?`).get(batchId) as { concurrency: number; status: BatchStatus; model: string; prompt_hash: string } | undefined;
  if (!batch) return null;
  const config = readFrozenBatchConfig(db, batchId, batch);
  const apiKey = settingFromDb(db, 'deepseek_api_key');
  if (!apiKey) {
    db.prepare(`UPDATE short_name_batches SET status='blocked_configuration', finished_at=datetime('now') WHERE id=?`).run(batchId);
    return getBatchSnapshot(db, batchId);
  }
  if (batch.status === 'stopping') setBatchStopRequested(batchId);
  else {
    setBatchStopRequested(batchId, false);
    db.prepare(`UPDATE short_name_batches SET status='running', started_at=COALESCE(started_at, datetime('now')) WHERE id=?`).run(batchId);
  }
  recoverStaleRunningItems(db, batchId);
  const writes = new SerialWriteQueue();
  let blocked = false;
  const worker = async () => {
    while (!isBatchStopRequested(batchId) && !blocked) {
      const item = claimNextWaitingItem(db, batchId);
      if (!item) return;
      const product = db.prepare(`SELECT original_name, original_color, original_spec FROM products WHERE id=?`).get(item.product_id) as
        | { original_name: string; original_color: string; original_spec: string } | undefined;
      if (!product) { finalizeItem(db, item.id, 'final_failed', 'product_missing'); continue; }
      const v2Input = config.rulePreset === SHORT_NAME_RULE_PRESETS.V2_CANDIDATE
        ? buildShortNameV2Input({ rawName: product.original_name, rawColor: product.original_color, rawSpec: product.original_spec })
        : null;
      const requestFields = v2Input
        ? { name: v2Input.cleaned.name, color: v2Input.cleaned.color, spec: v2Input.cleaned.spec }
        : { name: product.original_name, color: product.original_color, spec: product.original_spec };
      let attemptCount = item.attempt_count;
      let result = await callApi({ apiKey, model: config.model, namingPrompt: config.prompt, ...requestFields, productId: item.product_id });
      saveAttempt(db, item.id, result);
      if (!result.success && (result.httpStatus === 401 || result.httpStatus === 403 || result.errorCode === 'authentication_failed')) {
        finalizeItem(db, item.id, 'final_failed', result.errorCode);
        blocked = true;
        db.prepare(`UPDATE short_name_batches SET status='blocked_configuration' WHERE id=?`).run(batchId);
        return;
      }
      const v2LengthFailure = config.rulePreset === SHORT_NAME_RULE_PRESETS.V2_CANDIDATE && result.finishReason?.toLowerCase() === 'length';
      if (!result.success && !v2LengthFailure && retryableCodes.has(result.errorCode ?? '') && attemptCount < MAX_ATTEMPTS && !isBatchStopRequested(batchId)) {
        db.prepare(`UPDATE short_name_batch_items SET status='retrying', updated_at=datetime('now') WHERE id=?`).run(item.id);
        await wait(500 + Math.floor(Math.random() * 1001));
        if (isBatchStopRequested(batchId)) { finalizeItem(db, item.id, 'cancelled'); continue; }
        db.prepare(`UPDATE short_name_batch_items SET status='running', attempt_count=attempt_count+1, started_at=datetime('now'), updated_at=datetime('now') WHERE id=?`).run(item.id);
        attemptCount += 1;
        result = await callApi({ apiKey, model: config.model, namingPrompt: config.prompt, ...requestFields, productId: item.product_id, retry: true });
        saveAttempt(db, item.id, result);
        if (!result.success && (result.httpStatus === 401 || result.httpStatus === 403 || result.errorCode === 'authentication_failed')) {
          finalizeItem(db, item.id, 'final_failed', result.errorCode);
          blocked = true;
          db.prepare(`UPDATE short_name_batches SET status='blocked_configuration' WHERE id=?`).run(batchId);
          return;
        }
      }
      let quality = null;
      if (config.rulePreset === SHORT_NAME_RULE_PRESETS.V2_CANDIDATE && v2Input) {
        const candidatePayload = result.finalContent ?? (result.shortName ? JSON.stringify({ shortName: result.shortName }) : '');
        // Transport/config failures without a candidate keep their original
        // error code.  Only an actual candidate (or a length-truncated answer)
        // enters the semantic quality policy.
        if (candidatePayload || result.finishReason?.toLowerCase() === 'length') {
          quality = validateShortNameV2(candidatePayload, v2Input, { finishReason: result.finishReason });
          quality.disposition = classifyV2QualityDisposition(quality, { attemptCount, maxAttempts: MAX_ATTEMPTS });
        }
      }
      // A V2 semantic problem gets exactly one corrective retry.  This shares
      // the same attempt slot as transport/parser retry, so two calls can
      // never turn into a hidden third call.
      if (quality?.disposition === 'CORRECTIVE_RETRY' && v2Input && attemptCount < MAX_ATTEMPTS && !isBatchStopRequested(batchId)) {
        try {
          insertV2CandidateAudit(db, 'short_name_ai_candidate_rejected', item, batchId, config, v2Input!, result, quality);
        } catch {
          finalizeItem(db, item.id, 'final_failed', 'audit_write_failed');
          continue;
        }
        db.prepare(`UPDATE short_name_batch_items SET status='retrying', updated_at=datetime('now') WHERE id=?`).run(item.id);
        await wait(500 + Math.floor(Math.random() * 1001));
        if (isBatchStopRequested(batchId)) { finalizeItem(db, item.id, 'cancelled'); continue; }
        db.prepare(`UPDATE short_name_batch_items SET status='running', attempt_count=attempt_count+1, started_at=datetime('now'), updated_at=datetime('now') WHERE id=?`).run(item.id);
        attemptCount += 1;
        const correctionInstruction = buildV2CorrectionInstruction(quality, v2Input);
        result = await callApi({
          apiKey,
          model: config.model,
          namingPrompt: config.prompt,
          ...requestFields,
          productId: item.product_id,
          retry: true,
          correctionInstruction,
        });
        saveAttempt(db, item.id, result);
        if (!result.success && (result.httpStatus === 401 || result.httpStatus === 403 || result.errorCode === 'authentication_failed')) {
          finalizeItem(db, item.id, 'final_failed', result.errorCode);
          blocked = true;
          db.prepare(`UPDATE short_name_batches SET status='blocked_configuration' WHERE id=?`).run(batchId);
          return;
        }
        const candidatePayload = result.finalContent ?? (result.shortName ? JSON.stringify({ shortName: result.shortName }) : '');
        quality = candidatePayload || result.finishReason?.toLowerCase() === 'length'
          ? validateShortNameV2(candidatePayload, v2Input, { finishReason: result.finishReason })
          : null;
        if (quality) quality.disposition = classifyV2QualityDisposition(quality, { attemptCount, maxAttempts: MAX_ATTEMPTS });
      }
      if (quality && quality.disposition === 'FINAL_FAIL') {
        try {
          insertV2CandidateAudit(db, 'short_name_ai_candidate_rejected', item, batchId, config, v2Input!, result, quality);
        } catch {
          finalizeItem(db, item.id, 'final_failed', 'audit_write_failed');
          continue;
        }
        finalizeItem(db, item.id, 'final_failed', quality.reasonCodes[0] ?? result.errorCode ?? 'invalid_short_name');
        continue;
      }
      if (!result.success || !result.shortName || isContaminatedShortName(result.shortName)) {
        try {
          insertAuditLog(db, 'short_name_ai_candidate_rejected', 'short_name_batch_item', item.id, {
            schemaVersion: 'short-name-ai-candidate-v1',
            source: 'ai', productId: item.product_id, batchId, batchItemId: item.id,
            input: v2Input ? { cleaned: v2Input.cleaned, inputHash: v2Input.inputHash, ambiguities: v2Input.ambiguities.map((a) => a.code) } : null,
            candidateRaw: result.finalContent ?? null,
            candidateShortName: result.shortName ?? null,
            qualityStatus: 'FAIL', reasonCodes: [result.errorCode ?? 'invalid_short_name'],
            model: config.model, promptHash: config.promptHash, rulePreset: config.rulePreset, configSource: config.configSource,
            finishReason: result.finishReason ?? null,
          });
        } catch {
          finalizeItem(db, item.id, 'final_failed', 'audit_write_failed');
          continue;
        }
        finalizeItem(db, item.id, 'final_failed', result.errorCode ?? 'invalid_short_name');
        continue;
      }
      try {
        if (quality && v2Input) {
          insertV2CandidateAudit(db, 'short_name_ai_candidate', item, batchId, config, v2Input, result, quality);
          if (quality.disposition === 'WARNING_ACCEPT') insertV2WarningAudit(db, item, batchId, config, quality, result.shortName);
        } else {
          insertAuditLog(db, 'short_name_ai_candidate', 'short_name_batch_item', item.id, {
            schemaVersion: 'short-name-ai-candidate-v1',
            source: 'ai', productId: item.product_id, batchId, batchItemId: item.id,
            input: { name: product.original_name, color: product.original_color, spec: product.original_spec },
            candidateRaw: result.finalContent ?? JSON.stringify({ shortName: result.shortName }),
            candidateShortName: result.shortName,
            qualityStatus: 'PASS', reasonCodes: [],
            model: config.model, promptHash: config.promptHash, rulePreset: config.rulePreset, configSource: config.configSource,
            finishReason: result.finishReason ?? null,
          });
        }
      } catch {
        finalizeItem(db, item.id, 'final_failed', 'audit_write_failed');
        continue;
      }
      const outcome = await writes.enqueue(() => tryWriteShortName(db, {
        productId: item.product_id, shortName: result.shortName!, expectedRevision: item.expected_revision,
        expectedShortName: item.expected_short_name, expectedUpdatedAt: item.expected_updated_at,
        audit: { batchId, batchItemId: item.id, model: config.model, promptHash: config.promptHash, rulePreset: config.rulePreset, configSource: config.configSource, inputHash: v2Input?.inputHash },
      }));
      finalizeItem(db, item.id, outcome === 'written' ? 'success' : outcome === 'missing' || outcome === 'audit_failed' ? 'final_failed' : 'skipped_changed', outcome === 'missing' ? 'product_missing' : outcome === 'audit_failed' ? 'audit_write_failed' : undefined);
    }
  };
  await Promise.all(Array.from({ length: clampShortNameConcurrency(batch.concurrency) }, worker));
  if (isBatchStopRequested(batchId) && !blocked) {
    db.prepare(`UPDATE short_name_batch_items SET status='cancelled', finished_at=datetime('now'), updated_at=datetime('now') WHERE batch_id=? AND status IN ('waiting','retrying')`).run(batchId);
    db.prepare(`UPDATE short_name_batches SET status='cancelled', finished_at=datetime('now') WHERE id=?`).run(batchId);
  } else if (!blocked) {
    const remaining = db.prepare(`SELECT COUNT(*) AS count FROM short_name_batch_items WHERE batch_id=? AND status IN ('waiting','running','retrying')`).get(batchId) as { count: number };
    if (remaining.count === 0) {
      const failed = db.prepare(`SELECT COUNT(*) AS count FROM short_name_batch_items WHERE batch_id=? AND status='final_failed'`).get(batchId) as { count: number };
      db.prepare(`UPDATE short_name_batches SET status=?, finished_at=datetime('now') WHERE id=?`).run(failed.count ? 'completed_with_failures' : 'completed', batchId);
    }
  }
  recomputeBatchCounters(db, batchId);
  return getBatchSnapshot(db, batchId);
}
