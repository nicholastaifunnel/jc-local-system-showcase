import { describe, expect, it } from 'vitest';
import {
  buildCollectionQueue,
  oneOrderExclusionReason,
  sortCollectionCandidatesOldestFirst,
  sortOneOrderCandidates,
  type OneOrderCandidateEvidence
} from '../../src/candidate-selection.js';
import type { StoredOrder } from '../../src/database.js';
import type { OrderSummary } from '../../src/types.js';

const candidate = (normalizedStatus: OrderSummary['normalizedStatus'] = 'READY_TO_COLLECT'): OrderSummary => ({
  orderNumber: '50000000000000000001',
  orderTime: '2026-07-23 12:00:00',
  rawStatus: normalizedStatus,
  normalizedStatus,
  detailUrl: 'https://example.invalid/detail'
});

const stored = (overrides: Partial<StoredOrder> = {}): StoredOrder => ({
  order_number: '50000000000000000001',
  order_time: '2026-07-23 12:00:00',
  raw_status: '待收货',
  normalized_status: 'READY_TO_COLLECT',
  detail_url: 'https://example.invalid/detail',
  fingerprint: null,
  revision: 1,
  collection_status: 'DISCOVERED',
  product_line_count: 0,
  image_complete_count: 0,
  pdf_status: 'PENDING',
  manifest_status: 'PENDING',
  complete: 0,
  possible_jc_import: 0,
  manual_ignored: 0,
  last_error: null,
  last_checked_at: new Date().toISOString(),
  system_order_number: null,
  system_order_folder: null,
  system_order_completion_status: null,
  handled_status: null,
  handled_source: null,
  ...overrides
});

const evidence = (overrides: Partial<OneOrderCandidateEvidence> = {}): OneOrderCandidateEvidence => ({
  stored: stored(),
  successfulManifest: false,
  verifiedStaging: false,
  ...overrides
});

describe('one-order candidate selection', () => {
  it('excludes a Collector-complete order', () => {
    expect(oneOrderExclusionReason(candidate(), evidence({
      stored: stored({ complete: 1, collection_status: 'COLLECTED_COMPLETE' })
    }))).toBe('COLLECTOR_COMPLETE');
  });

  it('keeps a 1688 COMPLETED order eligible when Collector has not processed it', () => {
    expect(oneOrderExclusionReason(candidate('COMPLETED'), evidence())).toBeNull();
  });

  it('excludes successful manifests, allocations and legacy imports', () => {
    expect(oneOrderExclusionReason(candidate(), evidence({ successfulManifest: true })))
      .toBe('SUCCESSFUL_MANIFEST');
    expect(oneOrderExclusionReason(candidate(), evidence({
      stored: stored({ system_order_number: 8, system_order_folder: '系统订单 8' })
    }))).toBe('SYSTEM_ORDER_ALLOCATED');
    expect(oneOrderExclusionReason(candidate(), evidence({
      stored: stored({ handled_status: 'LEGACY_IMPORTED', handled_source: 'pre_numbered_folder_feature' })
    }))).toBe('LEGACY_IMPORTED');
  });

  it('excludes verified staging and manually ignored orders', () => {
    expect(oneOrderExclusionReason(candidate(), evidence({ verifiedStaging: true })))
      .toBe('VERIFIED_STAGING');
    expect(oneOrderExclusionReason(candidate(), evidence({
      stored: stored({ manual_ignored: 1 })
    }))).toBe('MANUALLY_IGNORED');
  });

  it('orders candidates oldest first so the next unprocessed order is deterministic', () => {
    const older = { ...candidate(), orderNumber: '50000000000000000002', orderTime: '2026-07-22 12:00:00' };
    const newer = { ...candidate(), orderNumber: '50000000000000000003', orderTime: '2026-07-24 12:00:00' };
    expect(sortOneOrderCandidates([older, newer]).map((item) => item.orderNumber))
      .toEqual([older.orderNumber, newer.orderNumber]);
  });

  it('sorts newest-to-oldest scan input into an oldest-to-newest queue across dates and times', () => {
    const newest = { ...candidate(), orderNumber: '3', orderTime: '2026-07-24 12:00:00' };
    const middle = { ...candidate(), orderNumber: '2', orderTime: '2026-07-23 18:00:00' };
    const oldest = { ...candidate(), orderNumber: '1', orderTime: '2026-07-23 09:00:00' };
    expect(buildCollectionQueue([newest, middle, oldest]).map((item) => [
      item.queuePosition,
      item.orderNumber
    ])).toEqual([[1, '1'], [2, '2'], [3, '3']]);
  });

  it('uses stable source position for identical times and order number as the final fallback', () => {
    const at = '2026-07-23 12:00:00';
    const candidates = [
      { ...candidate(), orderNumber: '3', orderTime: at, sourcePage: 1, sourceCardIndex: 2 },
      { ...candidate(), orderNumber: '2', orderTime: at, sourcePage: 1, sourceCardIndex: 8 },
      { ...candidate(), orderNumber: '1', orderTime: at, sourcePage: 2, sourceCardIndex: 1 }
    ];
    expect(sortCollectionCandidatesOldestFirst(candidates).map((item) => item.orderNumber))
      .toEqual(['2', '3', '1']);
    expect(sortCollectionCandidatesOldestFirst([
      { ...candidate(), orderNumber: '2', orderTime: at },
      { ...candidate(), orderNumber: '1', orderTime: at }
    ]).map((item) => item.orderNumber)).toEqual(['1', '2']);
  });

  it('is deterministic across repeated executions and does not mutate scan order', () => {
    const input = [
      { ...candidate(), orderNumber: '2', sourcePage: 1, sourceCardIndex: 0 },
      { ...candidate(), orderNumber: '1', sourcePage: 1, sourceCardIndex: 1 }
    ];
    const first = buildCollectionQueue(input).map((item) => item.orderNumber);
    const second = buildCollectionQueue(input).map((item) => item.orderNumber);
    expect(first).toEqual(second);
    expect(input.map((item) => item.orderNumber)).toEqual(['2', '1']);
  });

  it('excludes invalid times from the automatic queue', () => {
    expect(buildCollectionQueue([
      candidate(),
      { ...candidate(), orderNumber: 'invalid', orderTime: '无法识别' }
    ]).map((item) => item.orderNumber)).toEqual([candidate().orderNumber]);
  });
});
