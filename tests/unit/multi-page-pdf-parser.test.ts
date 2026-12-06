import { describe, expect, it } from 'vitest';
import { parsePdfDocument } from '@/lib/pdf-parser';
import {
  parseBuyerOrderPreviewTable,
  parseOrderPdfFactsFromText,
} from '@/lib/pdf-parser-core';
import {
  MULTI_PAGE_BUYER_PREVIEW_PAGE_1,
  MULTI_PAGE_BUYER_PREVIEW_PAGE_2,
  MULTI_PAGE_BUYER_PREVIEW_TEXT,
} from '../fixtures/multi-page-buyer-preview-text';

describe('1688 multi-page product table continuation', () => {
  it('keeps an existing single-page order result unchanged', () => {
    const facts = parseOrderPdfFactsFromText(`${MULTI_PAGE_BUYER_PREVIEW_PAGE_1}\n货品总量：780`);
    expect(facts.items).toHaveLength(7);
    expect(facts.totalQuantity).toBe(780);
    expect(facts.orderWarnings).not.toContain('declared_total_quantity_mismatch:780:780');
  });

  it('merges page 1 rows 1-7 with the headerless page 2 row 8', () => {
    const document = parsePdfDocument(MULTI_PAGE_BUYER_PREVIEW_TEXT);
    expect(document).toMatchObject({
      parserVersion: 'deterministic-parser-v13',
      parseStatus: 'success',
      orderCount: 1,
    });
    expect(document.orders).toHaveLength(1);
    expect(document.orders[0].orderNo).toBe('5119931232001106821');
    expect(document.orders[0].waybillNumbers).toContain('79013264775227');
    expect(document.orders[0].items).toHaveLength(8);
    expect(document.orders[0].items.map((item) => item.pdfItemIndex)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(document.orders[0].items.reduce((sum, item) => sum + item.originalQuantity, 0)).toBe(880);
    expect(document.orders[0].warnings).not.toContain('declared_total_quantity_mismatch:880:780');
  });

  it('parses the lone continuation row without requiring an order header', () => {
    const rows = parseBuyerOrderPreviewTable(MULTI_PAGE_BUYER_PREVIEW_PAGE_2);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      sourceRowIndex: 8,
      itemNumber: 'mnfzpt-sj',
      quantity: 100,
      unitPriceRmb: 0.14,
      lineSubtotalRmb: 14.01,
      allocatedDiscountRmb: 0.01,
    });
    expect(rows[0].originalName).toContain('儿童创意造景3d立体拼图');
    expect(rows[0].originalName).toContain('玩具 小礼物摆件');
    expect(rows[0].spec).toContain('迷你小');
  });

  it('ignores repeated headers, page artifacts, totals and buyer messages', () => {
    const facts = parseOrderPdfFactsFromText(MULTI_PAGE_BUYER_PREVIEW_TEXT);
    expect(facts.items.map((item) => item.sourceRowIndex)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(new Set(facts.items.map((item) => item.sourceRowIndex)).size).toBe(8);
    expect(facts.items.map((item) => item.shipmentBlockIndex)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(facts.items.some((item) => /序号|货品合计|买家留言|https:\/\//.test(item.originalName))).toBe(false);
    expect(facts.totalQuantity).toBe(880);
    expect(facts.orderWarnings.some((warning) => warning.startsWith('logistics_lineage_incomplete:'))).toBe(false);
    expect(facts.orderWarnings.some((warning) => warning.startsWith('declared_total_quantity_mismatch:'))).toBe(false);
  });

  it('filters an identical same-sequence name/spec/quantity render copy', () => {
    const duplicatedPage2 = MULTI_PAGE_BUYER_PREVIEW_PAGE_2.replace(
      '8 mnfzpt-sj',
      `7 sku-07\n示例吹球玩具名称第一行\n尺寸：随机一款\n名称第二行 100 0.35 元/个 -0.05 34.95\n8 mnfzpt-sj`,
    );
    const rows = parseBuyerOrderPreviewTable(`${MULTI_PAGE_BUYER_PREVIEW_PAGE_1}\n${duplicatedPage2}`);
    expect(rows).toHaveLength(8);
    expect(rows.filter((row) => row.sourceRowIndex === 7)).toHaveLength(1);
    expect(rows.filter((row) => row.sourceRowIndex === 8)).toHaveLength(1);
    const facts = parseOrderPdfFactsFromText(`${MULTI_PAGE_BUYER_PREVIEW_PAGE_1}\n${duplicatedPage2}`);
    expect(facts.coverage).toMatchObject({
      status: 'complete',
      parsedProductCount: 8,
      duplicateSequences: [],
    });
    expect(facts.orderWarnings).not.toContain('duplicate_sequence:7');
  });

  it('keeps a same-sequence content conflict blocking for manual review', () => {
    const conflictingPage2 = MULTI_PAGE_BUYER_PREVIEW_PAGE_2.replace(
      '8 mnfzpt-sj',
      `7 sku-conflict\n冲突商品名称\n尺寸：不同规格\n冲突内容 100 0.35 元/个 -0.05 34.95\n8 mnfzpt-sj`,
    );
    const rows = parseBuyerOrderPreviewTable(`${MULTI_PAGE_BUYER_PREVIEW_PAGE_1}\n${conflictingPage2}`);
    expect(rows).toHaveLength(9);
    expect(rows.filter((row) => row.sourceRowIndex === 7)).toHaveLength(2);
    const facts = parseOrderPdfFactsFromText(`${MULTI_PAGE_BUYER_PREVIEW_PAGE_1}\n${conflictingPage2}`);
    expect(facts.coverage).toMatchObject({
      status: 'incomplete',
      parsedProductCount: 9,
      duplicateSequences: [7],
    });
    expect(facts.orderWarnings).toContain('duplicate_sequence:7');
    expect(facts.orderWarnings).toContain('coverage_incomplete:9:980:880');
  });

  it('removes an unmistakable hidden template candidate without relaxing unknown-row diagnostics', () => {
    const page2WithTemplate = MULTI_PAGE_BUYER_PREVIEW_PAGE_2.replace(
      '8 mnfzpt-sj',
      `7 {{template.productName}}\n{{template.specification}}\n1 1.00 元/个 0.00 1.00\n8 mnfzpt-sj`,
    );
    const facts = parseOrderPdfFactsFromText(`${MULTI_PAGE_BUYER_PREVIEW_PAGE_1}\n${page2WithTemplate}`);
    expect(facts.coverage).toMatchObject({
      status: 'complete',
      parsedProductCount: 8,
      parsedQuantitySum: 880,
      duplicateSequences: [],
      unparsedCandidateRows: [],
    });
  });
});
