import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CollectorDatabase } from '../../src/database.js';
import { previewCollectorReset, resetCollectorData } from '../../src/reset-data.js';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('collector reset', () => {
  it('is a dry-run and rejects a non-exact target', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-reset-'));
    roots.push(root);
    fs.mkdirSync(path.join(root, 'profile'), { recursive: true });
    fs.writeFileSync(path.join(root, 'profile', 'session-marker'), 'keep');
    expect(previewCollectorReset(root, root).profilePreserved).toBe(true);
    expect(() => previewCollectorReset(root, `${root}-other`)).toThrow('RESET_ROOT_NOT_EXACT');
    expect(fs.readFileSync(path.join(root, 'profile', 'session-marker'), 'utf8')).toBe('keep');
  });

  it('clears operational state while preserving profile and account binding', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-reset-'));
    roots.push(root);
    for (const name of ['profile', 'staging', 'metadata', 'partial', 'failures', 'runtime', 'locks', 'logs']) {
      fs.mkdirSync(path.join(root, name), { recursive: true });
    }
    fs.writeFileSync(path.join(root, 'profile', 'session-marker'), 'keep');
    for (const name of ['staging', 'metadata', 'partial', 'failures', 'runtime', 'logs', 'locks']) {
      fs.writeFileSync(path.join(root, name, 'remove-me'), name);
    }
    const database = new CollectorDatabase(path.join(root, 'collector.db'));
    database.bindOrVerifyAccount('ACCOUNT_A', 'fake-account-a');
    database.setMeta('last_scan_at', new Date().toISOString());
    database.upsertSummary({
      orderNumber: '50000000000000000001',
      orderTime: '2026-07-23 12:00:00',
      rawStatus: '待收货',
      normalizedStatus: 'READY_TO_COLLECT',
      detailUrl: 'https://example.invalid/detail'
    });
    database.startRun('run-1', 'one-order');
    database.event('run-1', '50000000000000000001', 'TEST', 'test');
    database.saveSystemOrderAllocation({
      order_number: '50000000000000000001',
      system_order_number: 20,
      folder_name: '系统订单 20',
      allocated_at: '2026-07-23T12:00:00.000Z',
      completion_status: 'PUBLISHED',
      fingerprint: 'fingerprint'
    });
    database.saveProcessedOrder({
      order_number: '50000000000000009999',
      fingerprint: 'legacy-fingerprint',
      handled_status: 'LEGACY_IMPORTED',
      recorded_at: new Date().toISOString(),
      source: 'pre_numbered_folder_feature'
    });
    database.close();
    const indexPath = path.join(root, '.jc-system-order-index.json');
    fs.writeFileSync(indexPath, JSON.stringify({
      schemaVersion: 1,
      lastAllocatedNumber: 20,
      updatedAt: '2026-07-23T12:00:00.000Z',
      allocations: {
        '50000000000000000001': {
          systemOrderNumber: 20,
          folderName: '系统订单 20',
          allocatedAt: '2026-07-23T12:00:00.000Z',
          completionStatus: 'PUBLISHED',
          fingerprint: 'fingerprint'
        }
      }
    }));
    const indexBefore = fs.readFileSync(indexPath);

    const result = resetCollectorData(root, root);
    expect(result.bindingPreserved).toBe(true);
    expect(Object.values(result.databaseRows)).toEqual([0, 0, 0, 0, 0]);
    expect(result.preservedDatabaseRows.system_order_allocations).toBe(1);
    expect(result.preservedDatabaseRows.processed_order_history).toBe(1);
    expect(Object.values(result.files).every(({ count, bytes }) => count === 0 && bytes === 0)).toBe(true);
    expect(fs.readFileSync(path.join(root, 'profile', 'session-marker'), 'utf8')).toBe('keep');
    expect(fs.readFileSync(indexPath).equals(indexBefore)).toBe(true);

    const reopened = new CollectorDatabase(path.join(root, 'collector.db'));
    expect(reopened.getMeta('bound_account_name')).toBe('ACCOUNT_A');
    expect(reopened.getMeta('last_scan_at')).toBeNull();
    expect(reopened.getSystemOrderAllocation('50000000000000000001')?.system_order_number).toBe(20);
    expect(reopened.maxSystemOrderNumber()).toBe(20);
    expect(reopened.getProcessedOrder('50000000000000009999')?.handled_status).toBe('LEGACY_IMPORTED');
    reopened.close();
    expect(() => resetCollectorData(root, root)).not.toThrow();
  });
});
