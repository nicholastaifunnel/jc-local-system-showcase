import { describe, expect, it } from 'vitest';
import {
  assertAllowedClick,
  cutoffForLastDays,
  ELIGIBLE_STATUSES,
  findOrderSortConflict,
  highestSrcsetUrl,
  isSensitiveManifestKey,
  malaysiaTimestamp,
  normalizeStatus,
  numericImageFilename,
  orderFingerprint,
  orderTimesDescending,
  parseOrderTime,
  shouldReadBufferPage,
  TRACKED_STATUSES,
  validatePrintUrl
} from '../../src/core.js';
import type { OrderDetail, OrderSummary } from '../../src/types.js';

function summary(time: string): OrderSummary {
  return { orderNumber: Math.random().toString().slice(2, 20), orderTime: time, rawStatus: '待收货', normalizedStatus: 'READY_TO_COLLECT', detailUrl: 'https://example.test/detail' };
}

function detail(): OrderDetail {
  return {
    orderNumber: '50000000000000000001',
    orderTime: '2026-07-23 10:00:00',
    rawStatus: '待收货',
    normalizedStatus: 'READY_TO_COLLECT',
    detailUrl: 'https://example.test/detail',
    sellerName: 'seller',
    freight: '5',
    amountPayable: '20',
    printUrl: 'https://air.1688.com/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id=50000000000000000001',
    productLines: [{
      lineIndex: 1,
      productTitle: '商品A',
      specification: '红色',
      quantity: '2',
      unitPrice: '10',
      productStatus: '待收货',
      snapshotUrl: 'https://example.test/snapshot',
      imageStatus: 'PENDING',
      finalImageFilename: null
    }]
  };
}

describe('time window and ordering', () => {
  it('calculates the exact last-seven-days cutoff', () => {
    const now = new Date('2026-07-23T08:00:00.000Z');
    expect(cutoffForLastDays(now).toISOString()).toBe('2026-07-16T08:00:00.000Z');
  });
  it('formats in Asia/Kuala_Lumpur', () => {
    expect(malaysiaTimestamp(new Date('2026-07-23T00:00:00.000Z'))).toBe('2026-07-23 08:00:00');
  });
  it('parses Malaysia local order timestamps', () => {
    expect(parseOrderTime('2026-07-23 08:00:00')?.toISOString()).toBe('2026-07-23T00:00:00.000Z');
  });
  it('accepts descending page times', () => {
    expect(orderTimesDescending([summary('2026-07-23 10:00'), summary('2026-07-22 10:00')])).toBe(true);
  });
  it('accepts equal timestamps within one page', () => {
    expect(orderTimesDescending([
      summary('2026-07-23 12:00:00'),
      summary('2026-07-23 11:59:00'),
      summary('2026-07-23 11:59:00'),
      summary('2026-07-23 11:30:00')
    ])).toBe(true);
  });
  it('identifies the exact true reverse-order pair', () => {
    const orders = [summary('2026-07-23 12:00:00'), summary('2026-07-23 11:30:00'), summary('2026-07-23 11:50:00')];
    expect(findOrderSortConflict(orders)).toEqual({ previous: orders[1], next: orders[2] });
  });
  it('blocks ascending page times', () => {
    expect(orderTimesDescending([summary('2026-07-22 10:00'), summary('2026-07-23 10:00')])).toBe(false);
  });
  it('blocks unknown order time', () => {
    expect(orderTimesDescending([summary('unknown')])).toBe(false);
  });
  it('requests a buffer page only when the whole page is old', () => {
    const cutoff = new Date('2026-07-20T00:00:00.000Z');
    expect(shouldReadBufferPage([summary('2026-07-18 10:00'), summary('2026-07-17 10:00')], cutoff)).toBe(true);
  });
  it('does not stop when one item is still recent', () => {
    const cutoff = new Date('2026-07-20T00:00:00.000Z');
    expect(shouldReadBufferPage([summary('2026-07-21 10:00'), summary('2026-07-17 10:00')], cutoff)).toBe(false);
  });
  it('ignores an invalid time when all parseable rows are old', () => {
    const cutoff = new Date('2026-07-20T00:00:00.000Z');
    expect(shouldReadBufferPage([summary('bad'), summary('2026-07-18 10:00')], cutoff)).toBe(true);
  });
  it('rejects normalized invalid calendar dates', () => {
    expect(parseOrderTime('2026-02-31 10:00:00')).toBeNull();
  });
});

describe('status normalization', () => {
  const cases = [
    ['待付款', 'WAITING_PAYMENT'],
    ['等待买家付款', 'WAITING_PAYMENT'],
    ['待发货', 'WAITING_SHIPMENT'],
    ['等待卖家发货', 'WAITING_SHIPMENT'],
    ['部分商品已发货', 'PARTIALLY_SHIPPED'],
    ['部分包裹已发货', 'PARTIALLY_SHIPPED'],
    ['待收货', 'READY_TO_COLLECT'],
    ['等待买家确认收货', 'READY_TO_COLLECT'],
    ['交易成功', 'COMPLETED'],
    ['待评价', 'WAITING_REVIEW'],
    ['交易关闭', 'CLOSED'],
    ['退款中', 'REFUND_REVIEW'],
    ['售后处理中', 'REFUND_REVIEW'],
    ['退款成功', 'REFUND_COMPLETED'],
    ['平台新状态', 'UNKNOWN'],
    ['付款', 'UNKNOWN'],
    ['确认收货', 'UNKNOWN'],
    ['退款', 'UNKNOWN']
  ] as const;
  for (const [raw, normalized] of cases) {
    it(`${raw} -> ${normalized}`, () => expect(normalizeStatus(raw)).toBe(normalized));
  }
  it('tracks historical unfinished statuses only', () => {
    expect([...TRACKED_STATUSES].sort()).toEqual(['PARTIALLY_SHIPPED', 'REFUND_REVIEW', 'UNKNOWN', 'WAITING_PAYMENT', 'WAITING_SHIPMENT']);
  });
  it('collects only shipped/completed/review-waiting statuses', () => {
    expect([...ELIGIBLE_STATUSES].sort()).toEqual(['COMPLETED', 'READY_TO_COLLECT', 'WAITING_REVIEW']);
  });
});

describe('identity and numeric naming', () => {
  it('keeps fingerprint stable for the same order', () => {
    expect(orderFingerprint(detail())).toBe(orderFingerprint(detail()));
  });
  it('changes fingerprint when quantity changes', () => {
    const changed = detail();
    changed.productLines[0]!.quantity = '3';
    expect(orderFingerprint(changed)).not.toBe(orderFingerprint(detail()));
  });
  it('changes fingerprint when specification changes', () => {
    const changed = detail();
    changed.productLines[0]!.specification = '蓝色';
    expect(orderFingerprint(changed)).not.toBe(orderFingerprint(detail()));
  });
  it('changes fingerprint when status changes', () => {
    const changed = detail();
    changed.normalizedStatus = 'COMPLETED';
    expect(orderFingerprint(changed)).not.toBe(orderFingerprint(detail()));
  });
  it('generates 1.jpg for product one', () => expect(numericImageFilename(1, 'jpg')).toBe('1.jpg'));
  it('generates 2.png for product two', () => expect(numericImageFilename(2, '.PNG')).toBe('2.png'));
  it('generates product one through five without padding', () => {
    expect(Array.from({ length: 5 }, (_, i) => numericImageFilename(i + 1, 'webp'))).toEqual(['1.webp', '2.webp', '3.webp', '4.webp', '5.webp']);
  });
  it('never emits 01', () => expect(numericImageFilename(1, 'jpg')).not.toContain('01'));
  it('never emits 001', () => expect(numericImageFilename(1, 'jpg')).not.toContain('001'));
  it('never emits a product title', () => expect(numericImageFilename(1, 'jpg')).not.toContain('商品'));
  it('rejects ordinal zero', () => expect(() => numericImageFilename(0, 'jpg')).toThrow('INVALID_PRODUCT_ORDINAL'));
  it('rejects unsupported extensions', () => expect(() => numericImageFilename(1, 'gif')).toThrow('UNSUPPORTED_IMAGE_EXTENSION'));
});

describe('print URL and click safety', () => {
  const order = '50000000000000000001';
  const valid = `https://air.1688.com/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id=${order}`;
  it('accepts the exact print URL', () => expect(validatePrintUrl(valid, order).searchParams.get('order_id')).toBe(order));
  it('keeps the real air.1688.com print host allowed when the browsing base is trade.1688.com', () => {
    expect(validatePrintUrl(valid, order, 'https://trade.1688.com').host).toBe('air.1688.com');
  });
  it('rejects the print host', () => expect(() => validatePrintUrl(valid.replace('air.1688.com', 'evil.test'), order)).toThrow('PRINT_URL_HOST_INVALID'));
  it('rejects the print path', () => expect(() => validatePrintUrl(`https://air.1688.com/other?order_id=${order}`, order)).toThrow('PRINT_URL_PATH_INVALID'));
  it('rejects a mismatched order_id', () => expect(() => validatePrintUrl(valid, '50000000000000000002')).toThrow('PRINT_URL_ORDER_ID_MISMATCH'));
  it('accepts Fake 1688 host only when explicitly configured', () => {
    const fake = `http://127.0.0.1:3868/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id=${order}`;
    expect(validatePrintUrl(fake, order, 'http://127.0.0.1:3868').host).toBe('127.0.0.1:3868');
  });
  it('allows order detail', () => expect(() => assertAllowedClick('ORDER_DETAIL', '订单详情')).not.toThrow());
  it('allows the exact print-order-detail link', () => expect(() => assertAllowedClick('PRINT_ORDER_DETAIL', '打印订单详情')).not.toThrow());
  it('blocks print-page print button', () => expect(() => assertAllowedClick('PRINT_ORDER_DETAIL', '打印')).toThrow('DANGEROUS_CLICK_BLOCKED'));
  for (const dangerous of ['付款', '关闭订单', '确认收货', '退款', '再次购买']) {
    it(`blocks ${dangerous}`, () => expect(() => assertAllowedClick('ORDER_DETAIL', dangerous)).toThrow('DANGEROUS_CLICK_BLOCKED'));
  }
  it('blocks an unknown action type', () => expect(() => assertAllowedClick('DELETE_ORDER', '删除订单')).toThrow('DANGEROUS_CLICK_BLOCKED'));
});

describe('main image selection and privacy', () => {
  it('chooses the highest width srcset candidate', () => {
    expect(highestSrcsetUrl('small.jpg 200w, large.jpg 1200w, medium.jpg 640w')).toBe('large.jpg');
  });
  it('returns null for empty srcset', () => expect(highestSrcsetUrl('')).toBeNull());
  for (const key of ['cookie', 'accessToken', 'phone', 'fullAddress', 'localStorage', 'indexedDB']) {
    it(`marks ${key} as sensitive`, () => expect(isSensitiveManifestKey(key)).toBe(true));
  }
  it('keeps product title as a permitted manifest key', () => expect(isSensitiveManifestKey('productTitle')).toBe(false));
});
