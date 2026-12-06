import crypto from 'node:crypto';

import { buildShortNameV2Input, type ShortNameV2Input } from '@/lib/short-name-v2/input';
import {
  SHORT_NAME_V2_PROMPT_VERSION,
  SHORT_NAME_V2_RULE_METADATA,
  SHORT_NAME_V2_RULE_VERSION,
} from '@/lib/short-name-v2/rules';

export const SHORT_NAME_V2_PREVIEW_SEED = 'jc-short-name-v2-preview-20260907';
export const SHORT_NAME_V2_PREVIEW_SIZE = 20;
export const SHORT_NAME_V2_PREVIEW_SEGMENT_QUOTA = 5;
export const SHORT_NAME_V2_PREVIEW_MAX_REQUESTS = 40;

export type ShortNamePreviewSegment =
  | 'ordinary_clear'
  | 'sku_conflict'
  | 'fragment_or_unknown_code'
  | 'sales_unit_ambiguity';

export interface ShortNameAuditCsvRow {
  productId: number;
  sourceType: string;
  active: boolean;
  originalName: string;
  originalColor: string;
  originalSpec: string;
  currentShortName: string;
  currentShortNameStatus: string;
  currentShortNameProvenance: string;
  currentShortNameProvenanceNote: string;
  latestAiPromptHash: string;
  latestAiModel: string;
  latestAiBatchId: string;
  [key: string]: string | number | boolean;
}

export interface ShortNamePreviewItem {
  ordinal: number;
  productId: number;
  segment: ShortNamePreviewSegment;
  sourceType: string;
  active: boolean;
  original: {
    name: string;
    color: string;
    spec: string;
    summary: string;
  };
  currentShortName: {
    value: string;
    source: string;
    sourceNote: string;
    isVerifiedAiOutput: false;
    isGoldenAnswer: false;
  };
  v2Input: {
    inputHash: string;
    cleaned: ShortNameV2Input['cleaned'];
    ambiguityCodes: string[];
  };
  requestPlan: {
    legacy: ShortNamePreviewRequest;
    v2: ShortNamePreviewRequest;
  };
}

export interface ShortNamePreviewRequest {
  requestOrdinal: number;
  version: 'legacy_current_config' | 'v2_candidate';
  productId: number;
  plannedOnly: true;
  networkCall: false;
  promptHash: string;
  promptVersion: string;
  model: string;
  inputHash: string;
  baselineSource: 'same_run_required';
}

export interface ShortNamePreviewPlan {
  schemaVersion: 'short-name-v2-preview-plan-v1';
  status: 'READY_FOR_BOUNDED_LIVE_EVAL_APPROVAL';
  planOnly: true;
  networkCalls: 0;
  productionDbWrites: 0;
  seed: string;
  sampleSize: number;
  segmentQuotas: Record<ShortNamePreviewSegment, number>;
  plannedRequestCount: number;
  maximumAllowedRequests: number;
  comparison: {
    requiresSameRunLegacyAndV2: true;
    currentShortNamesAreNotBaseline: true;
    currentShortNameInterpretation: string;
  };
  rules: {
    ruleVersion: string;
    promptVersion: string;
    promptHash: string;
  };
  items: ShortNamePreviewItem[];
}

const SEGMENTS: ShortNamePreviewSegment[] = [
  'ordinary_clear',
  'sku_conflict',
  'fragment_or_unknown_code',
  'sales_unit_ambiguity',
];

const SKU_TOKEN_PATTERN = /(?:\b[A-Z]{1,8}[-－]?\d{2,8}\b|\b\d{1,3}#款\b|\b[A-Z]\d{1,3}\b)/giu;

function text(value: unknown): string {
  return value == null ? '' : String(value);
}

function asBoolean(value: string): boolean {
  return /^(?:1|true|yes)$/i.test(value.trim());
}

/** Parse RFC-4180-style CSV without opening the product database. */
export function parseShortNameAuditCsv(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;

  for (let index = 0; index < csv.length; index += 1) {
    const character = csv[index];
    if (quoted) {
      if (character === '"' && csv[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        field += character;
      }
      continue;
    }
    if (character === '"' && field.length === 0) {
      quoted = true;
    } else if (character === ',') {
      row.push(field);
      field = '';
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && csv[index + 1] === '\n') index += 1;
      row.push(field);
      field = '';
      if (row.some((value) => value.length > 0)) rows.push(row);
      row = [];
    } else {
      field += character;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((value) => value.length > 0)) rows.push(row);
  }
  return rows;
}

export function auditRowsFromCsv(csv: string): ShortNameAuditCsvRow[] {
  const records = parseShortNameAuditCsv(csv);
  const header = (records.shift() ?? []).map((value) => value.replace(/^\uFEFF/u, '').trim());
  const index = new Map(header.map((name, position) => [name, position]));
  const valueAt = (row: string[], name: string): string => text(row[index.get(name) ?? -1]);
  return records
    .map((row) => {
      const raw: Record<string, string> = {};
      for (const [name, position] of index.entries()) raw[name] = text(row[position]);
      return {
        ...raw,
        productId: Number(valueAt(row, 'product_id')),
        sourceType: valueAt(row, 'source_type'),
        active: asBoolean(valueAt(row, 'active')),
        originalName: valueAt(row, 'original_name'),
        originalColor: valueAt(row, 'original_color'),
        originalSpec: valueAt(row, 'original_spec'),
        currentShortName: valueAt(row, 'short_name'),
        currentShortNameStatus: valueAt(row, 'short_name_status'),
        currentShortNameProvenance: valueAt(row, 'short_name_provenance'),
        currentShortNameProvenanceNote: valueAt(row, 'provenance_note'),
        latestAiPromptHash: valueAt(row, 'latest_ai_prompt_hash'),
        latestAiModel: valueAt(row, 'latest_ai_model'),
        latestAiBatchId: valueAt(row, 'latest_ai_batch_id'),
      };
    })
    .filter((row) => Number.isSafeInteger(row.productId) && row.productId > 0);
}

function seededKey(seed: string, productId: number): string {
  return crypto.createHash('sha256').update(`${seed}\u0000${productId}`, 'utf8').digest('hex');
}

function skuTokens(value: string): string[] {
  SKU_TOKEN_PATTERN.lastIndex = 0;
  return [...value.matchAll(SKU_TOKEN_PATTERN)].map((match) => match[0].toUpperCase().replace('－', '-'));
}

export function classifyShortNamePreviewRow(row: ShortNameAuditCsvRow): ShortNamePreviewSegment {
  const input = buildShortNameV2Input({
    rawName: row.originalName,
    rawColor: row.originalColor,
    rawSpec: row.originalSpec,
  });
  if (input.ambiguities.some((ambiguity) => ambiguity.code === 'SALES_UNIT_AMBIGUOUS')) return 'sales_unit_ambiguity';
  if (input.ambiguities.some((ambiguity) => ambiguity.code === 'INPUT_FRAGMENT' || ambiguity.code === 'ROLE_NOT_EVIDENCED')) {
    return 'fragment_or_unknown_code';
  }

  const nameTokens = skuTokens(row.originalName);
  const selectedTokens = skuTokens(`${row.originalColor} ${row.originalSpec}`);
  const allTokens = [...new Set([...nameTokens, ...selectedTokens])];
  if (allTokens.length >= 2 && (new Set(nameTokens).size > 0 && new Set(selectedTokens).size > 0 && nameTokens.some((token) => !selectedTokens.includes(token)) || allTokens.length > 1)) {
    return 'sku_conflict';
  }
  return 'ordinary_clear';
}

function shortSummary(input: ShortNameV2Input): string {
  return [input.cleaned.name, input.cleaned.color, input.cleaned.spec].filter(Boolean).join(' | ');
}

function truncate(value: string, maxLength = 180): string {
  const points = Array.from(value);
  return points.length <= maxLength ? value : `${points.slice(0, maxLength - 1).join('')}…`;
}

function sortedRows(rows: ShortNameAuditCsvRow[], seed: string): ShortNameAuditCsvRow[] {
  return [...rows].sort((left, right) => {
    const leftKey = seededKey(seed, left.productId);
    const rightKey = seededKey(seed, right.productId);
    return leftKey.localeCompare(rightKey) || left.productId - right.productId;
  });
}

/** Select exactly twenty real audit rows, with a deterministic 5×4 stratum. */
export function selectShortNamePreviewRows(
  rows: ShortNameAuditCsvRow[],
  seed = SHORT_NAME_V2_PREVIEW_SEED,
  sampleSize = SHORT_NAME_V2_PREVIEW_SIZE,
): Array<{ row: ShortNameAuditCsvRow; segment: ShortNamePreviewSegment }> {
  if (sampleSize !== SHORT_NAME_V2_PREVIEW_SIZE) throw new Error(`V2 preview sample size is fixed at ${SHORT_NAME_V2_PREVIEW_SIZE}`);
  const candidates = rows.filter((row) => row.active && row.sourceType !== 'split_parent');
  const grouped = new Map<ShortNamePreviewSegment, ShortNameAuditCsvRow[]>(SEGMENTS.map((segment) => [segment, []]));
  for (const row of sortedRows(candidates, seed)) grouped.get(classifyShortNamePreviewRow(row))?.push(row);

  const selected: Array<{ row: ShortNameAuditCsvRow; segment: ShortNamePreviewSegment }> = [];
  const selectedIds = new Set<number>();
  for (const segment of SEGMENTS) {
    for (const row of (grouped.get(segment) ?? []).slice(0, SHORT_NAME_V2_PREVIEW_SEGMENT_QUOTA)) {
      selected.push({ row, segment });
      selectedIds.add(row.productId);
    }
  }

  // A malformed or unusually small audit export should fail loudly instead of
  // silently changing the denominator. The normal audit export has ample rows
  // in each stratum, but deterministic fill keeps the contract explicit.
  if (selected.length < sampleSize) {
    for (const row of sortedRows(candidates, seed)) {
      if (selected.length >= sampleSize) break;
      if (selectedIds.has(row.productId)) continue;
      selected.push({ row, segment: classifyShortNamePreviewRow(row) });
      selectedIds.add(row.productId);
    }
  }
  if (selected.length !== sampleSize) throw new Error(`Audit CSV has only ${selected.length} eligible rows; exactly ${sampleSize} are required`);

  return selected
    .sort((left, right) => left.segment.localeCompare(right.segment) || left.row.productId - right.row.productId)
    .map((item, index) => ({ ...item, ordinal: index + 1 } as typeof item & { ordinal: number }))
    .map(({ ordinal: _ordinal, ...item }) => item);
}

function makeRequest(
  requestOrdinal: number,
  version: ShortNamePreviewRequest['version'],
  row: ShortNameAuditCsvRow,
  inputHash: string,
): ShortNamePreviewRequest {
  const isV2 = version === 'v2_candidate';
  return {
    requestOrdinal,
    version,
    productId: row.productId,
    plannedOnly: true,
    networkCall: false,
    promptHash: isV2 ? SHORT_NAME_V2_RULE_METADATA.promptSha256 : row.latestAiPromptHash || 'unknown-current-config',
    promptVersion: isV2 ? SHORT_NAME_V2_PROMPT_VERSION : 'legacy-current-config',
    model: isV2 ? row.latestAiModel || 'current-settings-model' : row.latestAiModel || 'current-settings-model',
    inputHash,
    baselineSource: 'same_run_required',
  };
}

export function buildShortNamePreviewPlan(
  rows: ShortNameAuditCsvRow[],
  seed = SHORT_NAME_V2_PREVIEW_SEED,
): ShortNamePreviewPlan {
  const selected = selectShortNamePreviewRows(rows, seed);
  const items: ShortNamePreviewItem[] = selected.map(({ row, segment }, index) => {
    const input = buildShortNameV2Input({
      rawName: row.originalName,
      rawColor: row.originalColor,
      rawSpec: row.originalSpec,
    });
    return {
      ordinal: index + 1,
      productId: row.productId,
      segment,
      sourceType: row.sourceType,
      active: row.active,
      original: {
        name: row.originalName,
        color: row.originalColor,
        spec: row.originalSpec,
        summary: truncate(shortSummary(input)),
      },
      currentShortName: {
        value: row.currentShortName,
        source: row.currentShortNameProvenance || 'UNKNOWN',
        sourceNote: row.currentShortNameProvenanceNote || '来源未证实；不得作为旧模型输出或人工黄金答案。',
        isVerifiedAiOutput: false,
        isGoldenAnswer: false,
      },
      v2Input: {
        inputHash: input.inputHash,
        cleaned: input.cleaned,
        ambiguityCodes: input.ambiguities.map((ambiguity) => ambiguity.code),
      },
      requestPlan: {
        legacy: makeRequest(index + 1, 'legacy_current_config', row, input.inputHash),
        v2: makeRequest(index + 1 + SHORT_NAME_V2_PREVIEW_SIZE, 'v2_candidate', row, input.inputHash),
      },
    };
  });

  const segmentQuotas = Object.fromEntries(SEGMENTS.map((segment) => [segment, items.filter((item) => item.segment === segment).length])) as Record<ShortNamePreviewSegment, number>;
  return {
    schemaVersion: 'short-name-v2-preview-plan-v1',
    status: 'READY_FOR_BOUNDED_LIVE_EVAL_APPROVAL',
    planOnly: true,
    networkCalls: 0,
    productionDbWrites: 0,
    seed,
    sampleSize: items.length,
    segmentQuotas,
    plannedRequestCount: items.length * 2,
    maximumAllowedRequests: SHORT_NAME_V2_PREVIEW_MAX_REQUESTS,
    comparison: {
      requiresSameRunLegacyAndV2: true,
      currentShortNamesAreNotBaseline: true,
      currentShortNameInterpretation: 'Context only. Current short_name may be manual, legacy, or unknown; it is not treated as reliable AI output or a gold answer.',
    },
    rules: {
      ruleVersion: SHORT_NAME_V2_RULE_VERSION,
      promptVersion: SHORT_NAME_V2_PROMPT_VERSION,
      promptHash: SHORT_NAME_V2_RULE_METADATA.promptSha256,
    },
    items,
  };
}
