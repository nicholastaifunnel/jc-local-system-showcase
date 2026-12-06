import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  auditRowsFromCsv,
  buildShortNamePreviewPlan,
  classifyShortNamePreviewRow,
  SHORT_NAME_V2_PREVIEW_MAX_REQUESTS,
  SHORT_NAME_V2_PREVIEW_SEED,
  selectShortNamePreviewRows,
  type ShortNameAuditCsvRow,
} from '@/lib/short-name-v2/preview';
import { parsePreviewArgs } from '@/scripts/preview-short-name-v2';

function row(productId: number, segment: 'ordinary' | 'sku' | 'fragment' | 'sales'): ShortNameAuditCsvRow {
  const values = {
    ordinary: {
      originalName: `清晰商品${productId}`,
      originalColor: '红色',
      originalSpec: 'A5',
    },
    sku: {
      originalName: `模型TS${String(productId).padStart(3, '0')}套装`,
      originalColor: '蓝色',
      originalSpec: `TS${String(productId + 1).padStart(3, '0')}配件`,
    },
    fragment: {
      originalName: `残片商品${productId}[`,
      originalColor: '011#款',
      originalSpec: '',
    },
    sales: {
      originalName: `批发商品${productId}`,
      originalColor: '红色',
      originalSpec: '2本一箱',
    },
  }[segment];
  return {
    productId,
    sourceType: 'import',
    active: true,
    ...values,
    currentShortName: `旧短名${productId}`,
    currentShortNameStatus: 'completed',
    currentShortNameProvenance: 'UNKNOWN',
    currentShortNameProvenanceNote: 'test context only',
    latestAiPromptHash: 'legacy-hash',
    latestAiModel: 'legacy-model',
    latestAiBatchId: '',
  };
}

function syntheticRows(): ShortNameAuditCsvRow[] {
  return [
    ...Array.from({ length: 5 }, (_, index) => row(100 + index, 'ordinary')),
    ...Array.from({ length: 5 }, (_, index) => row(200 + index, 'sku')),
    ...Array.from({ length: 5 }, (_, index) => row(300 + index, 'fragment')),
    ...Array.from({ length: 5 }, (_, index) => row(400 + index, 'sales')),
  ];
}

describe('short-name V2 preview plan', () => {
  it('parses quoted audit fields without needing SQLite', () => {
    const rows = auditRowsFromCsv([
      'product_id,source_type,active,original_name,original_color,original_spec,short_name,short_name_provenance,provenance_note',
      '7,import,1,"名称,带逗号","颜色\n换行",规格,"旧名","UNKNOWN","not a gold answer"',
    ].join('\n'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      productId: 7,
      originalName: '名称,带逗号',
      originalColor: '颜色\n换行',
      currentShortName: '旧名',
      currentShortNameProvenance: 'UNKNOWN',
    });
  });

  it('selects exactly 20 rows with four stable strata', () => {
    const rows = syntheticRows();
    const first = selectShortNamePreviewRows(rows, SHORT_NAME_V2_PREVIEW_SEED);
    const second = selectShortNamePreviewRows([...rows].reverse(), SHORT_NAME_V2_PREVIEW_SEED);
    expect(first).toHaveLength(20);
    expect(first.map((item) => item.row.productId)).toEqual(second.map((item) => item.row.productId));
    expect(Object.fromEntries(['ordinary_clear', 'sku_conflict', 'fragment_or_unknown_code', 'sales_unit_ambiguity'].map((segment) => [segment, first.filter((item) => item.segment === segment).length]))).toEqual({
      ordinary_clear: 5,
      sku_conflict: 5,
      fragment_or_unknown_code: 5,
      sales_unit_ambiguity: 5,
    });
    expect(first.every((item) => item.row.productId > 0)).toBe(true);
  });

  it('builds a plan with 20 items, two planned calls each, and no live side effects', () => {
    const plan = buildShortNamePreviewPlan(syntheticRows());
    expect(plan.sampleSize).toBe(20);
    expect(plan.plannedRequestCount).toBe(40);
    expect(plan.maximumAllowedRequests).toBe(SHORT_NAME_V2_PREVIEW_MAX_REQUESTS);
    expect(plan.networkCalls).toBe(0);
    expect(plan.productionDbWrites).toBe(0);
    expect(plan.planOnly).toBe(true);
    expect(plan.comparison.currentShortNamesAreNotBaseline).toBe(true);
    expect(plan.items).toHaveLength(20);
    expect(plan.items.every((item) => item.currentShortName.isGoldenAnswer === false && item.currentShortName.isVerifiedAiOutput === false)).toBe(true);
    expect(plan.items.every((item) => item.requestPlan.legacy.plannedOnly && item.requestPlan.v2.plannedOnly)).toBe(true);
    expect(plan.items.every((item) => !item.requestPlan.legacy.networkCall && !item.requestPlan.v2.networkCall)).toBe(true);
  });

  it('uses the same input hash and plan for the same seed', () => {
    const left = buildShortNamePreviewPlan(syntheticRows(), 'stable-seed');
    const right = buildShortNamePreviewPlan(syntheticRows(), 'stable-seed');
    expect(JSON.stringify(left)).toBe(JSON.stringify(right));
    expect(new Set(left.items.map((item) => item.v2Input.inputHash)).size).toBeGreaterThan(1);
  });

  it('keeps default CLI mode plan-only and requires all explicit live guards', () => {
    const parsed = parsePreviewArgs([]);
    expect(parsed).toMatchObject({ allowPaidApi: false, seed: SHORT_NAME_V2_PREVIEW_SEED });
    expect(() => parsePreviewArgs(['--allow-paid-api'])).toThrow(/--ids-file/);
    expect(() => parsePreviewArgs(['--ids-file', 'ids.txt', '--max-requests', '20'])).toThrow(/--allow-paid-api/);
    expect(() => parsePreviewArgs(['--allow-paid-api', '--ids-file', 'ids.txt', '--max-requests', '41'])).toThrow(/between 1 and 40/);

    // This source-level guard keeps the default preview from acquiring a
    // network call or an application/DB startup dependency by accident.
    const source = fs.readFileSync(path.resolve(process.cwd(), 'scripts', 'preview-short-name-v2.ts'), 'utf8');
    expect(source).not.toMatch(/\bfetch\s*\(/u);
    expect(source).not.toMatch(/\b(?:getDb|runMigrations|ensureAppReady|getBatchSnapshot)\s*\(/u);
  });

  it('classifies the four representative strata from raw audit fields', () => {
    expect(classifyShortNamePreviewRow(row(1, 'ordinary'))).toBe('ordinary_clear');
    expect(classifyShortNamePreviewRow(row(2, 'sku'))).toBe('sku_conflict');
    expect(classifyShortNamePreviewRow(row(3, 'fragment'))).toBe('fragment_or_unknown_code');
    expect(classifyShortNamePreviewRow(row(4, 'sales'))).toBe('sales_unit_ambiguity');
  });
});
