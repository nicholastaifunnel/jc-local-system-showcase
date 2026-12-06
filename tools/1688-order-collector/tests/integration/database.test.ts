import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CollectorDatabase } from '../../src/database.js';
import { orderFingerprint } from '../../src/core.js';
import type { OrderDetail, OrderSummary } from '../../src/types.js';

let root = '';
let store: CollectorDatabase;
const summary: OrderSummary = {
  orderNumber: '50000000000000000001',
  orderTime: '2026-07-23 10:00:00',
  rawStatus: '待收货',
  normalizedStatus: 'READY_TO_COLLECT',
  detailUrl: 'http://fake/order/detail?order_id=50000000000000000001'
};

function detail(quantity = '1'): OrderDetail {
  return {
    ...summary,
    sellerName: 'Fake Seller',
    freight: '5',
    amountPayable: '15',
    printUrl: 'http://fake/app/ctf-page/vm-seller-print/buyer-order-print.html?order_id=50000000000000000001',
    productLines: [{
      lineIndex: 1,
      productTitle: '测试商品',
      specification: '规格',
      quantity,
      unitPrice: '10',
      productStatus: '待收货',
      snapshotUrl: 'http://fake/snapshot',
      imageStatus: 'PENDING',
      finalImageFilename: null
    }]
  };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-db-'));
  store = new CollectorDatabase(path.join(root, 'collector.db'));
});
afterEach(() => {
  store.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('collector database isolation and idempotency', () => {
  it('creates only the isolated collector DB', () => {
    expect(fs.existsSync(path.join(root, 'collector.db'))).toBe(true);
    expect(path.join(root, 'collector.db')).not.toBe('C:\\jc-local-system\\data\\jc-local.db');
  });
  it('deduplicates an order by 1688 order number', () => {
    store.upsertSummary(summary);
    store.upsertSummary({ ...summary, rawStatus: '交易成功', normalizedStatus: 'COMPLETED' });
    expect(store.listOrders()).toHaveLength(1);
    expect(store.getOrder(summary.orderNumber)?.raw_status).toBe('交易成功');
  });
  it('keeps the same revision for an unchanged fingerprint', () => {
    store.upsertSummary(summary);
    const first = detail();
    const hash = orderFingerprint(first);
    expect(store.applyDetail(first, hash)).toMatchObject({ revision: 1, changed: false });
    expect(store.applyDetail(first, hash)).toMatchObject({ revision: 1, changed: false });
  });
  it('creates a revision and review state when fingerprint changes', () => {
    store.upsertSummary(summary);
    const first = detail();
    store.applyDetail(first, orderFingerprint(first));
    const changed = detail('2');
    expect(store.applyDetail(changed, orderFingerprint(changed))).toMatchObject({ revision: 2, changed: true });
    expect(store.getOrder(summary.orderNumber)?.collection_status).toBe('REVIEW_REQUIRED');
  });
  it('skips a complete order with an unchanged fingerprint', () => {
    store.upsertSummary(summary);
    const full = detail();
    const hash = orderFingerprint(full);
    store.applyDetail(full, hash);
    store.updateCollection(summary.orderNumber, { status: 'COLLECTED_COMPLETE', complete: true });
    expect(store.applyDetail(full, hash).alreadyComplete).toBe(true);
  });
  it('keeps historical waiting-shipment orders tracked', () => {
    store.upsertSummary({ ...summary, normalizedStatus: 'WAITING_SHIPMENT', rawStatus: '待发货' });
    expect(store.historicalTracked().map((row) => row.order_number)).toEqual([summary.orderNumber]);
  });
  it('stops tracking closed orders', () => {
    store.upsertSummary({ ...summary, normalizedStatus: 'CLOSED', rawStatus: '交易关闭' });
    expect(store.historicalTracked()).toHaveLength(0);
  });
  it('blocks account switching after first binding', () => {
    store.bindOrVerifyAccount('A', 'account-a');
    expect(() => store.bindOrVerifyAccount('B', 'account-b')).toThrow('ACCOUNT_SWITCH_BLOCKED');
  });
  it('upgrades a provisional profile binding and still blocks a later account switch', () => {
    store.bindOrVerifyAccount('1688账号', 'profile:temporary');
    expect(() => store.bindOrVerifyAccount('A', 'account-a')).not.toThrow();
    expect(store.getMeta('bound_account_id')).toBe('account-a');
    expect(() => store.bindOrVerifyAccount('B', 'account-b')).toThrow('ACCOUNT_SWITCH_BLOCKED');
  });
  it('allows repeated verification of the same account', () => {
    store.bindOrVerifyAccount('A', 'account-a');
    expect(() => store.bindOrVerifyAccount('A visible', 'account-a')).not.toThrow();
  });
  it('marks and unmarks manual ignore', () => {
    store.upsertSummary(summary);
    store.setManualIgnored(summary.orderNumber, true);
    expect(store.getOrder(summary.orderNumber)?.manual_ignored).toBe(1);
    store.setManualIgnored(summary.orderNumber, false);
    expect(store.getOrder(summary.orderNumber)?.manual_ignored).toBe(0);
  });

  it('persists an oldest-first run queue and restores the original positions after interruption', () => {
    const entries = [
      { ...summary, orderNumber: '50000000000000000001', orderTime: '2026-07-21 10:00:00', queuePosition: 1 },
      { ...summary, orderNumber: '50000000000000000002', orderTime: '2026-07-22 10:00:00', queuePosition: 2 },
      { ...summary, orderNumber: '50000000000000000003', orderTime: '2026-07-23 10:00:00', queuePosition: 3 }
    ];
    const [first, second, third] = entries;
    if (!first || !second || !third) throw new Error('TEST_QUEUE_SETUP_FAILED');
    for (const entry of entries) store.upsertSummary(entry);
    store.startRun('oldest-first-run', 'collect');
    store.saveRunQueue('oldest-first-run', entries);
    store.markRunQueueEntry('oldest-first-run', first.orderNumber, 'COMPLETE', 1);
    store.markRunQueueEntry('oldest-first-run', second.orderNumber, 'PROCESSING');
    store.updateRunProgress('oldest-first-run', 'COLLECTING', { collectedComplete: 1 });

    expect(store.interruptUnfinishedRuns()).toEqual(['oldest-first-run']);
    expect(store.latestResumableRun()).toMatchObject({
      run_id: 'oldest-first-run',
      processing_order: 'OLDEST_FIRST',
      queue_candidate_count: 3,
      oldest_candidate_time: first.orderTime,
      newest_candidate_time: third.orderTime
    });
    expect(store.listRunQueue('oldest-first-run').map((entry) => [
      entry.queue_position,
      entry.order_number,
      entry.status,
      entry.final_sequence
    ])).toEqual([
      [1, first.orderNumber, 'COMPLETE', 1],
      [2, second.orderNumber, 'PENDING', null],
      [3, third.orderNumber, 'PENDING', null]
    ]);

    store.upsertSummary({ ...summary, orderNumber: '50000000000000000004' });
    expect(store.listRunQueue('oldest-first-run')).toHaveLength(3);
  });

  it('represents a large completed run with 55 numbered orders and 2 review orders', () => {
    for (let index = 1; index <= 57; index += 1) {
      const orderNumber = `51${String(index).padStart(18, '0')}`;
      store.upsertSummary({
        ...summary,
        orderNumber,
        orderTime: `2026-07-${String(24 - Math.floor(index / 20)).padStart(2, '0')} 10:00:00`
      });
      if (index <= 55) {
        store.updateCollection(orderNumber, {
          status: 'COLLECTED_COMPLETE',
          imageCompleteCount: index % 9 === 0 ? 10 : 2,
          pdfStatus: 'COMPLETE',
          manifestStatus: 'COMPLETE',
          complete: true
        });
        store.saveSystemOrderAllocation({
          order_number: orderNumber,
          system_order_number: index,
          folder_name: `系统订单 ${index}`,
          allocated_at: new Date().toISOString(),
          completion_status: 'PUBLISHED',
          fingerprint: `fingerprint-${index}`
        });
      } else {
        store.updateCollection(orderNumber, {
          status: 'REVIEW_REQUIRED',
          imageCompleteCount: 8,
          pdfStatus: 'PENDING',
          manifestStatus: 'PENDING',
          error: 'PRINT_PAGE_STRUCTURE_UNKNOWN'
        });
      }
    }
    const rows = store.listOrders();
    expect(rows).toHaveLength(57);
    expect(rows.filter((row) => row.collection_status === 'COLLECTED_COMPLETE')).toHaveLength(55);
    expect(rows.filter((row) => row.collection_status === 'REVIEW_REQUIRED')).toHaveLength(2);
    expect(store.listSystemOrderAllocations().map((row) => row.system_order_number))
      .toEqual(Array.from({ length: 55 }, (_, index) => index + 1));
    expect(rows.some((row) => row.product_line_count >= 0 && row.image_complete_count === 10)).toBe(true);
  });
});
