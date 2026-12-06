import { describe, expect, it } from 'vitest';
import {
  isCourierTrackingNumber,
  isKnownLogisticsNumber,
  projectCourierTrackingNumbersForGoogleSheets,
} from '@/lib/product-data/google-sheets-tracking';
import {
  hashProductDataPayload,
  productDataOrderToHashInput,
  alignProductDataOrderRows,
  type ProductDataOrder,
} from '@/lib/product-data/canonical';
import { classifyVisibleOrder, parseVisibleOrderBlocks } from '@/lib/google-sheets/visible-reconciliation';
import { applyVisibleMutations } from '@/lib/google-sheets/visible-reconciliation';
import { PRODUCT_DATA_HEADERS } from '@/lib/product-data/canonical';

describe('google sheets courier-only tracking projection', () => {
  it('1-2. waybill kept; logistics type excluded', () => {
    expect(isCourierTrackingNumber({ raw: '79019099653741', kind: 'waybill' })).toBe(true);
    expect(isCourierTrackingNumber({ raw: 'LP00828821117808', kind: 'logistics' })).toBe(false);
  });

  it('3-5. LP safety filter without metadata / case / trim', () => {
    expect(isKnownLogisticsNumber('LP00828821117808')).toBe(true);
    expect(isKnownLogisticsNumber('lp00828821117808')).toBe(true);
    expect(isKnownLogisticsNumber(' LP00828821117808 ')).toBe(true);
    expect(projectCourierTrackingNumbersForGoogleSheets([
      '79019099653741',
      'LP00828821117808',
      'lp00828857158216',
      ' LP00831645697525 ',
    ])).toEqual(['79019099653741']);
  });

  it('6-9. common courier formats kept', () => {
    expect(projectCourierTrackingNumbersForGoogleSheets([
      '435272080276621',
      'YT7633107450883',
      'JT3161234567890',
      'DPK1234567890',
    ])).toEqual([
      '435272080276621',
      'YT7633107450883',
      'JT3161234567890',
      'DPK1234567890',
    ]);
  });

  it('10-11. dedupe and order preserved', () => {
    expect(projectCourierTrackingNumbersForGoogleSheets([
      { raw: '79019099653741', kind: 'waybill' },
      { raw: 'LP00828821117808', kind: 'logistics' },
      { raw: '79019099653741', kind: 'waybill' },
      { raw: 'YT7633107450883', kind: 'waybill' },
    ])).toEqual(['79019099653741', 'YT7633107450883']);
  });

  it('12-14. logistics-only → empty trackings; products still align', () => {
    const order: ProductDataOrder = {
      orderId: 1,
      orderDate: '2026-07-01',
      orderNo: '5124596905549042448',
      trackings: projectCourierTrackingNumbersForGoogleSheets([
        { raw: 'LP00828821117808', kind: 'logistics' },
      ]),
      products: [{ shortName: '拼豆', quantity: 1, unitCostMyr: 1, sellingPriceMyr: null }],
    };
    expect(order.trackings).toEqual([]);
    const rows = alignProductDataOrderRows(order, { showDate: true });
    expect(rows).toHaveLength(1);
    expect(rows[0].displayTracking).toBe('');
    expect(rows[0].shortName).toBe('拼豆');
  });

  it('15-17. waybill + LP → only waybill rows; multi waybill layout', () => {
    const order: ProductDataOrder = {
      orderId: 2,
      orderDate: '2026-07-01',
      orderNo: 'A',
      trackings: projectCourierTrackingNumbersForGoogleSheets([
        { raw: '435272080276621', kind: 'waybill' },
        { raw: 'LP00828857158216', kind: 'logistics' },
        { raw: 'YT7633107450883', kind: 'waybill' },
      ]),
      products: [
        { shortName: 'P1', quantity: 1, unitCostMyr: 1, sellingPriceMyr: null },
        { shortName: 'P2', quantity: 1, unitCostMyr: 1, sellingPriceMyr: null },
      ],
    };
    expect(order.trackings).toEqual(['435272080276621', 'YT7633107450883']);
    const rows = alignProductDataOrderRows(order, { showDate: true });
    expect(rows.map((row) => row.displayTracking)).toEqual(['435272080276621', 'YT7633107450883']);
    expect(rows.every((row) => !row.displayTracking.startsWith('LP'))).toBe(true);
  });

  it('18. payloadHash excludes LP', () => {
    const withLp = hashProductDataPayload(productDataOrderToHashInput({
      orderId: 1,
      orderNo: 'A',
      orderDate: '2026-07-01',
      trackings: ['79019099653741', 'LP00828821117808'],
      products: [{ shortName: 'P', quantity: 1, unitCostMyr: 1, sellingPriceMyr: null }],
    }));
    const withoutLp = hashProductDataPayload(productDataOrderToHashInput({
      orderId: 1,
      orderNo: 'A',
      orderDate: '2026-07-01',
      trackings: ['79019099653741'],
      products: [{ shortName: 'P', quantity: 1, unitCostMyr: 1, sellingPriceMyr: null }],
    }));
    expect(withLp).not.toBe(withoutLp);
    expect(withoutLp).toBe(hashProductDataPayload(productDataOrderToHashInput({
      orderId: 1,
      orderNo: 'A',
      orderDate: '2026-07-01',
      trackings: projectCourierTrackingNumbersForGoogleSheets([
        { raw: '79019099653741', kind: 'waybill' },
        { raw: 'LP00828821117808', kind: 'logistics' },
      ]),
      products: [{ shortName: 'P', quantity: 1, unitCostMyr: 1, sellingPriceMyr: null }],
    })));
  });

  it('20. visible rows with LP vs expected without LP → CHANGED', () => {
    const oldVisible = applyVisibleMutations({
      values: [PRODUCT_DATA_HEADERS.slice()],
      writes: [{
        order: {
          orderId: 1,
          orderDate: '2026-07-01',
          orderNo: '5124596905549042448',
          trackings: ['79019099653741', 'LP00828821117808'],
          products: [{ shortName: '拼豆', quantity: 1, unitCostMyr: 1, sellingPriceMyr: null }],
        },
        mode: 'insert',
      }],
    });
    const expected: ProductDataOrder = {
      orderId: 1,
      orderDate: '2026-07-01',
      orderNo: '5124596905549042448',
      trackings: ['79019099653741'],
      products: [{ shortName: '拼豆', quantity: 1, unitCostMyr: 1, sellingPriceMyr: null }],
    };
    const classified = classifyVisibleOrder({
      order: expected,
      blocks: parseVisibleOrderBlocks(oldVisible),
      logPresent: true,
      logHash: 'old',
    });
    expect(classified.status).toBe('VISIBLE_ORDER_CHANGED');
    expect(classified.changedFields).toContain('Tracking');
  });

  it('24-25. NULL vs 0 selling price unchanged by tracking projection', () => {
    const nullPrice = alignProductDataOrderRows({
      orderId: 1,
      orderDate: '2026-07-01',
      orderNo: 'A',
      trackings: projectCourierTrackingNumbersForGoogleSheets(['7901']),
      products: [{ shortName: 'P', quantity: 1, unitCostMyr: 1, sellingPriceMyr: null }],
    }, { showDate: true });
    const zeroPrice = alignProductDataOrderRows({
      orderId: 1,
      orderDate: '2026-07-01',
      orderNo: 'A',
      trackings: projectCourierTrackingNumbersForGoogleSheets(['7901']),
      products: [{ shortName: 'P', quantity: 1, unitCostMyr: 1, sellingPriceMyr: 0 }],
    }, { showDate: true });
    expect(nullPrice[0].sellingPriceMyr).toBeNull();
    expect(zeroPrice[0].sellingPriceMyr).toBe(0);
  });
});
