import { describe, expect, it } from 'vitest';
import type { ProductDataOrder } from '@/lib/product-data/canonical';
import { PRODUCT_DATA_HEADERS } from '@/lib/product-data/canonical';
import {
  applyVisibleMutations,
  classifyVisibleOrder,
  parseVisibleOrderBlocks,
} from '@/lib/google-sheets/visible-reconciliation';
import { isForbiddenFullVisibleClearRange } from '@/lib/google-sheets/sync-engine';
import type { SheetCellValue } from '@/lib/google-sheets/adapter';

function order(partial: Partial<ProductDataOrder> & Pick<ProductDataOrder, 'orderId' | 'orderNo' | 'orderDate'>): ProductDataOrder {
  return {
    trackings: partial.trackings ?? [`TR-${partial.orderNo}`],
    products: partial.products ?? [{ shortName: '商品A', quantity: 1, unitCostMyr: 1, sellingPriceMyr: null }],
    ...partial,
  };
}

function sheetFromOrders(orders: ProductDataOrder[]): SheetCellValue[][] {
  return applyVisibleMutations({
    values: [PRODUCT_DATA_HEADERS.slice()],
    writes: orders.map((item) => ({ order: item, mode: 'insert' as const })),
  });
}

describe('visible reconciliation', () => {
  it('1. log present + visible exact → EXACT_VISIBLE_MATCH', () => {
    const o = order({ orderId: 1, orderNo: 'A1', orderDate: '2026-06-25' });
    const values = sheetFromOrders([o]);
    const blocks = parseVisibleOrderBlocks(values);
    const result = classifyVisibleOrder({ order: o, blocks, logPresent: true, logHash: 'same' });
    // hash from local — force by classifying then checking status with matching hash
    const exact = classifyVisibleOrder({
      order: o,
      blocks,
      logPresent: true,
      logHash: result.payloadHash,
    });
    expect(exact.status).toBe('EXACT_VISIBLE_MATCH');
  });

  it('2. log present + visible missing + selected concept → MISSING_VISIBLE_ORDER', () => {
    const o = order({ orderId: 1, orderNo: 'A1', orderDate: '2026-06-25' });
    const blocks = parseVisibleOrderBlocks([PRODUCT_DATA_HEADERS.slice()]);
    const result = classifyVisibleOrder({ order: o, blocks, logPresent: true, logHash: 'x' });
    expect(result.status).toBe('MISSING_VISIBLE_ORDER');
  });

  it('3. unselected missing orders are simply absent from write plan (selected-only)', () => {
    const a = order({ orderId: 1, orderNo: 'A1', orderDate: '2026-06-25' });
    const b = order({ orderId: 2, orderNo: 'B1', orderDate: '2026-06-25' });
    let values = sheetFromOrders([a, b]);
    // Delete B from visible
    const blocks = parseVisibleOrderBlocks(values);
    const bBlock = blocks.find((block) => block.orderNo === 'B1')!;
    values = [...values.slice(0, bBlock.startRow), ...values.slice(bBlock.endRow)];
    const next = applyVisibleMutations({
      values,
      writes: [{ order: a, mode: 'replace' }],
    });
    const nos = parseVisibleOrderBlocks(next).map((block) => block.orderNo);
    expect(nos).toContain('A1');
    expect(nos).not.toContain('B1');
  });

  it('4. log missing + visible exact → LOG_MISSING_BUT_VISIBLE', () => {
    const o = order({ orderId: 1, orderNo: 'A1', orderDate: '2026-06-25' });
    const values = sheetFromOrders([o]);
    const result = classifyVisibleOrder({
      order: o,
      blocks: parseVisibleOrderBlocks(values),
      logPresent: false,
    });
    expect(result.status).toBe('LOG_MISSING_BUT_VISIBLE');
  });

  it('5. log missing + visible missing → NEW_ORDER', () => {
    const o = order({ orderId: 1, orderNo: 'A1', orderDate: '2026-06-25' });
    const result = classifyVisibleOrder({
      order: o,
      blocks: parseVisibleOrderBlocks([PRODUCT_DATA_HEADERS.slice()]),
      logPresent: false,
    });
    expect(result.status).toBe('NEW_ORDER');
  });

  it('6. visible partial product rows → VISIBLE_ORDER_PARTIAL', () => {
    const full = order({
      orderId: 1,
      orderNo: 'A1',
      orderDate: '2026-06-25',
      products: [
        { shortName: 'P1', quantity: 1, unitCostMyr: 1, sellingPriceMyr: null },
        { shortName: 'P2', quantity: 2, unitCostMyr: 2, sellingPriceMyr: null },
        { shortName: 'P3', quantity: 3, unitCostMyr: 3, sellingPriceMyr: null },
      ],
    });
    let values = sheetFromOrders([full]);
    // Drop last product continuation row
    values = values.slice(0, -1);
    const partialLocal = full;
    const result = classifyVisibleOrder({
      order: partialLocal,
      blocks: parseVisibleOrderBlocks(values),
      logPresent: true,
      logHash: 'x',
    });
    expect(result.status).toBe('VISIBLE_ORDER_PARTIAL');
  });

  it('7. duplicate visible blocks → AMBIGUOUS', () => {
    const o = order({ orderId: 1, orderNo: 'A1', orderDate: '2026-06-25' });
    const values = [
      PRODUCT_DATA_HEADERS.slice(),
      ['2026-06-25', 'A1', 'T1', 'P1', 1, 1, ''],
      ['', '', '', '', '', '', ''],
      ['2026-06-25', 'A1', 'T2', 'P2', 1, 1, ''],
    ];
    const result = classifyVisibleOrder({
      order: o,
      blocks: parseVisibleOrderBlocks(values),
      logPresent: true,
      logHash: 'x',
    });
    expect(result.status).toBe('VISIBLE_DUPLICATE_AMBIGUOUS');
  });

  it('8-11. content / qty / cost / selling changes → CHANGED', () => {
    const base = order({
      orderId: 1,
      orderNo: 'A1',
      orderDate: '2026-06-25',
      products: [{ shortName: 'P1', quantity: 1, unitCostMyr: 1, sellingPriceMyr: 2 }],
    });
    const values = sheetFromOrders([base]);
    const blocks = parseVisibleOrderBlocks(values);
    expect(classifyVisibleOrder({
      order: order({
        orderId: 1,
        orderNo: 'A1',
        orderDate: '2026-06-25',
        products: [{ shortName: 'P9', quantity: 1, unitCostMyr: 1, sellingPriceMyr: 2 }],
      }),
      blocks,
      logPresent: true,
      logHash: 'x',
    }).status).toBe('VISIBLE_ORDER_CHANGED');
    expect(classifyVisibleOrder({
      order: order({
        orderId: 1,
        orderNo: 'A1',
        orderDate: '2026-06-25',
        products: [{ shortName: 'P1', quantity: 9, unitCostMyr: 1, sellingPriceMyr: 2 }],
      }),
      blocks,
      logPresent: true,
      logHash: 'x',
    }).changedFields).toContain('数量');
    expect(classifyVisibleOrder({
      order: order({
        orderId: 1,
        orderNo: 'A1',
        orderDate: '2026-06-25',
        products: [{ shortName: 'P1', quantity: 1, unitCostMyr: 9, sellingPriceMyr: 2 }],
      }),
      blocks,
      logPresent: true,
      logHash: 'x',
    }).changedFields).toContain('本钱');
    expect(classifyVisibleOrder({
      order: order({
        orderId: 1,
        orderNo: 'A1',
        orderDate: '2026-06-25',
        products: [{ shortName: 'P1', quantity: 1, unitCostMyr: 1, sellingPriceMyr: 9 }],
      }),
      blocks,
      logPresent: true,
      logHash: 'x',
    }).changedFields).toContain('卖价');
  });

  it('12. NULL selling price matches blank cell', () => {
    const o = order({
      orderId: 1,
      orderNo: 'A1',
      orderDate: '2026-06-25',
      products: [{ shortName: 'P1', quantity: 1, unitCostMyr: 1, sellingPriceMyr: null }],
    });
    const values = sheetFromOrders([o]);
    expect(values[1][6]).toBe('');
    const result = classifyVisibleOrder({
      order: o,
      blocks: parseVisibleOrderBlocks(values),
      logPresent: true,
      logHash: classifyVisibleOrder({ order: o, blocks: parseVisibleOrderBlocks(values), logPresent: true }).payloadHash,
    });
    expect(result.status).toBe('EXACT_VISIBLE_MATCH');
  });

  it('13. selling price 0 is not blank', () => {
    const o = order({
      orderId: 1,
      orderNo: 'A1',
      orderDate: '2026-06-25',
      products: [{ shortName: 'P1', quantity: 1, unitCostMyr: 1, sellingPriceMyr: 0 }],
    });
    const values = sheetFromOrders([o]);
    expect(values[1][6]).toBe(0);
    const asNull = order({
      orderId: 1,
      orderNo: 'A1',
      orderDate: '2026-06-25',
      products: [{ shortName: 'P1', quantity: 1, unitCostMyr: 1, sellingPriceMyr: null }],
    });
    const result = classifyVisibleOrder({
      order: asNull,
      blocks: parseVisibleOrderBlocks(values),
      logPresent: true,
      logHash: 'x',
    });
    expect(result.status).toBe('VISIBLE_ORDER_CHANGED');
  });

  it('14-16. multi-line block, next order boundary, blank separator', () => {
    const a = order({
      orderId: 1,
      orderNo: 'A1',
      orderDate: '2026-06-25',
      products: [
        { shortName: 'P1', quantity: 1, unitCostMyr: 1, sellingPriceMyr: null },
        { shortName: 'P2', quantity: 2, unitCostMyr: 2, sellingPriceMyr: null },
      ],
    });
    const b = order({
      orderId: 2,
      orderNo: 'B1',
      orderDate: '2026-06-26',
      products: [{ shortName: 'P3', quantity: 1, unitCostMyr: 1, sellingPriceMyr: null }],
    });
    const values = sheetFromOrders([a, b]);
    const blocks = parseVisibleOrderBlocks(values);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].productRowCount).toBe(2);
    expect(blocks[0].orderNo).toBe('A1');
    expect(blocks[1].orderNo).toBe('B1');
    expect(values.some((row, index) => index > 0 && row.every((cell) => cell === '' || cell == null))).toBe(true);
  });

  it('17-18. selected-only write plan via applyVisibleMutations', () => {
    const a = order({ orderId: 1, orderNo: 'A1', orderDate: '2026-06-25' });
    const b = order({ orderId: 2, orderNo: 'B1', orderDate: '2026-06-25' });
    const c = order({ orderId: 3, orderNo: 'C1', orderDate: '2026-06-26' });
    let values = sheetFromOrders([a, b, c]);
    const bBlock = parseVisibleOrderBlocks(values).find((block) => block.orderNo === 'B1')!;
    values = [...values.slice(0, bBlock.startRow), ...values.slice(bBlock.endRow)];
    const d = order({ orderId: 4, orderNo: 'D1', orderDate: '2026-06-26' });
    const next = applyVisibleMutations({ values, writes: [{ order: d, mode: 'insert' }] });
    const nos = parseVisibleOrderBlocks(next).map((block) => block.orderNo);
    expect(nos).toEqual(['A1', 'C1', 'D1']);
  });

  it('26-27. forbidden full visible clear range helper', () => {
    expect(isForbiddenFullVisibleClearRange("'JC产品资料'!A:G")).toBe(true);
    expect(isForbiddenFullVisibleClearRange("'JC产品资料'!A10:G12")).toBe(false);
  });
});
