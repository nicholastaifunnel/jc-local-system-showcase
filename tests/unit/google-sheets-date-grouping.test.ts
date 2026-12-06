import { describe, expect, it } from 'vitest';
import {
  buildGoogleSheetBlankSeparatorRow,
  buildGoogleSheetAppendOrderRows,
  findLastEffectiveGoogleSheetDate,
  hasGoogleSheetBusinessRows,
  normalizeGoogleSheetDateCell,
  planGoogleSheetDateBoundary,
} from '@/lib/google-sheets/date-grouping';
import { PRODUCT_DATA_HEADERS, type ProductDataOrder } from '@/lib/product-data/canonical';

function order(input: {
  orderId: number;
  orderNo: string;
  orderDate: string;
  products?: number;
}): ProductDataOrder {
  return {
    orderId: input.orderId,
    orderNo: input.orderNo,
    orderDate: input.orderDate,
    orderedAt: `${input.orderDate} 12:00:00`,
    trackings: [],
    products: Array.from({ length: input.products ?? 1 }, (_, index) => ({
      shortName: `商品${index + 1}`,
      quantity: index + 1,
      unitCostMyr: index + 0.5,
      sellingPriceMyr: null,
    })),
  };
}

describe('Google Sheets contiguous order-date grouping', () => {
  it('shows a date only on the first product row of a new date', () => {
    const grouped = buildGoogleSheetAppendOrderRows(order({
      orderId: 1,
      orderNo: '5126397480327116003',
      orderDate: '2026-07-28',
      products: 3,
    }), null);
    expect(grouped.displayedDate).toBe('2026-07-28');
    expect(grouped.includesDateSeparator).toBe(false);
    expect(grouped.rows.map((row) => row[0])).toEqual(['2026-07-28', '', '']);
    expect(grouped.rows.map((row) => row[3])).toEqual(['商品1', '商品2', '商品3']);
  });

  it('leaves every row blank for later orders on the same date', () => {
    const second = buildGoogleSheetAppendOrderRows(order({
      orderId: 2,
      orderNo: '5126397444589006438',
      orderDate: '2026-07-28',
      products: 2,
    }), '2026-07-28');
    const third = buildGoogleSheetAppendOrderRows(order({
      orderId: 3,
      orderNo: '5125952415699006438',
      orderDate: '2026-07-28',
    }), second.nextEffectiveDate);
    expect(second.rows.map((row) => row[0])).toEqual(['', '']);
    expect(third.rows.map((row) => row[0])).toEqual(['']);
    expect(second.includesDateSeparator).toBe(false);
    expect(third.includesDateSeparator).toBe(false);
  });

  it('appends exactly one full blank row with the first order of a changed date', () => {
    const nextDate = buildGoogleSheetAppendOrderRows(order({
      orderId: 4,
      orderNo: '5126000000000000004',
      orderDate: '2026-07-29',
    }), '2026-07-28');
    expect(nextDate.displayedDate).toBe('2026-07-29');
    expect(nextDate.includesDateSeparator).toBe(true);
    expect(nextDate.rows).toHaveLength(2);
    expect(nextDate.rows[0]).toEqual(['', '', '', '', '', '', '']);
    expect(nextDate.rows[1][0]).toBe('2026-07-29');
    expect(nextDate.rows[1][1]).toBe('5126000000000000004');
    expect(nextDate.productRows).toHaveLength(1);
  });

  it('does not separate the first business order of an empty or formatted-only Sheet', () => {
    const emptyPlan = planGoogleSheetDateBoundary({
      effectiveDate: null,
      orderDate: '2026-07-28',
      hasExistingBusinessRows: false,
      context: 'fixture',
    });
    expect(emptyPlan.includesDateLabel).toBe(true);
    expect(emptyPlan.includesDateSeparator).toBe(false);
    expect(hasGoogleSheetBusinessRows([
      PRODUCT_DATA_HEADERS.slice(),
      ['', '', '', '', '', '', ''],
      [],
    ])).toBe(false);
  });

  it('uses one separator when business rows exist even without a recoverable historic date', () => {
    const grouped = buildGoogleSheetAppendOrderRows(order({
      orderId: 5,
      orderNo: '5126000000000000005',
      orderDate: '2026-07-29',
    }), null, { hasExistingBusinessRows: true });
    expect(grouped.includesDateSeparator).toBe(true);
    expect(grouped.rows[0]).toEqual(buildGoogleSheetBlankSeparatorRow());
    expect(grouped.rows[0].every((cell) => cell === '')).toBe(true);
  });

  it('finds the last effective date through 100 trailing blank date cells', () => {
    const values = [
      PRODUCT_DATA_HEADERS.slice(),
      ['2026-07-28', '5126000000000000001', '', '商品', 1, 1, ''],
      ...Array.from({ length: 100 }, (_, index) =>
        ['', `512600000000000${String(index + 2).padStart(4, '0')}`, '', '商品', 1, 1, '']),
    ];
    expect(findLastEffectiveGoogleSheetDate(values, 0)).toBe('2026-07-28');
  });

  it('returns null for a header-only Sheet and normalizes a supported slash date', () => {
    expect(findLastEffectiveGoogleSheetDate([PRODUCT_DATA_HEADERS.slice()], 0)).toBeNull();
    expect(normalizeGoogleSheetDateCell(' 2026/07/28 ', 'fixture')).toBe('2026-07-28');
  });

  it('blocks numeric, timestamp and invalid last-date cells without guessing', () => {
    expect(() => findLastEffectiveGoogleSheetDate([
      PRODUCT_DATA_HEADERS.slice(),
      [46231, '5126000000000000001', '', '', '', '', ''],
    ], 0)).toThrow(/GOOGLE_SHEET_LAST_DATE_INVALID/);
    expect(() => normalizeGoogleSheetDateCell('2026-07-28 12:15:34', 'fixture'))
      .toThrow(/GOOGLE_SHEET_LAST_DATE_INVALID/);
    expect(() => normalizeGoogleSheetDateCell('#VALUE!', 'fixture'))
      .toThrow(/GOOGLE_SHEET_LAST_DATE_INVALID/);
  });
});
