import { describe, expect, it } from 'vitest';
import {
  alignOrderProductExcelRows,
  escapeExcelText,
  isValidOrderDate,
  makeOrderProductExcelFilename,
  mergeTrackingFacts,
  sourceOrderDateToBusinessDate,
  validateSelectedOrderIds,
} from '@/lib/order-product-excel';

describe('order product Excel helpers', () => {
  it('accepts only real YYYY-MM-DD source dates without browser timezone conversion', () => {
    expect(isValidOrderDate('2026-07-10')).toBe(true);
    expect(isValidOrderDate('2026-02-29')).toBe(false);
    expect(isValidOrderDate('2026-07-10T00:00:00Z')).toBe(false);
    expect(isValidOrderDate('2026-7-10')).toBe(false);
    expect(sourceOrderDateToBusinessDate('2026-07-10')).toBe('2026-07-10');
    expect(sourceOrderDateToBusinessDate('2026-07-09T20:30:00Z')).toBe('2026-07-10');
  });

  it('requires a non-empty, unique, bounded order selection', () => {
    expect(validateSelectedOrderIds([1, 2])).toEqual([1, 2]);
    expect(() => validateSelectedOrderIds([])).toThrow('请选择至少一个订单');
    expect(() => validateSelectedOrderIds([1, 1])).toThrow('不能重复');
    expect(() => validateSelectedOrderIds([0])).toThrow('订单选择无效');
  });

  it('protects formula-like text and generates a safe deterministic filename', () => {
    for (const value of ['=SUM(A1:A2)', '+1', '-1', '@cmd']) {
      expect(escapeExcelText(value)).toBe(`'${value}`);
    }
    expect(escapeExcelText('000123')).toBe('000123');
    expect(makeOrderProductExcelFilename('2026-07-10', 5)).toBe('产品资料_2026-07-10_5个订单.xlsx');
  });

  it('merges all product and order tracking facts in stable first-seen order', () => {
    expect(mergeTrackingFacts([
      { raw: '000123', normalized: '000123' },
      { raw: 'PRODUCT-TRACK', normalized: 'product-track' },
      { raw: 'Product Track Duplicate', normalized: 'product-track' },
      { raw: 'ORDER-TRACK-2', normalized: 'order-track-2' },
      { raw: '', normalized: '' },
    ])).toEqual(['000123', 'PRODUCT-TRACK', 'ORDER-TRACK-2']);
    expect(escapeExcelText('=TRACKING')).toBe("'=TRACKING");
  });

  it('aligns each tracking to one row without duplicating product facts', () => {
    const makeOrder = (productCount: number, trackings: string, sellingPriceMyr: number | null = null) => Array.from({ length: productCount }, (_, index) => ({
      orderId: 1,
      orderDate: '2026-06-21',
      orderNo: '000001',
      tracking: trackings,
      shortName: `产品${index + 1}`,
      quantity: index + 1,
      unitCostMyr: index + 0.5,
      sellingPriceMyr,
    }));
    expect(alignOrderProductExcelRows(makeOrder(1, 'T1'))).toHaveLength(1);
    expect(alignOrderProductExcelRows(makeOrder(1, 'T1\nT2'))).toHaveLength(2);
    expect(alignOrderProductExcelRows(makeOrder(1, 'T1\nT2\nT3'))).toHaveLength(3);
    expect(alignOrderProductExcelRows(makeOrder(4, 'T1\nT2'))).toHaveLength(4);
    expect(alignOrderProductExcelRows(makeOrder(2, 'T1\nT2\nT3\nT4'))).toHaveLength(4);
    expect(alignOrderProductExcelRows(makeOrder(4, ''))).toHaveLength(4);

    const aligned = alignOrderProductExcelRows(makeOrder(1, 'T1\nT2', 12.5));
    expect(aligned.map((row) => [row.displayOrderDate, row.displayOrderNo, row.displayTracking, row.shortName, row.quantity, row.unitCostMyr, row.sellingPriceMyr])).toEqual([
      ['2026-06-21', '000001', 'T1', '产品1', 1, 0.5, 12.5],
      ['', '', 'T2', '', null, null, null],
    ]);
    expect(aligned.every((row) => !row.displayTracking.includes('\n'))).toBe(true);
    expect(aligned[1].endsOrder).toBe(true);
  });
});
