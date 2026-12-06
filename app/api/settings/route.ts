import { ensureAppReady } from '@/lib/startup';
import { getDb, setSetting } from '@/lib/db';
import { maskApiKey, DEFAULT_DEEPSEEK_PROMPT } from '@/lib/deepseek';
import { jsonError, jsonOk } from '@/lib/api-utils';
import {
  DEFAULT_SHORT_NAME_RULE_PRESET,
  SHORT_NAME_RULE_PRESETS,
  SHORT_NAME_RULE_PRESET_SETTING,
  isShortNameRulePreset,
  normalizeShortNameRulePreset,
} from '@/lib/short-name-v2/preset';
import {
  SHORT_NAME_V2_CONTRACT_VERSION,
  SHORT_NAME_V2_PROMPT_VERSION,
  SHORT_NAME_V2_RULE_METADATA,
  SHORT_NAME_V2_RULE_VERSION,
} from '@/lib/short-name-v2/rules';

export const runtime = 'nodejs';

const SETTING_KEYS = [
  'exchange_rate',
  'deepseek_model',
  'deepseek_api_key',
  'deepseek_prompt',
  SHORT_NAME_RULE_PRESET_SETTING,
  'pdf_date_basis',
  'image_retention_months',
  'default_product_code',
  'last_db_backup_at',
  'last_image_cleanup_at',
  'last_image_cleanup_count',
] as const;

function publicSettings(settings: Record<(typeof SETTING_KEYS)[number], string>) {
  return {
    exchange_rate: settings.exchange_rate,
    deepseek_model: settings.deepseek_model,
    deepseek_api_key_configured: settings.deepseek_api_key.trim().length > 0,
    deepseek_api_key_masked: maskApiKey(settings.deepseek_api_key),
    deepseek_prompt: settings.deepseek_prompt,
    short_name_rule_preset: settings.short_name_rule_preset,
    pdf_date_basis: settings.pdf_date_basis,
    image_retention_months: settings.image_retention_months,
    default_product_code: settings.default_product_code,
    last_db_backup_at: settings.last_db_backup_at,
    last_image_cleanup_at: settings.last_image_cleanup_at,
    last_image_cleanup_count: settings.last_image_cleanup_count,
  };
}

export async function GET() {
  ensureAppReady();
  const db = getDb();

  const rows = db.prepare(`SELECT key, value FROM app_settings`).all() as Array<{ key: string; value: string }>;
  const map = new Map(rows.map((r) => [r.key, r.value]));

  const settings = {} as Record<(typeof SETTING_KEYS)[number], string>;
  for (const key of SETTING_KEYS) {
    settings[key] = map.get(key) ?? '';
  }

  // A missing or malformed value is deliberately exposed as legacy.  GET is
  // read-only: it must not backfill this default into app_settings.
  settings[SHORT_NAME_RULE_PRESET_SETTING] = normalizeShortNameRulePreset(
    map.get(SHORT_NAME_RULE_PRESET_SETTING),
  );

  if (!settings.deepseek_prompt) {
    settings.deepseek_prompt = DEFAULT_DEEPSEEK_PROMPT;
  }

  return jsonOk({
    settings: {
      ...publicSettings(settings),
      short_name_v2_candidate: {
        label: 'JC 直播短名 V2（候选）',
        ruleVersion: SHORT_NAME_V2_RULE_VERSION,
        promptVersion: SHORT_NAME_V2_PROMPT_VERSION,
        contractVersion: SHORT_NAME_V2_CONTRACT_VERSION,
        promptSha256: SHORT_NAME_V2_RULE_METADATA.promptSha256,
        maxLength: SHORT_NAME_V2_RULE_METADATA.maxLength,
        preset: SHORT_NAME_RULE_PRESETS.V2_CANDIDATE,
        defaultPreset: DEFAULT_SHORT_NAME_RULE_PRESET,
        productionStatus: 'PRODUCTION_RULE_NOT_ACTIVATED',
        keyChanges: [
          '按已选 SKU 事实优先，保留可区分的型号/款式/规格',
          '区分供货包装、采购倍数与直播销售单位；歧义转人工确认',
          '严格一行 JSON shortName 输出，并拒绝格式污染与无依据扩写',
        ],
      },
    },
  });
}

export async function PATCH(request: Request) {
  ensureAppReady();

  const body = (await request.json()) as Record<string, unknown>;
  const allowed = new Set(SETTING_KEYS.filter((k) => !k.startsWith('last_')));

  const pending: Array<[string, string]> = [];
  for (const [key, value] of Object.entries(body)) {
    if (!allowed.has(key as (typeof SETTING_KEYS)[number])) continue;

    if (key === SHORT_NAME_RULE_PRESET_SETTING) {
      const normalized = String(value).trim();
      if (!isShortNameRulePreset(normalized)) {
        return jsonError('短名规则预设无效：只能选择 legacy 或 v2-candidate');
      }
      pending.push([key, normalized]);
      continue;
    }

    if (key === 'deepseek_api_key' && String(value).includes('*')) continue;
    const normalized =
      key === 'deepseek_api_key' || key === 'deepseek_model' ? String(value).trim() : String(value);
    pending.push([key, normalized]);
  }

  if (pending.length === 0) return jsonError('无有效设置项');

  let updated = 0;
  for (const [key, normalized] of pending) {
    setSetting(key, normalized);
    updated += 1;
  }

  if (updated === 0) return jsonError('无有效设置项');

  return GET();
}
