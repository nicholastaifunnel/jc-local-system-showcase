import { describe, expect, it } from 'vitest';
import {
  buildAtomicInsertRequests,
  hashVisibleSnapshot,
  parseStrictVisibleLayout,
  planChronologicalOrderInsert,
  planOneTimeHistoricalReorder,
} from '@/lib/google-sheets/chronological-layout';
import { PRODUCT_DATA_HEADERS, type ProductDataOrder } from '@/lib/product-data/canonical';
import type { SheetCellValue } from '@/lib/google-sheets/adapter';

function row(date: string, orderNo: string, name: string, quantity = 1): SheetCellValue[] {
  return [date, orderNo, `TR-${orderNo}`, name, quantity, 1.25, ''];
}

function order(input: {
  orderNo: string;
  orderDate: string;
  orderedAt?: string;
  products?: number;
}): ProductDataOrder {
  return {
    orderId: Number(input.orderNo.replace(/\D/g, '')) || 1,
    orderNo: input.orderNo,
    orderDate: input.orderDate,
    orderedAt: input.orderedAt ?? input.orderDate,
    trackings: [`TR-${input.orderNo}`],
    products: Array.from({ length: input.products ?? 1 }, (_, index) => ({
      shortName: `${input.orderNo}-P${index + 1}`,
      quantity: index + 1,
      unitCostMyr: index + 0.25,
      sellingPriceMyr: null,
    })),
  };
}

describe('one-time JC产品资料 historical reorder planner', () => {
  it('sorts dates and fully timed same-day orders while keeping multi-row blocks whole', () => {
    const values: SheetCellValue[][] = [
      PRODUCT_DATA_HEADERS.slice(),
      row('2026-09-01', 'O3', 'third'),
      ['', '', '', 'third-continued', 2, 2.25, 3.5],
      ['', '', '', '', '', '', ''],
      row('2026-08-31', 'O2', 'late'),
      row('', 'O1', 'early'),
    ];
    const plan = planOneTimeHistoricalReorder({
      values,
      chronology: [
        { orderNo: 'O1', orderedAt: '2026-08-31 08:00:00' },
        { orderNo: 'O2', orderedAt: '2026-08-31 18:00:00' },
        { orderNo: 'O3', orderedAt: '2026-09-01 09:00:00' },
      ],
    });
    expect(plan.afterOrderSequence).toEqual(['O1', 'O2', 'O3']);
    expect(plan.afterValues.slice(1).map((item) => item[1]).filter(Boolean)).toEqual(['O1', 'O2', 'O3']);
    const o3 = parseStrictVisibleLayout(plan.afterValues).blocks.find((block) => block.orderNo === 'O3');
    expect(o3?.rows).toHaveLength(2);
    expect(o3?.rows[1].slice(1)).toEqual(values[2].slice(1));
    expect(plan.dateOnlyStableDates).toEqual([]);
  });

  it('preserves the current relative order for the whole date when any order is date-only', () => {
    const plan = planOneTimeHistoricalReorder({
      values: [
        PRODUCT_DATA_HEADERS.slice(),
        row('2026-08-31', 'LATE', 'late'),
        row('', 'DATEONLY', 'unknown'),
        row('', 'EARLY', 'early'),
      ],
      chronology: [
        { orderNo: 'LATE', orderedAt: '2026-08-31 18:00:00' },
        { orderNo: 'DATEONLY', orderedAt: '2026-08-31' },
        { orderNo: 'EARLY', orderedAt: '2026-08-31 08:00:00' },
      ],
    });
    expect(plan.afterOrderSequence).toEqual(['LATE', 'DATEONLY', 'EARLY']);
    expect(plan.dateOnlyStableDates).toEqual(['2026-08-31']);
  });

  it('preserves B:G business cells exactly and emits one separator between dates', () => {
    const values: SheetCellValue[][] = [
      PRODUCT_DATA_HEADERS.slice(),
      row('2026-09-01', 'B', 'b'),
      ['', '', '', '', '', '', ''],
      ['', '', '', '', '', '', ''],
      row('2026-08-30', 'A', 'a'),
    ];
    const plan = planOneTimeHistoricalReorder({
      values,
      chronology: [
        { orderNo: 'A', orderedAt: '2026-08-30 10:00:00' },
        { orderNo: 'B', orderedAt: '2026-09-01 10:00:00' },
      ],
    });
    expect(plan.afterValues).toHaveLength(4);
    expect(plan.afterValues[2]).toEqual(['', '', '', '', '', '', '']);
    expect(plan.afterValues[1].slice(1)).toEqual(values[4].slice(1));
    expect(plan.afterValues[3].slice(1)).toEqual(values[1].slice(1));
    expect(parseStrictVisibleLayout(plan.afterValues).groups).toHaveLength(2);
  });

  it('aborts on duplicate or unmatched order blocks', () => {
    expect(() => planOneTimeHistoricalReorder({
      values: [PRODUCT_DATA_HEADERS.slice(), row('2026-08-30', 'A', 'a'), row('', 'A', 'again')],
      chronology: [{ orderNo: 'A', orderedAt: '2026-08-30 10:00:00' }],
    })).toThrow(/ONE_TIME_SHEET_REORDER_BLOCKED.*重复订单/);
    expect(() => planOneTimeHistoricalReorder({
      values: [PRODUCT_DATA_HEADERS.slice(), row('2026-08-30', 'A', 'a')],
      chronology: [],
    })).toThrow(/ONE_TIME_SHEET_REORDER_BLOCKED.*无法唯一匹配/);
  });

  it('removes whole pre-cutoff blocks while retaining 2026-08-15 itself', () => {
    const plan = planOneTimeHistoricalReorder({
      values: [
        PRODUCT_DATA_HEADERS.slice(),
        row('2026-08-15', 'KEEP', 'keep'),
        ['', '', '', 'keep-continuation', 2, 2, ''],
        row('', 'OLD', 'old'),
        ['', '', '', 'old-continuation', 3, 3, ''],
      ],
      chronology: [
        { orderNo: 'KEEP', orderedAt: '2026-08-15 08:00:00' },
        { orderNo: 'OLD', orderedAt: '2026-08-14 08:00:00' },
      ],
      cutoffDate: '2026-08-15',
    });
    expect(plan.deletedPreCutoffOrders).toBe(1);
    expect(plan.deletedPreCutoffRows).toBe(2);
    expect(plan.retainedOrders).toBe(1);
    expect(plan.afterOrderSequence).toEqual(['KEEP']);
    expect(plan.afterValues.slice(1).map((item) => item[1]).filter(Boolean)).toEqual(['KEEP']);
  });
});

describe('future chronological new-order insert planner', () => {
  const existing: SheetCellValue[][] = [
    PRODUCT_DATA_HEADERS.slice(),
    row('2026-08-30', 'A', 'a'),
    ['', '', '', '', '', '', ''],
    row('2026-08-31', 'B', 'b'),
    ['', '', '', '', '', '', ''],
    row('2026-09-01', 'C', 'c'),
  ];

  it('inserts a new 8/31 order at that date-group end without moving history', () => {
    const plan = planChronologicalOrderInsert(existing, order({
      orderNo: 'D',
      orderDate: '2026-08-31',
      orderedAt: '2026-08-31 12:00:00',
      products: 2,
    }));
    expect(plan.status).toBe('READY_TO_INSERT');
    expect(plan.startRowIndex).toBe(4);
    expect(plan.rows.map((item) => item[0])).toEqual(['', '']);
    expect(parseStrictVisibleLayout(plan.expectedValues).blocks.map((block) => block.orderNo))
      .toEqual(['A', 'B', 'D', 'C']);
  });

  it('creates a new earliest date group with exactly one trailing separator', () => {
    const plan = planChronologicalOrderInsert(existing, order({ orderNo: 'Z', orderDate: '2026-08-29' }));
    expect(plan.startRowIndex).toBe(1);
    expect(plan.rows.at(-1)).toEqual(['', '', '', '', '', '', '']);
    const layout = parseStrictVisibleLayout(plan.expectedValues);
    expect(layout.groups.map((group) => group.orderDate)).toEqual([
      '2026-08-29', '2026-08-30', '2026-08-31', '2026-09-01',
    ]);
  });

  it('keeps existing orders as an entire skip and puts date-only newcomers at the group end', () => {
    const skipped = planChronologicalOrderInsert(existing, order({ orderNo: 'B', orderDate: '2026-08-31' }));
    expect(skipped.status).toBe('SHEET_ORDER_EXISTS_SKIP_ENTIRE_ORDER');
    const dateOnly = planChronologicalOrderInsert(existing, order({
      orderNo: 'D', orderDate: '2026-08-31', orderedAt: '2026-08-31',
    }));
    expect(dateOnly.startRowIndex).toBe(4);
  });

  it('builds one atomic insertDimension + updateCells batch for an order block', () => {
    const plan = planChronologicalOrderInsert(existing, order({
      orderNo: 'D', orderDate: '2026-08-31', products: 3,
    }));
    const requests = buildAtomicInsertRequests({ sheetId: 99, plan }) as Array<Record<string, unknown>>;
    expect(requests).toHaveLength(2);
    expect(requests[0]).toHaveProperty('insertDimension');
    expect(requests[1]).toHaveProperty('updateCells');
  });

  it('fails closed on separated same-date groups, descending dates, or uncertain boundaries', () => {
    expect(() => planChronologicalOrderInsert([
      PRODUCT_DATA_HEADERS.slice(),
      row('2026-08-31', 'A', 'a'),
      ['', '', '', '', '', '', ''],
      row('2026-08-31', 'B', 'b'),
    ], order({ orderNo: 'C', orderDate: '2026-08-31' })))
      .toThrow(/GOOGLE_SHEET_CHRONOLOGICAL_INSERT_BLOCKED/);
    expect(() => planChronologicalOrderInsert([
      PRODUCT_DATA_HEADERS.slice(),
      row('2026-09-01', 'A', 'a'),
      ['', '', '', '', '', '', ''],
      row('2026-08-31', 'B', 'b'),
    ], order({ orderNo: 'C', orderDate: '2026-09-01' })))
      .toThrow(/GOOGLE_SHEET_CHRONOLOGICAL_INSERT_BLOCKED/);
    expect(() => planChronologicalOrderInsert([
      PRODUCT_DATA_HEADERS.slice(),
      ['', '', '', 'orphan', 1, 1, ''],
    ], order({ orderNo: 'C', orderDate: '2026-09-01' })))
      .toThrow(/GOOGLE_SHEET_CHRONOLOGICAL_INSERT_BLOCKED/);
  });

  it('hashes only E:G strict decimal strings with numeric business semantics', () => {
    const numeric: SheetCellValue[][] = [
      PRODUCT_DATA_HEADERS.slice(),
      ['2026-08-31', '00123', 'TR-1', '商品', 9, 12.5, 29.9],
      ['', '', '', '空值商品', null, '', ''],
    ];
    const formatted: SheetCellValue[][] = [
      PRODUCT_DATA_HEADERS.slice(),
      ['2026-08-31', '00123', 'TR-1', '商品', '9', '12.5', '29.90'],
      ['', '', '', '空值商品', '', null, ''],
    ];
    expect(hashVisibleSnapshot(formatted)).toBe(hashVisibleSnapshot(numeric));

    for (const [columnIndex, different] of [[4, '8'], [5, '12.6'], [6, '39.9']] as const) {
      const changed = formatted.map((item) => [...item]);
      changed[1][columnIndex] = different;
      expect(hashVisibleSnapshot(changed)).not.toBe(hashVisibleSnapshot(numeric));
    }

    const zeroInsteadOfBlank = formatted.map((item) => [...item]);
    zeroInsteadOfBlank[2][4] = 0;
    expect(hashVisibleSnapshot(zeroInsteadOfBlank)).not.toBe(hashVisibleSnapshot(numeric));

    const numericOrderId = formatted.map((item) => [...item]);
    numericOrderId[1][1] = 123;
    expect(hashVisibleSnapshot(numericOrderId)).not.toBe(hashVisibleSnapshot(numeric));
    expect(() => parseStrictVisibleLayout(numericOrderId)).toThrow(/数字格式/);

    const scientificOrderId = formatted.map((item) => [...item]);
    scientificOrderId[1][1] = '1.23E+2';
    expect(() => parseStrictVisibleLayout(scientificOrderId)).toThrow(/科学计数法/);

    const numericDate = formatted.map((item) => [...item]);
    numericDate[1][0] = 20260831;
    expect(() => parseStrictVisibleLayout(numericDate)).toThrow(/不是文字日期/);
  });
});
