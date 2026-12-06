import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CollectorDatabase } from '../../src/database.js';
import {
  previewCollectorZeroReset,
  resetCollectorToZero,
  ZERO_RESET_PHRASE
} from '../../src/reset-zero.js';

const roots: string[] = [];

function fixture() {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-zero-'));
  roots.push(parent);
  const collectorRoot = path.join(parent, 'collector');
  const systemOrderRoot = path.join(parent, 'system-orders');
  for (const name of [
    'profile',
    'staging',
    'metadata',
    'partial',
    'failures',
    'runtime',
    'logs',
    'locks',
    'backups'
  ]) {
    fs.mkdirSync(path.join(collectorRoot, name), { recursive: true });
  }
  fs.mkdirSync(systemOrderRoot, { recursive: true });
  fs.writeFileSync(path.join(collectorRoot, 'profile', 'session-marker'), 'keep');
  const database = new CollectorDatabase(path.join(collectorRoot, 'collector.db'));
  database.bindOrVerifyAccount('ACCOUNT_A', 'stable-account-a');
  database.upsertSummary({
    orderNumber: '50000000000000000001',
    orderTime: '2026-07-23 12:00:00',
    rawStatus: '待收货',
    normalizedStatus: 'READY_TO_COLLECT',
    detailUrl: 'https://example.invalid/detail'
  });
  database.startRun('run-complete', 'collect');
  database.finishRun('run-complete', 'COMPLETED', {});
  database.event('run-complete', '50000000000000000001', 'TEST', 'event');
  database.saveSystemOrderAllocation({
    order_number: '50000000000000000001',
    system_order_number: 1,
    folder_name: '系统订单 1',
    allocated_at: '2026-07-23T12:00:00.000Z',
    completion_status: 'PUBLISHED',
    fingerprint: 'fingerprint-1'
  });
  database.saveProcessedOrder({
    order_number: '50000000000000009999',
    fingerprint: 'legacy',
    handled_status: 'LEGACY_IMPORTED',
    recorded_at: '2026-07-23T12:00:00.000Z',
    source: 'pre_numbered_folder_feature'
  });
  database.close();
  for (const name of ['metadata', 'partial', 'failures', 'runtime', 'logs', 'locks']) {
    fs.writeFileSync(path.join(collectorRoot, name, 'remove-me'), name);
  }
  const folder = path.join(systemOrderRoot, '系统订单 1');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, '50000000000000000001.pdf'), '%PDF-1.4');
  fs.writeFileSync(path.join(folder, '1.jpg'), 'image');
  fs.writeFileSync(path.join(collectorRoot, '.jc-system-order-index.json'), JSON.stringify({
    schemaVersion: 1,
    lastAllocatedNumber: 1,
    updatedAt: '2026-07-23T12:00:00.000Z',
    allocations: {
      '50000000000000000001': {
        systemOrderNumber: 1,
        folderName: '系统订单 1',
        allocatedAt: '2026-07-23T12:00:00.000Z',
        completionStatus: 'PUBLISHED',
        fingerprint: 'fingerprint-1'
      }
    }
  }));
  return {
    collectorRoot,
    expectedCollectorRoot: collectorRoot,
    systemOrderRoot,
    expectedSystemOrderRoot: systemOrderRoot
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('collector zero reset', () => {
  it('defaults to a non-mutating dry run and rejects arbitrary roots', () => {
    const input = fixture();
    const result = previewCollectorZeroReset(input);
    expect(result.databaseRows).toMatchObject({
      orders: 1,
      runs: 1,
      run_queue: 0,
      events: 1,
      processed_order_history: 1,
      system_order_allocations: 1
    });
    expect(result.systemOrders).toMatchObject({
      folders: 1,
      minimumNumber: 1,
      maximumNumber: 1,
      pdfs: 1,
      images: 1,
      indexExists: true,
      indexStorage: 'COLLECTOR_PRIVATE_DATA',
      legacyIndexExists: false,
      allocationRows: 1
    });
    expect(result.unknownItems).toEqual([]);
    expect(fs.existsSync(path.join(input.systemOrderRoot, '系统订单 1'))).toBe(true);
    expect(() => previewCollectorZeroReset({
      ...input,
      expectedCollectorRoot: `${input.collectorRoot}-other`
    })).toThrow('RESET_COLLECTOR_ROOT_NOT_EXACT');
  });

  it('requires the exact phrase, clears sequence/history and preserves profile/binding', () => {
    const input = fixture();
    expect(() => resetCollectorToZero({ ...input, confirmation: 'wrong' }))
      .toThrow('RESET_CONFIRMATION_INVALID');
    const result = resetCollectorToZero({ ...input, confirmation: ZERO_RESET_PHRASE });
    expect(Object.values(result.databaseRows).every((count) => count === 0)).toBe(true);
    expect(result.systemOrders).toMatchObject({
      folders: 0,
      indexExists: false,
      legacyIndexExists: false,
      allocationRows: 0
    });
    expect(Object.values(result.files).every(({ files, directories, bytes }) =>
      files === 0 && directories === 0 && bytes === 0
    )).toBe(true);
    expect(fs.readFileSync(path.join(input.collectorRoot, 'profile', 'session-marker'), 'utf8'))
      .toBe('keep');
    expect(result.bindingPreserved).toBe(true);
    expect(result.auditPath).toMatch(/reset-zero-audit-/);
    expect(fs.existsSync(result.auditPath!)).toBe(true);

    const database = new CollectorDatabase(path.join(input.collectorRoot, 'collector.db'));
    expect(database.getMeta('bound_account_name')).toBe('ACCOUNT_A');
    expect(database.maxSystemOrderNumber()).toBe(0);
    expect(database.listProcessedOrders()).toEqual([]);
    database.close();
    expect(fs.readdirSync(input.systemOrderRoot)).toEqual([]);
    expect(fs.existsSync(path.join(input.collectorRoot, '.jc-system-order-index.json'))).toBe(false);
    expect(fs.existsSync(path.join(input.systemOrderRoot, '.jc-system-order-index.json'))).toBe(false);

    expect(() => resetCollectorToZero({ ...input, confirmation: ZERO_RESET_PHRASE }))
      .not.toThrow();
  });

  it('blocks deletion when a system-order folder has unknown content or lacks evidence', () => {
    const input = fixture();
    fs.writeFileSync(path.join(input.systemOrderRoot, '系统订单 1', 'user-note.txt'), 'keep');
    const preview = previewCollectorZeroReset(input);
    expect(preview.unknownItems).toContain(path.join(input.systemOrderRoot, '系统订单 1'));
    expect(() => resetCollectorToZero({ ...input, confirmation: ZERO_RESET_PHRASE }))
      .toThrow('RESET_UNKNOWN_ITEMS');
    expect(fs.existsSync(path.join(input.systemOrderRoot, '系统订单 1', 'user-note.txt'))).toBe(true);
  });

  it('shows the private index in dry run and blocks any legacy output-root residue', () => {
    const input = fixture();
    const privateIndex = path.join(input.collectorRoot, '.jc-system-order-index.json');
    const legacyIndex = path.join(input.systemOrderRoot, '.jc-system-order-index.json');
    const preview = previewCollectorZeroReset(input);
    expect(preview.systemOrders).toMatchObject({
      indexStorage: 'COLLECTOR_PRIVATE_DATA',
      indexPath: privateIndex,
      indexExists: true,
      legacyIndexExists: false
    });
    fs.copyFileSync(privateIndex, legacyIndex);
    const conflicted = previewCollectorZeroReset(input);
    expect(conflicted.systemOrders.legacyIndexExists).toBe(true);
    expect(conflicted.unknownItems).toContain(legacyIndex);
    expect(() => resetCollectorToZero({ ...input, confirmation: ZERO_RESET_PHRASE }))
      .toThrow('RESET_UNKNOWN_ITEMS');
    expect(fs.existsSync(privateIndex)).toBe(true);
    expect(fs.existsSync(legacyIndex)).toBe(true);
  });
});
