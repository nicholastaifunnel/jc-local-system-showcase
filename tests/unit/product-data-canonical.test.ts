import { describe, expect, it } from 'vitest';
import {
  PRODUCT_DATA_HEADERS,
  buildGoogleSheetVisibleRows,
  buildProductDataExcelRows,
  hashProductDataPayload,
  headersMatchProductData,
  type ProductDataOrder,
} from '@/lib/product-data/canonical';
import { parseGoogleSpreadsheetUrl } from '@/lib/google-sheets/spreadsheet-url';

function order(partial: Partial<ProductDataOrder> & Pick<ProductDataOrder, 'orderId' | 'orderDate' | 'orderNo'>): ProductDataOrder {
  return {
    trackings: partial.trackings ?? ['T1'],
    products: partial.products ?? [{ shortName: '短名', quantity: 1, unitCostMyr: 1.5, sellingPriceMyr: null }],
    ...partial,
  };
}

describe('product data canonical builders', () => {
  it('exposes A:G headers including selling price', () => {
    expect(PRODUCT_DATA_HEADERS).toEqual([
      '下单日期', '订单单号', '包裹 Tracking', '直播短名', '数量', '本钱/件（RM）', '卖价/件（RM）',
    ]);
    expect(headersMatchProductData(PRODUCT_DATA_HEADERS.slice())).toBe(true);
    expect(headersMatchProductData(['下单日期', '订单单号'])).toBe(false);
  });

  it('keeps payload hash stable and distinguishes NULL vs 0 selling price', () => {
    const base = {
      orderId: 9,
      orderNo: '000123',
      orderDate: '2026-06-25',
      trackings: ['0001', 'T2'],
      products: [{ shortName: 'A', quantity: 2, unitCostMyr: 1.2, sellingPriceMyr: null as number | null }],
    };
    const a = hashProductDataPayload(base);
    const b = hashProductDataPayload({ ...base, products: [{ ...base.products[0] }] });
    expect(a).toBe(b);
    const zero = hashProductDataPayload({
      ...base,
      products: [{ ...base.products[0], sellingPriceMyr: 0 }],
    });
    expect(zero).not.toBe(a);
  });

  it('builds excel rows with workbook-once date and tracking-only empty DG', () => {
    const rows = buildProductDataExcelRows([
      order({
        orderId: 1,
        orderDate: '2026-06-25',
        orderNo: '111',
        trackings: ['T1', 'T2'],
        products: [{ shortName: 'P1', quantity: 3, unitCostMyr: 1, sellingPriceMyr: 8 }],
      }),
      order({
        orderId: 2,
        orderDate: '2026-06-25',
        orderNo: '222',
        trackings: ['T3'],
        products: [{ shortName: 'P2', quantity: 1, unitCostMyr: 2, sellingPriceMyr: null }],
      }),
    ]);
    expect(rows).toHaveLength(3);
    expect(rows[0].displayOrderDate).toBe('2026-06-25');
    expect(rows[1].displayOrderDate).toBe('');
    expect(rows[2].displayOrderDate).toBe('');
    expect(rows[1].shortName).toBe('');
    expect(rows[1].sellingPriceMyr).toBeNull();
    expect(rows[0].sellingPriceMyr).toBe(8);
  });

  it('orders google sheet dates ascending with one blank separator and same-day sequences', () => {
    const rows = buildGoogleSheetVisibleRows([
      { order: order({ orderId: 2, orderDate: '2026-06-26', orderNo: 'B' }), dateSequence: 1, payloadHash: 'h2' },
      { order: order({ orderId: 1, orderDate: '2026-06-25', orderNo: 'A' }), dateSequence: 1, payloadHash: 'h1' },
      { order: order({ orderId: 3, orderDate: '2026-06-25', orderNo: 'C' }), dateSequence: 2, payloadHash: 'h3' },
      { order: order({ orderId: 4, orderDate: '2026-06-24', orderNo: 'D' }), dateSequence: 1, payloadHash: 'h4' },
    ]);
    const markers = rows.map((row) => (row.isDateSeparator ? 'BLANK' : `${row.orderDate}:${row.displayOrderNo || '-'}`));
    expect(markers).toEqual([
      '2026-06-24:D',
      'BLANK',
      '2026-06-25:A',
      '2026-06-25:C',
      'BLANK',
      '2026-06-26:B',
    ]);
    expect(rows[3].displayOrderDate).toBe('');
    expect(rows.filter((row) => row.isDateSeparator)).toHaveLength(2);
    expect(rows.filter((row) => row.isDateSeparator).every((row) => !row.displayTracking && row.quantity == null)).toBe(true);
  });

  it('parses google spreadsheet urls safely and rejects others', () => {
    expect(parseGoogleSpreadsheetUrl('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz1234567890/edit#gid=0')).toEqual({
      spreadsheetId: '1AbCdEfGhIjKlMnOpQrStUvWxYz1234567890',
      canonicalUrl: 'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz1234567890/edit',
    });
    expect(() => parseGoogleSpreadsheetUrl('https://example.com/spreadsheets/d/abc')).toThrow('只接受 Google Sheets');
    expect(() => parseGoogleSpreadsheetUrl('http://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz1234567890')).toThrow('https');
    expect(() => parseGoogleSpreadsheetUrl('/etc/passwd')).toThrow();
  });
});
