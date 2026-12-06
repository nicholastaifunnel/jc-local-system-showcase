import { describe, expect, it } from 'vitest';
import {
  evaluateQuantityIntegrity,
  evaluateQuantityIntegrityAfterStrongRowValidation,
  indexesAreComplete,
  warningMustNotGenerateWritePlan,
} from '@/lib/import-quantity-integrity';
import { buildRepairPlan } from '@/lib/import-repair';
import { explainImportWarning, explainProductCompleteness } from '@/lib/import-audit';
import type { ParsedDocument } from '@/lib/pdf-parser';

function rows(specs: Array<[number, number, number, number]>) {
  return specs.map(([pdfItemIndex, quantity, unitPrice, lineAmount]) => ({
    pdfItemIndex,
    quantity,
    unitPrice,
    lineAmount,
  }));
}

describe('import quantity integrity matrix', () => {
  it('PASS when product rows complete and quantity sum matches declared total', () => {
    const result = evaluateQuantityIntegrity({
      productRows: rows([
        [1, 5, 86.1, 387.45],
        [2, 3, 73.5, 198.45],
        [3, 5, 81, 364.5],
        [4, 5, 54.8, 246.6],
        [5, 5, 86.1, 387.45],
      ]),
      declaredTotalQuantity: 23,
      indexesComplete: true,
      rowFieldsComplete: true,
      lineAmountSumMatchesSubtotal: true,
    });
    expect(result.status).toBe('complete');
    expect(result.quantitySum).toBe(23);
    expect(result.userMessage).toBe('商品资料已完整');
    expect(result.mayGenerateQuantityWritePlan).toBe(false);
  });

  it('FAIL when one product row is missing and declared total mismatches', () => {
    const result = evaluateQuantityIntegrity({
      productRows: rows([
        [1, 5, 86.1, 387.45],
        [2, 3, 73.5, 198.45],
        [4, 5, 54.8, 246.6],
        [5, 5, 86.1, 387.45],
      ]),
      declaredTotalQuantity: 23,
      indexesComplete: indexesAreComplete([1, 2, 4, 5]),
      rowFieldsComplete: true,
      expectedProductRowCount: 5,
    });
    expect(result.status).toBe('incomplete_product_rows');
    expect(result.userMessage).toContain('PDF有5项');
    expect(result.userMessage).toContain('当前读取4项');
    expect(result.mayGenerateQuantityWritePlan).toBe(false);
  });

  it('FAIL when declared total matches but an index gap remains', () => {
    const result = evaluateQuantityIntegrity({
      productRows: rows([
        [1, 10, 1, 10],
        [2, 10, 1, 10],
        [4, 3, 1, 3],
      ]),
      declaredTotalQuantity: 23,
      indexesComplete: indexesAreComplete([1, 2, 4]),
      rowFieldsComplete: true,
    });
    expect(indexesAreComplete([1, 2, 4])).toBe(false);
    expect(result.status).toBe('incomplete_product_rows');
    expect(result.mayGenerateQuantityWritePlan).toBe(false);
  });

  it('source_summary_warning only after strong row validation', () => {
    const result = evaluateQuantityIntegrityAfterStrongRowValidation({
      productRows: rows([
        [1, 5, 1, 5],
        [2, 5, 1, 5],
      ]),
      declaredTotalQuantity: 99,
      lineAmountSumMatchesSubtotal: true,
    });
    expect(result.status).toBe('source_summary_warning');
    expect(result.userMessage).toBe('商品资料已完整');
    expect(result.technicalDetail).toContain('汇总数量');
    expect(result.mayGenerateQuantityWritePlan).toBe(false);
    expect(warningMustNotGenerateWritePlan(result.warningCode!)).toBe(true);
  });

  it('does not demote mismatch to summary warning without strong proof', () => {
    const result = evaluateQuantityIntegrity({
      productRows: rows([
        [1, 5, 1, 5],
        [2, 5, 1, 5],
      ]),
      declaredTotalQuantity: 99,
      indexesComplete: true,
      rowFieldsComplete: true,
      lineAmountSumMatchesSubtotal: null,
    });
    expect(result.status).toBe('incomplete_product_rows');
  });

  it('UI copy distinguishes incomplete rows vs complete with technical summary warning', () => {
    expect(
      explainProductCompleteness({
        productRowComplete: false,
        parsedProductCount: 4,
        expectedProductCount: 5,
      }),
    ).toBe('商品读取不完整：PDF有5项，当前读取4项');
    expect(
      explainProductCompleteness({
        productRowComplete: true,
        parsedProductCount: 5,
        hasSourceSummaryWarning: true,
      }),
    ).toBe('商品资料已完整');
    expect(explainImportWarning('source_summary_quantity_mismatch:99:10')).toContain('技术详情');
    expect(explainImportWarning('declared_total_quantity_mismatch:23:18')).not.toContain('货品总量错误');
  });
});

describe('repair plan safety around declared totals', () => {
  function parsedWithWarnings(count: number, warnings: string[]): ParsedDocument {
    return {
      parserVersion: 'deterministic-parser-v6',
      parseStatus: 'success',
      parseError: null,
      orderCount: 1,
      totalRmb: 10 * count,
      orderDateMin: null,
      orderDateMax: null,
      shipmentDateMin: null,
      shipmentDateMax: null,
      orders: [
        {
          orderNo: '5129000000000000999',
          orderedAt: null,
          shippedAt: null,
          originalTotalRmb: 10 * count,
          domesticFreightRmb: 0,
          discountRmb: 0,
          waybillNumbers: [],
          logisticsNumbers: [],
          identifiers: [],
          warnings,
          items: Array.from({ length: count }, (_, idx) => ({
            pdfItemIndex: idx + 1,
            originalName: `测试商品${idx + 1}`,
            originalColor: `颜色${idx + 1}`,
            originalSpec: `规格${idx + 1}`,
            originalQuantity: 10,
            originalUnitPriceRmb: 1,
            originalLineTotalRmb: 10,
          })),
        },
      ],
    };
  }

  it('declared_total mismatch alone does not create writeable repair plan', () => {
    const fakeDb = {
      prepare(sql: string) {
        return {
          all() {
            if (sql.includes('FROM orders') && sql.includes('JOIN source_documents')) {
              return [
                {
                  id: 1,
                  document_id: 1,
                  order_no_original: '5129000000000000999',
                  order_no_normalized: '5129000000000000999',
                  parse_status: 'success',
                  imported_at: '2026-01-01',
                  source_subfolder: '订单 - Copy (X)',
                },
              ];
            }
            if (sql.includes('FROM orders')) {
              return [
                {
                  id: 1,
                  order_no_original: '5129000000000000999',
                  order_no_normalized: '5129000000000000999',
                  ordered_at: null,
                  shipped_at: null,
                  original_total_rmb: 10,
                  domestic_freight_rmb: 0,
                  discount_rmb: 0,
                },
              ];
            }
            if (sql.includes('FROM products')) {
              return [
                {
                  id: 1,
                  order_id: 1,
                  pdf_item_index: 1,
                  original_name: '测试商品1',
                  original_color: '颜色1',
                  original_spec: '规格1',
                  original_quantity: 10,
                  original_unit_price_rmb: 1,
                  original_line_total_rmb: 10,
                  current_quantity: 10,
                  short_name: '',
                  source_type: 'import',
                  active: 1,
                },
              ];
            }
            if (sql.includes('FROM order_identifiers')) return [];
            return [];
          },
          get() {
            if (sql.includes('COUNT(*)')) {
              return { total: 1, active_total: 1 };
            }
            return undefined;
          },
        };
      },
    };

    const plan = buildRepairPlan({
      documentId: 1,
      folderName: '订单 - Copy (X)',
      pdfFingerprint: 'hash',
      parsed: parsedWithWarnings(1, ['declared_total_quantity_mismatch:99:10']),
      db: fakeDb as never,
    });

    expect(plan.repairability).toBe('not_needed');
    expect(plan.missingProducts).toHaveLength(0);
    expect(plan.correctableProducts).toHaveLength(0);
  });

  it('DB more products than parser must not imply surplus deletion', () => {
    const fakeDb = {
      prepare(sql: string) {
        return {
          all() {
            if (sql.includes('FROM orders') && sql.includes('JOIN source_documents')) {
              return [
                {
                  id: 1,
                  document_id: 1,
                  order_no_original: '5129000000000000999',
                  order_no_normalized: '5129000000000000999',
                  parse_status: 'success',
                  imported_at: '2026-01-01',
                  source_subfolder: '订单 - Copy (27)',
                },
              ];
            }
            if (sql.includes('FROM orders')) {
              return [
                {
                  id: 1,
                  order_no_original: '5129000000000000999',
                  order_no_normalized: '5129000000000000999',
                  ordered_at: null,
                  shipped_at: null,
                  original_total_rmb: 50,
                  domestic_freight_rmb: 0,
                  discount_rmb: 0,
                },
              ];
            }
            if (sql.includes('FROM products')) {
              return [1, 2, 3, 4, 5].map((idx) => ({
                id: idx,
                order_id: 1,
                pdf_item_index: idx,
                original_name: `测试商品${idx}`,
                original_color: `颜色${idx}`,
                original_spec: `规格${idx}`,
                original_quantity: 5,
                original_unit_price_rmb: 1,
                original_line_total_rmb: 5,
                current_quantity: 5,
                short_name: '',
                source_type: 'import',
                active: 1,
              }));
            }
            if (sql.includes('FROM order_identifiers')) return [];
            return [];
          },
          get() {
            if (sql.includes('COUNT(*)')) {
              return { total: 5, active_total: 5 };
            }
            return undefined;
          },
        };
      },
    };

    const plan = buildRepairPlan({
      documentId: 1,
      folderName: '订单 - Copy (27)',
      pdfFingerprint: 'hash',
      parsed: parsedWithWarnings(4, []),
      db: fakeDb as never,
    });

    expect(plan.repairability).toBe('manual_review');
    expect(plan.conflicts.some((c) => c.includes('禁止自动删除'))).toBe(true);
    expect(plan.missingProducts).toHaveLength(0);
  });
});
