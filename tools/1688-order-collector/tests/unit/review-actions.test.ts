import { describe, expect, it } from 'vitest';
import {
  buildReviewOrderDetailUrl,
  reviewActionPolicy
} from '../../src/review-actions.js';

describe('review order actions', () => {
  it('offers an explicit single-order image recovery without broadening automatic failed retries', () => {
    const order = {
      collection_status: 'REVIEW_REQUIRED', last_error: 'SNAPSHOT_PAGE_STRUCTURE_UNKNOWN',
      product_line_count: 3, image_complete_count: 2, pdf_status: 'COMPLETE',
      manifest_status: 'COMPLETE', manual_ignored: 0, complete: 0,
      system_order_number: null, handled_status: null
    };
    expect(reviewActionPolicy(order)).toMatchObject({ retryable: true, retryScope: 'IMAGES_AND_PUBLISH' });
    for (const change of [
      { complete: 1 }, { system_order_number: 624 }, { handled_status: 'LEGACY_IMPORTED' },
      { manual_ignored: 1 }, { image_complete_count: 3 }, { pdf_status: 'FAILED' },
      { last_error: 'ORDER_CHANGED' }, { last_error: 'PRODUCT_ORDER_MISMATCH' },
      { collection_status: 'COLLECTED_COMPLETE' }
    ]) expect(reviewActionPolicy({ ...order, ...change }).retryable).toBe(false);
  });
  it('allows only PDF and publish retry for the proven complete-image print failure', () => {
    expect(reviewActionPolicy({
      collection_status: 'REVIEW_REQUIRED',
      last_error: 'PRINT_PAGE_STRUCTURE_UNKNOWN',
      product_line_count: 8,
      image_complete_count: 8,
      pdf_status: 'FAILED',
      manifest_status: 'COMPLETE',
      manual_ignored: 0
    })).toMatchObject({ retryable: true, retryScope: 'PDF_AND_PUBLISH' });
  });

  it('allows PDF and publish retry when a verified PDF render failed product-content validation', () => {
    expect(reviewActionPolicy({
      collection_status: 'REVIEW_REQUIRED',
      last_error: 'PDF_PRODUCT_COUNT_MISMATCH',
      product_line_count: 6,
      image_complete_count: 6,
      pdf_status: 'FAILED',
      manifest_status: 'COMPLETE',
      manual_ignored: 0
    })).toMatchObject({
      retryable: true,
      retryScope: 'PDF_AND_PUBLISH',
      retryReason: expect.stringContaining('现有图片')
    });
  });

  it.each(['PRINT_PRODUCT_MATCH_AMBIGUOUS', 'PRINT_PRODUCT_ORDINAL_INVALID'])(
    'keeps deterministic print-content uncertainty manual: %s',
    (last_error) => {
      expect(reviewActionPolicy({
        collection_status: 'REVIEW_REQUIRED',
        last_error,
        product_line_count: 3,
        image_complete_count: 3,
        pdf_status: 'FAILED',
        manifest_status: 'COMPLETE',
        manual_ignored: 0
      })).toMatchObject({ retryable: false, retryScope: null });
    }
  );

  it('blocks retry when images are incomplete, the order is ignored, or the error is unrelated', () => {
    const base = {
      collection_status: 'REVIEW_REQUIRED',
      last_error: 'PRINT_PAGE_STRUCTURE_UNKNOWN',
      product_line_count: 8,
      image_complete_count: 8,
      pdf_status: 'FAILED',
      manifest_status: 'COMPLETE',
      manual_ignored: 0
    };
    expect(reviewActionPolicy({ ...base, image_complete_count: 7 }).retryable).toBe(false);
    expect(reviewActionPolicy({ ...base, manual_ignored: 1 }).retryable).toBe(false);
    expect(reviewActionPolicy({ ...base, last_error: 'PRODUCT_ORDER_MISMATCH' }).retryable).toBe(false);
  });

  it('offers only Manifest and publish when verified images and PDF already exist', () => {
    expect(reviewActionPolicy({
      collection_status: 'REVIEW_REQUIRED',
      last_error: 'MANIFEST_FAILED',
      product_line_count: 3,
      image_complete_count: 3,
      pdf_status: 'COMPLETE',
      manifest_status: 'FAILED',
      manual_ignored: 0
    })).toMatchObject({
      retryable: true,
      retryScope: 'MANIFEST_AND_PUBLISH'
    });
  });

  it('offers only republish when all local artifacts are already complete', () => {
    expect(reviewActionPolicy({
      collection_status: 'REVIEW_REQUIRED',
      last_error: 'PUBLISH_FAILED',
      product_line_count: 3,
      image_complete_count: 3,
      pdf_status: 'COMPLETE',
      manifest_status: 'COMPLETE',
      manual_ignored: 0
    })).toMatchObject({
      retryable: true,
      retryScope: 'PUBLISH_ONLY'
    });
  });

  it('builds one fixed 1688 detail route with the full order number', () => {
    const orderNumber = '5125049280240006438';
    const detail = new URL(buildReviewOrderDetailUrl({
      baseUrl: 'https://trade.1688.com',
      orderNumber
    }));
    expect(detail.origin).toBe('https://air.1688.com');
    expect(detail.pathname).toBe('/app/ctf-page/trade-order-detail/index.html');
    expect(detail.searchParams.get('orderId')).toBe(orderNumber);
    expect([...detail.searchParams.keys()]).toEqual(['orderId']);
  });

  it('uses the isolated fake detail route during tests and blocks arbitrary hosts', () => {
    expect(buildReviewOrderDetailUrl({
      baseUrl: 'http://127.0.0.1:3868',
      orderNumber: '50000000000000000001'
    })).toBe('http://127.0.0.1:3868/order/detail?order_id=50000000000000000001');
    expect(() => buildReviewOrderDetailUrl({
      baseUrl: 'https://example.com',
      orderNumber: '50000000000000000001'
    })).toThrow('ORDER_DETAIL_HOST_BLOCKED');
    expect(() => buildReviewOrderDetailUrl({
      baseUrl: 'https://trade.1688.com',
      orderNumber: '..\\outside'
    })).toThrow('ORDER_NUMBER_INVALID');
  });
});
