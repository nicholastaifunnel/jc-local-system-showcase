import { ensureAppReady } from '@/lib/startup';
import { getDb, getSetting } from '@/lib/db';
import { readDeepSeekConfig } from '@/lib/deepseek';
import { jsonError, jsonOk } from '@/lib/api-utils';
import {
  createBatch,
  createBatchForProductIds,
  getActiveBatch,
  getBatchSnapshot,
  recoverStaleRunningItems,
  requestStopBatch,
  runBatch,
} from '@/lib/short-name-batch';
import { normalizeShortNameRulePreset, SHORT_NAME_RULE_PRESET_SETTING } from '@/lib/short-name-v2/preset';

export const runtime = 'nodejs';
export const maxDuration = 300;

type Action = 'start' | 'status' | 'stop' | 'resume' | 'regenerate_failed' | 'regenerate_one';
type RequestBody = { action?: Action; batchId?: number; productId?: number };

function deepSeekConfig() {
  return readDeepSeekConfig({
    apiKey: getSetting('deepseek_api_key', ''),
    model: getSetting('deepseek_model', ''),
    prompt: getSetting('deepseek_prompt', ''),
  });
}

function shortNameRulePreset() {
  return normalizeShortNameRulePreset(getSetting(SHORT_NAME_RULE_PRESET_SETTING, 'legacy'));
}

export async function GET() {
  ensureAppReady();
  return jsonOk({ batch: getActiveBatch(getDb()) });
}

export async function POST(request: Request) {
  ensureAppReady();
  const db = getDb();
  const body = (await request.json().catch(() => ({}))) as RequestBody;
  const action = body.action ?? 'start';

  if (action === 'status') return jsonOk({ batch: body.batchId ? getBatchSnapshot(db, body.batchId) : getActiveBatch(db) });
  if (action === 'stop') {
    if (!body.batchId) return jsonError('缺少批次 ID', 400);
    requestStopBatch(db, body.batchId);
    return jsonOk({ batch: getBatchSnapshot(db, body.batchId) });
  }

  const config = deepSeekConfig();
  if (!config.apiKey) {
    return jsonOk({ skipped: true, commonFailureReason: '尚未设置DeepSeek API Key，请先前往设置。', batch: null });
  }
  if (action === 'start') {
    const active = getActiveBatch(db);
    if (active) return jsonOk({ batch: active });
    const eligible = db
      .prepare(
        `SELECT COUNT(*) as c FROM products
         WHERE active = 1 AND source_type != 'split_parent'
           AND (short_name_status IN ('pending', 'failed') OR trim(short_name) = '')
           AND NOT (trim(short_name) != '' AND short_name_status = 'completed')`,
      )
      .get() as { c: number };
    if (eligible.c === 0) {
      return jsonOk({ batch: null, skipped: false, message: '没有待处理商品' });
    }
    const batchId = createBatch(db, { model: config.model, prompt: config.prompt, rulePreset: shortNameRulePreset() });
    // Local Node server: continue workers after response so the UI can poll live stats.
    void runBatch(batchId).catch((err) => {
      console.error('short-name batch failed', err);
    });
    return jsonOk({ batch: getBatchSnapshot(db, batchId) });
  }
  if (action === 'resume') {
    if (!body.batchId) return jsonError('缺少批次 ID', 400);
    recoverStaleRunningItems(db, body.batchId);
    void runBatch(body.batchId).catch((err) => {
      console.error('short-name batch resume failed', err);
    });
    return jsonOk({ batch: getBatchSnapshot(db, body.batchId) });
  }
  if (action === 'regenerate_failed') {
    if (!body.batchId) return jsonError('缺少批次 ID', 400);
    const active = getActiveBatch(db);
    if (active) return jsonOk({ batch: active });
    const rows = db.prepare(`SELECT product_id FROM short_name_batch_items WHERE batch_id=? AND status='final_failed'`).all(body.batchId) as Array<{ product_id: number }>;
    if (rows.length === 0) return jsonOk({ batch: getBatchSnapshot(db, body.batchId) });
    const batchId = createBatchForProductIds(db, rows.map((row) => row.product_id), { model: config.model, prompt: config.prompt, rulePreset: shortNameRulePreset() });
    void runBatch(batchId).catch((err) => {
      console.error('short-name regenerate_failed failed', err);
    });
    return jsonOk({ batch: getBatchSnapshot(db, batchId) });
  }
  if (action === 'regenerate_one') {
    if (!body.productId) return jsonError('缺少商品 ID', 400);
    const active = getActiveBatch(db);
    if (active) return jsonOk({ batch: active });
    const batchId = createBatchForProductIds(db, [body.productId], { model: config.model, prompt: config.prompt, rulePreset: shortNameRulePreset() });
    void runBatch(batchId).catch((err) => {
      console.error('short-name regenerate_one failed', err);
    });
    return jsonOk({ batch: getBatchSnapshot(db, batchId) });
  }
  return jsonError('不支持的操作', 400);
}
