import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SystemOrderAllocation } from '../../src/database.js';
import {
  legacySystemOrderIndexPath,
  prepareSystemOrderIndexStorage,
  privateSystemOrderIndexPath,
  readSystemOrderIndex,
  SYSTEM_ORDER_INDEX_FILENAME,
  systemOrderIndexBytes,
  writeSystemOrderIndexAtomically
} from '../../src/system-order-index.js';

const roots: string[] = [];

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'system-order-index-'));
  roots.push(root);
  const collectorRoot = path.join(root, 'collector');
  const systemOrderRoot = path.join(root, 'output');
  fs.mkdirSync(collectorRoot, { recursive: true });
  fs.mkdirSync(systemOrderRoot, { recursive: true });
  const allocations: SystemOrderAllocation[] = [{
    order_number: '50000000000000000001',
    system_order_number: 20,
    folder_name: '系统订单 20',
    allocated_at: '2026-07-23T12:00:00.000Z',
    completion_status: 'PUBLISHED',
    fingerprint: 'fingerprint-20'
  }];
  const index = {
    schemaVersion: 1 as const,
    lastAllocatedNumber: 20,
    updatedAt: '2026-07-23T12:00:00.000Z',
    allocations: {
      '50000000000000000001': {
        systemOrderNumber: 20,
        folderName: '系统订单 20',
        allocatedAt: '2026-07-23T12:00:00.000Z',
        completionStatus: 'PUBLISHED',
        fingerprint: 'fingerprint-20'
      }
    }
  };
  return {
    root,
    collectorRoot,
    systemOrderRoot,
    allocations,
    index,
    bytes: systemOrderIndexBytes(index),
    privatePath: privateSystemOrderIndexPath(collectorRoot),
    legacyPath: legacySystemOrderIndexPath(systemOrderRoot)
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('private system-order index storage', () => {
  it('uses the real legacy filename at one private direct-child path', () => {
    const value = fixture();
    expect(SYSTEM_ORDER_INDEX_FILENAME).toBe('.jc-system-order-index.json');
    expect(value.legacyPath).toBe(path.join(value.systemOrderRoot, SYSTEM_ORDER_INDEX_FILENAME));
    expect(value.privatePath).toBe(path.join(value.collectorRoot, SYSTEM_ORDER_INDEX_FILENAME));
    expect(() => privateSystemOrderIndexPath('relative-root')).toThrow('SYSTEM_ORDER_INDEX_PATH_UNSAFE');
    expect(() => privateSystemOrderIndexPath('\\\\server\\share')).toThrow('SYSTEM_ORDER_INDEX_PATH_UNSAFE');
  });

  it('atomically migrates exact bytes, verifies SHA and keeps a private backup', () => {
    const value = fixture();
    fs.writeFileSync(value.legacyPath, value.bytes);
    const result = prepareSystemOrderIndexStorage({
      collectorRoot: value.collectorRoot,
      systemOrderRoot: value.systemOrderRoot,
      databaseAllocations: value.allocations
    }, {
      now: () => new Date('2026-07-26T12:00:00.000Z')
    });
    expect(result).toMatchObject({
      status: 'MIGRATED',
      privatePath: value.privatePath,
      legacyPath: value.legacyPath,
      lastAllocatedNumber: 20,
      allocationCount: 1
    });
    expect(result.backupPath).toContain(path.join(value.collectorRoot, 'backups'));
    expect(fs.readFileSync(value.privatePath).equals(value.bytes)).toBe(true);
    expect(fs.readFileSync(result.backupPath!).equals(value.bytes)).toBe(true);
    expect(fs.existsSync(value.legacyPath)).toBe(false);
    expect(readSystemOrderIndex(value.privatePath).sha256).toBe(result.sha256);
  });

  it('uses a valid private index without recreating anything in the output root', () => {
    const value = fixture();
    fs.writeFileSync(value.privatePath, value.bytes);
    const result = prepareSystemOrderIndexStorage({
      collectorRoot: value.collectorRoot,
      systemOrderRoot: value.systemOrderRoot,
      databaseAllocations: value.allocations
    });
    expect(result.status).toBe('PRIVATE_ONLY');
    expect(fs.existsSync(value.legacyPath)).toBe(false);
    expect(fs.readdirSync(value.systemOrderRoot)).toEqual([]);
  });

  it('removes a byte-identical redundant legacy index only after a verified backup', () => {
    const value = fixture();
    fs.writeFileSync(value.privatePath, value.bytes);
    fs.writeFileSync(value.legacyPath, value.bytes);
    const result = prepareSystemOrderIndexStorage({
      collectorRoot: value.collectorRoot,
      systemOrderRoot: value.systemOrderRoot,
      databaseAllocations: value.allocations
    });
    expect(result.status).toBe('REDUNDANT_LEGACY_REMOVED');
    expect(fs.existsSync(value.privatePath)).toBe(true);
    expect(fs.existsSync(value.legacyPath)).toBe(false);
    expect(fs.readFileSync(result.backupPath!).equals(value.bytes)).toBe(true);
  });

  it('blocks different indexes and database conflicts without deleting either source', () => {
    const value = fixture();
    fs.writeFileSync(value.privatePath, value.bytes);
    fs.writeFileSync(value.legacyPath, systemOrderIndexBytes({
      ...value.index,
      lastAllocatedNumber: 21
    }));
    expect(() => prepareSystemOrderIndexStorage({
      collectorRoot: value.collectorRoot,
      systemOrderRoot: value.systemOrderRoot,
      databaseAllocations: value.allocations
    })).toThrow('SYSTEM_ORDER_INDEX_CONFLICT');
    expect(fs.existsSync(value.privatePath)).toBe(true);
    expect(fs.existsSync(value.legacyPath)).toBe(true);

    fs.unlinkSync(value.privatePath);
    fs.writeFileSync(value.legacyPath, value.bytes);
    expect(() => prepareSystemOrderIndexStorage({
      collectorRoot: value.collectorRoot,
      systemOrderRoot: value.systemOrderRoot,
      databaseAllocations: [{
        ...value.allocations[0]!,
        system_order_number: 19,
        folder_name: '系统订单 19'
      }]
    })).toThrow('SYSTEM_ORDER_INDEX_DATABASE_CONFLICT');
    expect(fs.existsSync(value.legacyPath)).toBe(true);
  });

  it('keeps the old index when private writing or verification fails', () => {
    const value = fixture();
    fs.writeFileSync(value.legacyPath, value.bytes);
    expect(() => prepareSystemOrderIndexStorage({
      collectorRoot: value.collectorRoot,
      systemOrderRoot: value.systemOrderRoot,
      databaseAllocations: value.allocations
    }, {
      writeAtomically: (target, bytes) => {
        if (target === value.privatePath) throw new Error('WRITE_FAILED');
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, bytes);
      }
    })).toThrow('WRITE_FAILED');
    expect(fs.existsSync(value.legacyPath)).toBe(true);
    expect(fs.existsSync(value.privatePath)).toBe(false);

    expect(() => prepareSystemOrderIndexStorage({
      collectorRoot: value.collectorRoot,
      systemOrderRoot: value.systemOrderRoot,
      databaseAllocations: value.allocations
    }, {
      writeAtomically: (target, bytes) => {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, target === value.privatePath ? Buffer.from('{broken') : bytes);
      }
    })).toThrow('SYSTEM_ORDER_INDEX_MIGRATION_VERIFICATION_FAILED');
    expect(fs.existsSync(value.legacyPath)).toBe(true);
    expect(fs.existsSync(value.privatePath)).toBe(false);
  });

  it('cleans temporary files and leaves no target when fsync or rename fails', () => {
    const value = fixture();
    const target = path.join(value.collectorRoot, 'fsync-test.json');
    vi.spyOn(fs, 'fsyncSync').mockImplementation(() => {
      throw new Error('FSYNC_FAILED');
    });
    expect(() => writeSystemOrderIndexAtomically(target, value.bytes)).toThrow('FSYNC_FAILED');
    expect(fs.existsSync(target)).toBe(false);
    expect(fs.readdirSync(value.collectorRoot).some((name) => name.endsWith('.tmp'))).toBe(false);
    vi.restoreAllMocks();

    vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw new Error('RENAME_FAILED');
    });
    expect(() => writeSystemOrderIndexAtomically(target, value.bytes)).toThrow('RENAME_FAILED');
    expect(fs.existsSync(target)).toBe(false);
    expect(fs.readdirSync(value.collectorRoot).some((name) => name.endsWith('.tmp'))).toBe(false);
  });

  it('recovers a missing index from the allocation mirror and never uses the output maximum', () => {
    const value = fixture();
    fs.mkdirSync(path.join(value.systemOrderRoot, '系统订单 999'));
    const result = prepareSystemOrderIndexStorage({
      collectorRoot: value.collectorRoot,
      systemOrderRoot: value.systemOrderRoot,
      databaseAllocations: value.allocations
    });
    expect(result).toMatchObject({
      status: 'RECOVERED_FROM_DATABASE',
      lastAllocatedNumber: 20
    });
    expect(readSystemOrderIndex(value.privatePath).index?.lastAllocatedNumber).toBe(20);
    expect(fs.existsSync(value.legacyPath)).toBe(false);
  });

  it('does not initialize a completely empty Collector and blocks pending or sequence-lock migration', () => {
    const empty = fixture();
    const result = prepareSystemOrderIndexStorage({
      collectorRoot: empty.collectorRoot,
      systemOrderRoot: empty.systemOrderRoot,
      databaseAllocations: []
    });
    expect(result.status).toBe('EMPTY');
    expect(fs.existsSync(empty.privatePath)).toBe(false);

    const pending = fixture();
    fs.writeFileSync(pending.legacyPath, pending.bytes);
    fs.mkdirSync(path.join(pending.systemOrderRoot, '.系统订单 21.pending-run'));
    expect(() => prepareSystemOrderIndexStorage({
      collectorRoot: pending.collectorRoot,
      systemOrderRoot: pending.systemOrderRoot,
      databaseAllocations: pending.allocations
    })).toThrow('SYSTEM_ORDER_INDEX_MIGRATION_BLOCKED');
    expect(fs.existsSync(pending.legacyPath)).toBe(true);
  });
});
