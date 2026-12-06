import { describe, expect, it } from 'vitest';
import type { ProductDataOrder } from '@/lib/product-data/canonical';
import { PRODUCT_DATA_HEADERS, hashProductDataPayload, productDataOrderToHashInput } from '@/lib/product-data/canonical';
import {
  applyVisibleMutations,
  classifyVisibleOrder,
  findDateGroupBounds,
  parseVisibleOrderBlocks,
  shouldShowDateAt,
  validateVisibleDateGrouping,
} from '@/lib/google-sheets/visible-reconciliation';
import type { SheetCellValue } from '@/lib/google-sheets/adapter';

function order(partial: Partial<ProductDataOrder> & Pick<ProductDataOrder, 'orderId' | 'orderNo' | 'orderDate'>): ProductDataOrder {
  return {
    trackings: partial.trackings ?? [`TR-${partial.orderNo}`],
    products: partial.products ?? [{ shortName: `商品-${partial.orderNo}`, quantity: 1, unitCostMyr: 1, sellingPriceMyr: null }],
    ...partial,
  };
}

function sheetFromOrders(orders: ProductDataOrder[]): SheetCellValue[][] {
  return applyVisibleMutations({
    values: [PRODUCT_DATA_HEADERS.slice()],
    writes: orders.map((item) => ({ order: item, mode: 'insert' as const })),
  });
}

describe('visible date inheritance and order-block mutations', () => {
  it('1-3. date shown once per group; blank A inherits; blank A is not null date', () => {
    const a = order({ orderId: 1, orderNo: 'A', orderDate: '2026-07-16' });
    const b = order({ orderId: 2, orderNo: 'B', orderDate: '2026-07-16' });
    const values = sheetFromOrders([a, b]);
    expect(String(values[1][0])).toBe('2026-07-16');
    expect(String(values[2][0] ?? '')).toBe('');
    const blocks = parseVisibleOrderBlocks(values);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].orderDate).toBe('2026-07-16');
    expect(blocks[1].orderDate).toBe('2026-07-16');
  });

  it('4. different-date orders do not inherit across blank separators', () => {
    const a = order({ orderId: 1, orderNo: 'A', orderDate: '2026-07-16' });
    const c = order({ orderId: 3, orderNo: 'C', orderDate: '2026-07-17' });
    const values = sheetFromOrders([a, c]);
    const blocks = parseVisibleOrderBlocks(values);
    expect(blocks[0].orderDate).toBe('2026-07-16');
    expect(blocks[1].orderDate).toBe('2026-07-17');
  });

  it('5-6. selected plans keep independent orderDate metadata', () => {
    const a = order({ orderId: 1, orderNo: 'A', orderDate: '2026-07-16' });
    const c = order({ orderId: 3, orderNo: 'C', orderDate: '2026-07-17' });
    expect(a.orderDate).toBe('2026-07-16');
    expect(c.orderDate).toBe('2026-07-17');
    const values = sheetFromOrders([a, c]);
    const next = applyVisibleMutations({
      values,
      writes: [
        { order: { ...a, trackings: ['79019099653741'] }, mode: 'replace' },
        { order: { ...c, trackings: ['435272080276621'] }, mode: 'replace' },
      ],
    });
    const blocks = parseVisibleOrderBlocks(next);
    expect(blocks.find((block) => block.orderNo === 'A')!.orderDate).toBe('2026-07-16');
    expect(blocks.find((block) => block.orderNo === 'C')!.orderDate).toBe('2026-07-17');
  });

  it('7-9. updates stay in own date groups; multi-date batch does not dump into last date', () => {
    const a = order({ orderId: 1, orderNo: 'A', orderDate: '2026-07-16', trackings: ['T-A', 'LP00828821117808'] });
    const c = order({ orderId: 3, orderNo: 'C', orderDate: '2026-07-17', trackings: ['T-C', 'LP00828857158216'] });
    const e = order({ orderId: 5, orderNo: 'E', orderDate: '2026-07-18' });
    let values = sheetFromOrders([a, c, e]);
    values = applyVisibleMutations({
      values,
      writes: [
        { order: { ...a, trackings: ['T-A'] }, mode: 'replace' },
        { order: { ...c, trackings: ['T-C'] }, mode: 'replace' },
      ],
    });
    const blocks = parseVisibleOrderBlocks(values);
    expect(blocks.find((block) => block.orderNo === 'A')!.orderDate).toBe('2026-07-16');
    expect(blocks.find((block) => block.orderNo === 'C')!.orderDate).toBe('2026-07-17');
    expect(blocks.find((block) => block.orderNo === 'E')!.orderDate).toBe('2026-07-18');
    expect(blocks.filter((block) => block.orderNo === 'A')).toHaveLength(1);
    expect(blocks.filter((block) => block.orderNo === 'C')).toHaveLength(1);
    const text = values.map((row) => row.map((cell) => String(cell ?? '')).join('|')).join('\n');
    expect(text).not.toContain('LP00828821117808');
    expect(text).not.toContain('LP00828857158216');
  });

  it('10-11. replacement deletes old block; order appears once', () => {
    const a = order({
      orderId: 1,
      orderNo: 'A',
      orderDate: '2026-07-16',
      trackings: ['79019099653741', 'LP00828821117808'],
      products: [
        { shortName: 'P1', quantity: 1, unitCostMyr: 1, sellingPriceMyr: null },
        { shortName: 'P2', quantity: 1, unitCostMyr: 1, sellingPriceMyr: null },
      ],
    });
    const b = order({ orderId: 2, orderNo: 'B', orderDate: '2026-07-16' });
    let values = sheetFromOrders([a, b]);
    expect(parseVisibleOrderBlocks(values).find((block) => block.orderNo === 'A')!.rows.length).toBe(2);
    values = applyVisibleMutations({
      values,
      writes: [{
        order: {
          ...a,
          trackings: ['79019099653741'],
        },
        mode: 'replace',
      }],
    });
    const blocks = parseVisibleOrderBlocks(values);
    expect(blocks.filter((block) => block.orderNo === 'A')).toHaveLength(1);
    expect(blocks.find((block) => block.orderNo === 'A')!.rows.length).toBe(2);
    expect(blocks.map((block) => block.orderNo)).toEqual(['A', 'B']);
  });

  it('12. LP row shrink still keeps next order intact', () => {
    const a = order({
      orderId: 1,
      orderNo: 'A',
      orderDate: '2026-07-16',
      trackings: ['WAYBILL1', 'LP00828821117808'],
      products: [{ shortName: 'OnlyOne', quantity: 1, unitCostMyr: 1, sellingPriceMyr: null }],
    });
    const b = order({ orderId: 2, orderNo: 'B', orderDate: '2026-07-16', products: [{ shortName: 'Next', quantity: 2, unitCostMyr: 2, sellingPriceMyr: null }] });
    let values = sheetFromOrders([a, b]);
    const beforeB = parseVisibleOrderBlocks(values).find((block) => block.orderNo === 'B')!;
    values = applyVisibleMutations({
      values,
      writes: [{ order: { ...a, trackings: ['WAYBILL1'] }, mode: 'replace' }],
    });
    const afterB = parseVisibleOrderBlocks(values).find((block) => block.orderNo === 'B')!;
    expect(afterB.rows[0][3]).toBe('Next');
    expect(afterB.productRowCount).toBe(beforeB.productRowCount);
  });

  it('13-14. multiple replacements use descending start rows and do not shift wrongly', () => {
    const orders = [1, 2, 3, 4, 5].map((n) => order({
      orderId: n,
      orderNo: `O${n}`,
      orderDate: '2026-07-16',
      trackings: [`T${n}`, `LP0082882111780${n}`],
    }));
    let values = sheetFromOrders(orders);
    const mid = orders[2];
    values = applyVisibleMutations({
      values,
      writes: [
        { order: { ...orders[0], trackings: ['T1'] }, mode: 'replace' },
        { order: { ...orders[4], trackings: ['T5'] }, mode: 'replace' },
        { order: { ...mid, trackings: ['T3'] }, mode: 'replace' },
      ],
    });
    expect(parseVisibleOrderBlocks(values).map((block) => block.orderNo)).toEqual(['O1', 'O2', 'O3', 'O4', 'O5']);
  });

  it('15-16. duplicate visible blocks → ambiguous; replace refuses third copy', () => {
    const o = order({ orderId: 1, orderNo: 'DUP', orderDate: '2026-07-16' });
    const values: SheetCellValue[][] = [
      PRODUCT_DATA_HEADERS.slice(),
      ['2026-07-16', 'DUP', 'T1', 'P1', 1, 1, ''],
      ['', '', '', '', '', '', ''],
      ['2026-07-16', 'DUP', 'T2', 'P2', 1, 1, ''],
    ];
    const classified = classifyVisibleOrder({
      order: o,
      blocks: parseVisibleOrderBlocks(values),
      logPresent: true,
      logHash: 'x',
    });
    expect(classified.status).toBe('VISIBLE_DUPLICATE_AMBIGUOUS');
    expect(() => applyVisibleMutations({
      values,
      writes: [{ order: o, mode: 'replace' }],
    })).toThrow(/无法安全替换/);
  });

  it('17-19. blank between dates; none within same date or order interior', () => {
    const a = order({
      orderId: 1,
      orderNo: 'A',
      orderDate: '2026-07-16',
      products: [
        { shortName: 'P1', quantity: 1, unitCostMyr: 1, sellingPriceMyr: null },
        { shortName: 'P2', quantity: 1, unitCostMyr: 1, sellingPriceMyr: null },
      ],
    });
    const b = order({ orderId: 2, orderNo: 'B', orderDate: '2026-07-16' });
    const c = order({ orderId: 3, orderNo: 'C', orderDate: '2026-07-17' });
    const values = sheetFromOrders([a, b, c]);
    expect(validateVisibleDateGrouping(values).ok).toBe(true);
    const blocks = parseVisibleOrderBlocks(values);
    expect(blocks[1].startRow - blocks[0].endRow).toBe(0);
    expect(blocks[2].startRow - blocks[1].endRow).toBe(1);
    const separator = values[blocks[1].endRow];
    expect(separator).toEqual(['', '', '', '', '', '', '']);
    expect(separator.every((cell) => cell === '')).toBe(true);
  });

  it('20. unselected orders unchanged by selected replace', () => {
    const a = order({ orderId: 1, orderNo: 'A', orderDate: '2026-07-16', trackings: ['OLD-A', 'LP00828821117808'] });
    const b = order({ orderId: 2, orderNo: 'B', orderDate: '2026-07-16', trackings: ['KEEP-B'] });
    const c = order({ orderId: 3, orderNo: 'C', orderDate: '2026-07-17', trackings: ['KEEP-C'] });
    let values = sheetFromOrders([a, b, c]);
    const beforeB = JSON.stringify(parseVisibleOrderBlocks(values).find((block) => block.orderNo === 'B')!.rows);
    const beforeC = JSON.stringify(parseVisibleOrderBlocks(values).find((block) => block.orderNo === 'C')!.rows);
    values = applyVisibleMutations({
      values,
      writes: [{ order: { ...a, trackings: ['OLD-A'] }, mode: 'replace' }],
    });
    expect(JSON.stringify(parseVisibleOrderBlocks(values).find((block) => block.orderNo === 'B')!.rows)).toBe(beforeB);
    expect(JSON.stringify(parseVisibleOrderBlocks(values).find((block) => block.orderNo === 'C')!.rows)).toBe(beforeC);
  });

  it('21-23. courier-only layout: LP excluded; waybill kept; multi waybill rows kept', () => {
    const a = order({
      orderId: 1,
      orderNo: 'A',
      orderDate: '2026-07-16',
      trackings: ['79019099653741', 'YT7633107450883'],
      products: [{ shortName: 'P1', quantity: 1, unitCostMyr: 1, sellingPriceMyr: null }],
    });
    const values = sheetFromOrders([a]);
    const text = values.map((row) => row.map((cell) => String(cell ?? '')).join('|')).join('\n');
    expect(text).toContain('79019099653741');
    expect(text).toContain('YT7633107450883');
    expect(text).not.toMatch(/\bLP/i);
    expect(parseVisibleOrderBlocks(values)[0].rows).toHaveLength(2);
  });

  it('relocates orphan under wrong date group back to canonical date', () => {
    // Corrupted layout: 7/16 order physically under 7/18 header with blank A.
    const values: SheetCellValue[][] = [
      PRODUCT_DATA_HEADERS.slice(),
      ['2026-07-18', 'E', 'T-E', 'E商品', 1, 1, ''],
      ['', 'A', 'T-A', 'A商品', 1, 1, ''],
    ];
    const before = parseVisibleOrderBlocks(values);
    expect(before.find((block) => block.orderNo === 'A')!.orderDate).toBe('2026-07-18');
    const next = applyVisibleMutations({
      values,
      writes: [{
        order: order({ orderId: 1, orderNo: 'A', orderDate: '2026-07-16', trackings: ['T-A'], products: [{ shortName: 'A商品', quantity: 1, unitCostMyr: 1, sellingPriceMyr: null }] }),
        mode: 'replace',
      }],
    });
    const blocks = parseVisibleOrderBlocks(next);
    expect(blocks.find((block) => block.orderNo === 'A')!.orderDate).toBe('2026-07-16');
    expect(blocks.find((block) => block.orderNo === 'E')!.orderDate).toBe('2026-07-18');
    expect(blocks.filter((block) => block.orderNo === 'A')).toHaveLength(1);
    expect(validateVisibleDateGrouping(next).ok).toBe(true);
  });

  it('wrong inherited date vs local → CHANGED includes 下单日期', () => {
    const values: SheetCellValue[][] = [
      PRODUCT_DATA_HEADERS.slice(),
      ['2026-07-18', 'A', 'T-A', 'A商品', 1, 1, ''],
    ];
    const local = order({
      orderId: 1,
      orderNo: 'A',
      orderDate: '2026-07-16',
      trackings: ['T-A'],
      products: [{ shortName: 'A商品', quantity: 1, unitCostMyr: 1, sellingPriceMyr: null }],
    });
    const result = classifyVisibleOrder({
      order: local,
      blocks: parseVisibleOrderBlocks(values),
      logPresent: true,
      logHash: 'x',
    });
    expect(result.status).toBe('VISIBLE_ORDER_CHANGED');
    expect(result.changedFields).toContain('下单日期');
  });

  it('findDateGroupBounds uses inherited blank-A siblings', () => {
    const a = order({ orderId: 1, orderNo: 'A', orderDate: '2026-07-16' });
    const b = order({ orderId: 2, orderNo: 'B', orderDate: '2026-07-16' });
    const values = sheetFromOrders([a, b]);
    const bounds = findDateGroupBounds(values, '2026-07-16');
    expect(bounds.found).toBe(true);
    expect(bounds.endRow).toBe(parseVisibleOrderBlocks(values).find((block) => block.orderNo === 'B')!.endRow);
    expect(shouldShowDateAt(values, bounds.endRow, '2026-07-16')).toBe(false);
  });

  it('payload hash still distinguishes courier-only changes', () => {
    const withLp = order({
      orderId: 1,
      orderNo: 'A',
      orderDate: '2026-07-16',
      trackings: ['79019099653741', 'LP00828821117808'],
    });
    const courierOnly = { ...withLp, trackings: ['79019099653741'] };
    expect(hashProductDataPayload(productDataOrderToHashInput(withLp)))
      .not.toBe(hashProductDataPayload(productDataOrderToHashInput(courierOnly)));
  });
});
