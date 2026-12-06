import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CollectorDatabase } from '../../src/database.js';
import type { OrderDetail, OrderManifest } from '../../src/types.js';

const roots: string[] = [];

function detail(orderNumber: string): OrderDetail {
  return {
    orderNumber,
    orderTime: '2026-07-23 12:00:00',
    rawStatus: '待收货',
    normalizedStatus: 'READY_TO_COLLECT',
    detailUrl: 'https://example.invalid/detail',
    sellerName: 'seller',
    freight: '0',
    amountPayable: '1',
    printUrl: 'https://example.invalid/print',
    productLines: [{
      lineIndex: 1,
      productTitle: '商品',
      specification: '颜色：蓝色',
      quantity: '1',
      unitPrice: '1',
      productStatus: '待收货',
      snapshotUrl: 'https://example.invalid/snapshot',
      imageStatus: 'COMPLETE',
      finalImageFilename: '1.jpg'
    }]
  };
}

function completedManifest(value: OrderDetail, fingerprint: string): OrderManifest {
  return {
    schemaVersion: 1,
    orderNumber: value.orderNumber,
    orderTime: value.orderTime,
    rawStatus: value.rawStatus,
    normalizedStatus: value.normalizedStatus,
    sellerName: value.sellerName,
    orderFingerprint: fingerprint,
    collectionRevision: 1,
    collectedAt: new Date().toISOString(),
    lastCheckedAt: new Date().toISOString(),
    productLineCount: 1,
    pdfFilename: `${value.orderNumber}.pdf`,
    pdfSha256: 'a'.repeat(64),
    pdfPageCount: 1,
    collectionStatus: 'COLLECTED_COMPLETE',
    errorCodes: [],
    productLines: value.productLines
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('legacy processed order history', () => {
  it('marks an unfinished run and collecting order as interrupted on restart', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-history-'));
    roots.push(root);
    const database = new CollectorDatabase(path.join(root, 'collector.db'));
    const order = detail('50000000000000000009');
    database.upsertSummary(order);
    database.updateCollection(order.orderNumber, { status: 'COLLECTING' });
    database.startRun('interrupted-run', 'collect');

    expect(database.interruptUnfinishedRuns()).toEqual(['interrupted-run']);
    const run = database.db.prepare('SELECT status, finished_at FROM runs WHERE run_id=?')
      .get('interrupted-run') as { status: string; finished_at: string | null };
    expect(run.status).toBe('INTERRUPTED_BY_SHUTDOWN');
    expect(run.finished_at).toBeTruthy();
    expect(database.getOrder(order.orderNumber)).toMatchObject({
      collection_status: 'FAILED',
      last_error: 'INTERRUPTED_BY_SHUTDOWN'
    });
    expect(database.interruptUnfinishedRuns()).toEqual([]);
    database.close();
  });

  it('migrates only complete pre-numbered orders once and does not allocate a number', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-history-'));
    roots.push(root);
    const database = new CollectorDatabase(path.join(root, 'collector.db'));
    const order = detail('50000000000000000001');
    const fingerprint = 'legacy-fingerprint';
    database.upsertSummary(order);
    database.applyDetail(order, fingerprint);
    database.saveManifestRevision(completedManifest(order, fingerprint));
    database.updateCollection(order.orderNumber, {
      status: 'COLLECTED_COMPLETE',
      imageCompleteCount: 1,
      pdfStatus: 'COMPLETE',
      manifestStatus: 'COMPLETE',
      complete: true,
      error: null
    });

    expect(database.migrateLegacyProcessedHistory()).toMatchObject({
      alreadyApplied: false,
      migrated: 1,
      total: 1
    });
    expect(database.getProcessedOrder(order.orderNumber)).toMatchObject({
      fingerprint,
      handled_status: 'LEGACY_IMPORTED',
      source: 'pre_numbered_folder_feature'
    });
    expect(database.maxSystemOrderNumber()).toBe(0);
    expect(database.migrateLegacyProcessedHistory()).toMatchObject({
      alreadyApplied: true,
      migrated: 0,
      total: 1
    });
    database.close();
  });

  it('does not migrate failed, pending or already allocated orders', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-history-'));
    roots.push(root);
    const database = new CollectorDatabase(path.join(root, 'collector.db'));
    const failed = detail('50000000000000000001');
    const allocated = detail('50000000000000000002');
    for (const order of [failed, allocated]) {
      database.upsertSummary(order);
      database.applyDetail(order, `${order.orderNumber}-fingerprint`);
    }
    database.updateCollection(failed.orderNumber, { status: 'FAILED', complete: false });
    database.updateCollection(allocated.orderNumber, {
      status: 'COLLECTED_COMPLETE',
      imageCompleteCount: 1,
      pdfStatus: 'COMPLETE',
      manifestStatus: 'COMPLETE',
      complete: true
    });
    database.saveManifestRevision(completedManifest(allocated, `${allocated.orderNumber}-fingerprint`));
    database.saveSystemOrderAllocation({
      order_number: allocated.orderNumber,
      system_order_number: 1,
      folder_name: '系统订单 1',
      allocated_at: new Date().toISOString(),
      completion_status: 'PUBLISHED',
      fingerprint: `${allocated.orderNumber}-fingerprint`
    });

    expect(database.migrateLegacyProcessedHistory().migrated).toBe(0);
    expect(database.listProcessedOrders()).toHaveLength(0);
    database.close();
  });
});
