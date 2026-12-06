import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { CollectorDatabase } from '../../src/database.js';
import { ensureCollectorDirs } from '../../src/storage.js';
import {
  parseSystemOrderFolderName,
  SystemOrderOutput
} from '../../src/system-order-output.js';

interface Fixture {
  root: string;
  systemRoot: string;
  database: CollectorDatabase;
  output: SystemOrderOutput;
  config: ReturnType<typeof loadConfig>;
}

const roots: string[] = [];

function makeFixture(): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'system-order-output-'));
  roots.push(root);
  const systemRoot = path.join(root, 'user-orders', '系统订单');
  const config = loadConfig({
    COLLECTOR_DATA_ROOT: path.join(root, 'collector'),
    SYSTEM_ORDER_ROOT: systemRoot,
    COLLECTOR_HEADLESS: '1'
  });
  ensureCollectorDirs(config.paths);
  const database = new CollectorDatabase(config.paths.db);
  return { root, systemRoot, database, output: new SystemOrderOutput(config, database), config };
}

function writeIndex(
  collectorRoot: string,
  lastAllocatedNumber: number,
  allocations: Record<string, {
    systemOrderNumber: number;
    folderName: string;
    allocatedAt: string;
    completionStatus: string;
    fingerprint: string;
  }> = {}
): void {
  fs.mkdirSync(collectorRoot, { recursive: true });
  fs.writeFileSync(path.join(collectorRoot, '.jc-system-order-index.json'), JSON.stringify({
    schemaVersion: 1,
    lastAllocatedNumber,
    updatedAt: new Date().toISOString(),
    allocations
  }));
}

async function createBundle(fixture: Fixture, orderNumber: string, products = 1): Promise<string> {
  const directory = path.join(fixture.config.paths.staging, orderNumber);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, `${orderNumber}.pdf`), '%PDF-1.4\nvalid test pdf\n%%EOF');
  for (let ordinal = 1; ordinal <= products; ordinal += 1) {
    const bytes = await sharp({
      create: { width: 32, height: 32, channels: 3, background: { r: ordinal, g: 20, b: 30 } }
    }).png().toBuffer();
    fs.writeFileSync(path.join(directory, `${ordinal}.png`), bytes);
  }
  return directory;
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('permanent numbered system order output', () => {
  it('accepts only non-zero, non-padded exact folder names', () => {
    expect(parseSystemOrderFolderName('系统订单 1')).toBe(1);
    expect(parseSystemOrderFolderName('系统订单 20')).toBe(20);
    for (const name of [
      '系统订单', '系统订单 01', '系统订单 001', '系统订单 0',
      '系统订单 2 副本', '我的系统订单 20', '系统订单20', '系统订单 abc'
    ]) {
      expect(parseSystemOrderFolderName(name)).toBeNull();
    }
  });

  it('starts at 1 and does not derive the permanent sequence from bare output folders', () => {
    const fixture = makeFixture();
    expect(fixture.output.audit()).toMatchObject({ exists: false, nextNumber: 1 });
    fs.mkdirSync(path.join(fixture.systemRoot, '系统订单 1'), { recursive: true });
    fs.mkdirSync(path.join(fixture.systemRoot, '系统订单 7'), { recursive: true });
    fs.mkdirSync(path.join(fixture.systemRoot, '系统订单 20'), { recursive: true });
    expect(fixture.output.audit()).toMatchObject({
      compliantFolderCount: 3,
      maximumFolderNumber: 20,
      nextNumber: 1
    });
    fixture.database.close();
  });

  it('ignores abnormal names, warns, and never treats padded names as allocated', () => {
    const fixture = makeFixture();
    for (const name of ['系统订单 01', '系统订单 001', '系统订单 abc', '系统订单 2 副本']) {
      fs.mkdirSync(path.join(fixture.systemRoot, name), { recursive: true });
    }
    const audit = fixture.output.audit();
    expect(audit.nextNumber).toBe(1);
    expect(audit.warnings).toHaveLength(4);
    fixture.database.close();
  });

  it('uses the index after all numbered folders are moved away', () => {
    const fixture = makeFixture();
    writeIndex(fixture.config.dataRoot, 20);
    expect(fixture.output.audit().nextNumber).toBe(21);
    fixture.database.close();
  });

  it('uses the DB mirror when the directory is empty', () => {
    const fixture = makeFixture();
    fixture.database.saveSystemOrderAllocation({
      order_number: '50000000000000000020',
      system_order_number: 20,
      folder_name: '系统订单 20',
      allocated_at: new Date().toISOString(),
      completion_status: 'PUBLISHED',
      fingerprint: 'same'
    });
    expect(fixture.output.audit().nextNumber).toBe(21);
    fixture.database.close();
  });

  it('keeps the private high-water mark when an unclaimed higher folder name exists', () => {
    const fixture = makeFixture();
    writeIndex(fixture.config.dataRoot, 20);
    fs.mkdirSync(path.join(fixture.systemRoot, '系统订单 25'), { recursive: true });
    expect(fixture.output.audit().nextNumber).toBe(21);
    fixture.database.close();
  });

  it('publishes only a PDF and contiguous numeric images, then persists both mirrors', async () => {
    const fixture = makeFixture();
    const order = '50000000000000000001';
    await createBundle(fixture, order, 3);
    const published = await fixture.output.publish({
      orderNumber: order,
      fingerprint: 'fingerprint-a',
      runId: 'run-a',
      expectedProducts: 3
    });
    expect(published).toMatchObject({ systemOrderNumber: 1, folderName: '系统订单 1', reused: false });
    expect(fs.readdirSync(published.folderPath).sort()).toEqual(
      [`${order}.pdf`, '1.png', '2.png', '3.png'].sort()
    );
    expect(fs.existsSync(path.join(published.folderPath, 'manifest.json'))).toBe(false);
    expect(fs.existsSync(path.join(fixture.config.paths.staging, order))).toBe(false);
    expect(fixture.database.getSystemOrderAllocation(order)?.system_order_number).toBe(1);
    const index = JSON.parse(fs.readFileSync(
      fixture.config.systemOrderIndexPath, 'utf8'
    ));
    expect(index.lastAllocatedNumber).toBe(1);
    expect(index.allocations[order].systemOrderNumber).toBe(1);
    fixture.database.close();
  });

  it('does not consume a number when PDF or image shape is incomplete', async () => {
    const fixture = makeFixture();
    const order = '50000000000000000001';
    const directory = path.join(fixture.config.paths.staging, order);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, `${order}.pdf`), '%PDF-1.4\n%%EOF');
    await expect(fixture.output.publish({
      orderNumber: order,
      fingerprint: 'fingerprint-a',
      runId: 'run-a',
      expectedProducts: 1
    })).rejects.toThrow('SYSTEM_ORDER_FOLDER_SHAPE_INVALID');
    expect(fixture.output.audit().nextNumber).toBe(1);
    expect(fixture.database.maxSystemOrderNumber()).toBe(0);
    fixture.database.close();
  });

  it('reuses the same allocation and reports a moved folder instead of allocating again', async () => {
    const fixture = makeFixture();
    const order = '50000000000000000001';
    await createBundle(fixture, order);
    const first = await fixture.output.publish({
      orderNumber: order,
      fingerprint: 'same',
      runId: 'run-a',
      expectedProducts: 1
    });
    fs.renameSync(first.folderPath, path.join(fixture.root, 'moved-by-user'));
    expect(fixture.output.findExisting(order, 'same')).toMatchObject({
      systemOrderNumber: 1,
      movedOrMissing: true
    });
    expect(fixture.output.audit().nextNumber).toBe(2);
    fixture.database.close();
  });

  it('keeps the original number but blocks a changed fingerprint', async () => {
    const fixture = makeFixture();
    const order = '50000000000000000001';
    await createBundle(fixture, order);
    await fixture.output.publish({
      orderNumber: order,
      fingerprint: 'first',
      runId: 'run-a',
      expectedProducts: 1
    });
    expect(() => fixture.output.findExisting(order, 'changed')).toThrow('ORDER_CHANGED');
    expect(fixture.output.audit().nextNumber).toBe(2);
    fixture.database.close();
  });

  it('blocks an index/folder claim conflict without overwriting either order', async () => {
    const fixture = makeFixture();
    const firstOrder = '50000000000000000001';
    const otherOrder = '50000000000000000002';
    writeIndex(fixture.config.dataRoot, 1, {
      [firstOrder]: {
        systemOrderNumber: 1,
        folderName: '系统订单 1',
        allocatedAt: new Date().toISOString(),
        completionStatus: 'PUBLISHED',
        fingerprint: 'first'
      }
    });
    const conflicting = path.join(fixture.systemRoot, '系统订单 1');
    fs.mkdirSync(conflicting, { recursive: true });
    fs.writeFileSync(path.join(conflicting, `${otherOrder}.pdf`), '%PDF-1.4\n%%EOF');
    const image = await sharp({ create: {
      width: 16, height: 16, channels: 3, background: { r: 1, g: 2, b: 3 }
    } }).png().toBuffer();
    fs.writeFileSync(path.join(conflicting, '1.png'), image);
    expect(() => fixture.output.audit()).toThrow('SYSTEM_ORDER_ALLOCATION_CONFLICT');
    fixture.database.close();
  });

  it('recovers a valid pending directory before allocating the next number', async () => {
    const fixture = makeFixture();
    const pendingOrder = '50000000000000000004';
    const pending = await createBundle(fixture, pendingOrder);
    fs.mkdirSync(fixture.systemRoot, { recursive: true });
    fs.renameSync(pending, path.join(fixture.systemRoot, '.系统订单 4.pending-crash'));
    const nextOrder = '50000000000000000005';
    await createBundle(fixture, nextOrder);
    const published = await fixture.output.publish({
      orderNumber: nextOrder,
      fingerprint: 'next',
      runId: 'run-next',
      expectedProducts: 1
    });
    expect(fs.existsSync(path.join(fixture.systemRoot, '系统订单 4'))).toBe(true);
    expect(published.systemOrderNumber).toBe(5);
    fixture.database.close();
  });

  it('uses one sequence lock so concurrent publishers cannot allocate the same number', async () => {
    const fixture = makeFixture();
    const firstOrder = '50000000000000000001';
    const secondOrder = '50000000000000000002';
    await createBundle(fixture, firstOrder);
    await createBundle(fixture, secondOrder);
    const results = await Promise.allSettled([
      fixture.output.publish({
        orderNumber: firstOrder,
        fingerprint: 'first',
        runId: 'run-first',
        expectedProducts: 1
      }),
      fixture.output.publish({
        orderNumber: secondOrder,
        fingerprint: 'second',
        runId: 'run-second',
        expectedProducts: 1
      })
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(String((results.find((result) => result.status === 'rejected') as PromiseRejectedResult).reason))
      .toContain('SYSTEM_ORDER_SEQUENCE_LOCKED');
    const retry = await fixture.output.publish({
      orderNumber: secondOrder,
      fingerprint: 'second',
      runId: 'run-second-retry',
      expectedProducts: 1
    });
    expect(retry.systemOrderNumber).toBe(2);
    fixture.database.close();
  });

  it('reports a corrupt private index and blocks every new allocation without resetting to 1', async () => {
    const fixture = makeFixture();
    fs.writeFileSync(fixture.config.systemOrderIndexPath, '{broken');
    fixture.database.saveSystemOrderAllocation({
      order_number: '50000000000000000020',
      system_order_number: 20,
      folder_name: '系统订单 20',
      allocated_at: new Date().toISOString(),
      completion_status: 'PUBLISHED',
      fingerprint: 'old'
    });
    expect(fixture.output.audit()).toMatchObject({ nextNumber: 21, indexHealthy: false });
    const blockedOrder = '50000000000000000021';
    await createBundle(fixture, blockedOrder);
    await expect(fixture.output.publish({
      orderNumber: blockedOrder,
      fingerprint: 'new',
      runId: 'run-blocked',
      expectedProducts: 1
    })).rejects.toThrow('SYSTEM_ORDER_INDEX_INVALID');
    fixture.database.close();

    const unsafe = makeFixture();
    fs.writeFileSync(unsafe.config.systemOrderIndexPath, '{broken');
    const order = '50000000000000000001';
    await createBundle(unsafe, order);
    await expect(unsafe.output.publish({
      orderNumber: order,
      fingerprint: 'new',
      runId: 'run-a',
      expectedProducts: 1
    })).rejects.toThrow('SYSTEM_ORDER_INDEX_INVALID');
    expect(fs.existsSync(path.join(unsafe.systemRoot, '系统订单 1'))).toBe(false);
    unsafe.database.close();
  });
});
