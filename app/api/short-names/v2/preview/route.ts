import Database from 'better-sqlite3';
import { DB_PATH } from '@/lib/paths';
import { jsonError, jsonOk } from '@/lib/api-utils';
import {
  buildShortNamePreviewPlan,
  SHORT_NAME_V2_PREVIEW_MAX_REQUESTS,
  SHORT_NAME_V2_PREVIEW_SEED,
  SHORT_NAME_V2_PREVIEW_SIZE,
} from '@/lib/short-name-v2/preview';
import {
  SHORT_NAME_V2_CONTRACT_VERSION,
  SHORT_NAME_V2_PROMPT_VERSION,
  SHORT_NAME_V2_RULE_METADATA,
  SHORT_NAME_V2_RULE_VERSION,
} from '@/lib/short-name-v2/rules';

export const runtime = 'nodejs';

/**
 * Read-only metadata endpoint for the bounded preview workflow. It does not
 * open the application database, run startup/migrations, call DeepSeek, or
 * create a batch. The CSV-driven plan is produced by the local script.
 */
export async function GET(request: Request) {
  const metadata = {
    status: 'READY_FOR_BOUNDED_LIVE_EVAL_APPROVAL',
    planOnly: true,
    networkCalls: 0,
    productionDbWrites: 0,
    seed: SHORT_NAME_V2_PREVIEW_SEED,
    sampleSize: SHORT_NAME_V2_PREVIEW_SIZE,
    plannedRequestCount: SHORT_NAME_V2_PREVIEW_MAX_REQUESTS,
    rules: {
      ruleVersion: SHORT_NAME_V2_RULE_VERSION,
      promptVersion: SHORT_NAME_V2_PROMPT_VERSION,
      promptHash: SHORT_NAME_V2_RULE_METADATA.promptSha256,
      contractVersion: SHORT_NAME_V2_CONTRACT_VERSION,
    },
    nextStep: '先审阅固定20条请求计划；真实调用须另行获得明确预算与批准。',
  } as const;
  if (new URL(request.url).searchParams.get('mode') === 'metadata') return jsonOk(metadata);

  // This endpoint is intentionally independent from application startup. A
  // readonly connection plus query_only prevents migrations, counters or
  // other startup side effects while selecting the current 20 products.
  const db = new Database(DB_PATH, { readonly: true, fileMustExist: true });
  try {
    db.pragma('query_only = ON');
    const rows = db.prepare(`
      SELECT id, source_type, active, original_name, original_color, original_spec,
             short_name, short_name_status, created_at, updated_at
      FROM products
      WHERE active = 1 AND source_type != 'split_parent'
      ORDER BY id
    `).all() as Array<Record<string, unknown>>;
    const auditRows = rows.map((row) => ({
      productId: Number(row.id), sourceType: String(row.source_type ?? ''), active: Number(row.active) === 1,
      originalName: String(row.original_name ?? ''), originalColor: String(row.original_color ?? ''), originalSpec: String(row.original_spec ?? ''),
      currentShortName: String(row.short_name ?? ''), currentShortNameStatus: String(row.short_name_status ?? ''), currentShortNameProvenance: 'UNKNOWN',
      currentShortNameProvenanceNote: '来源未证实；只读预览不把当前短名当作 AI 输出或黄金答案。',
      latestAiBatchId: '', latestAiModel: '', latestAiPromptHash: '',
    }));
    const plan = buildShortNamePreviewPlan(auditRows);
    return jsonOk({ ...plan, candidateActive: false, apiCalls: 0, productionWrites: 0, source: 'readonly_products_select' });
  } finally {
    db.close();
  }
}

export async function POST() {
  return jsonError('此预览入口仅支持 GET 只读元数据；请先审阅固定20条计划并另行批准真实评测。', 405);
}
