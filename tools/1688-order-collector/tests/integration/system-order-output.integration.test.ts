import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { CollectorDatabase } from '../../src/database.js';
import { resetCollectorData } from '../../src/reset-data.js';
import { resetCollectorToZero, ZERO_RESET_PHRASE } from '../../src/reset-zero.js';
import { ensureCollectorDirs, stagingImportShape } from '../../src/storage.js';
import { SystemOrderOutput } from '../../src/system-order-output.js';

interface Fixture {
  root: string;
  dataRoot: string;
  systemRoot: string;
  database: CollectorDatabase;
  output: SystemOrderOutput;
  config: ReturnType<typeof loadConfig>;
}

const fixtures: Fixture[] = [];

function fixture(): Fixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'system-order-integration-'));
  const dataRoot = path.join(root, 'collector-data');
  const systemRoot = path.join(root, 'numbered-output');
  const config = loadConfig({
    COLLECTOR_DATA_ROOT: dataRoot,
    SYSTEM_ORDER_ROOT: systemRoot,
    COLLECTOR_HEADLESS: '1'
  });
  ensureCollectorDirs(config.paths);
  const database = new CollectorDatabase(config.paths.db);
  const value = { root, dataRoot, systemRoot, database, output: new SystemOrderOutput(config, database), config };
  fixtures.push(value);
  return value;
}

async function bundle(value: Fixture, orderNumber: string, products = 1): Promise<void> {
  const directory = path.join(value.config.paths.staging, orderNumber);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, `${orderNumber}.pdf`), '%PDF-1.4\nintegration\n%%EOF');
  for (let ordinal = 1; ordinal <= products; ordinal += 1) {
    const image = await sharp({ create: {
      width: 24,
      height: 24,
      channels: 3,
      background: { r: ordinal * 10, g: 30, b: 40 }
    } }).jpeg().toBuffer();
    fs.writeFileSync(path.join(directory, `${ordinal}.jpg`), image);
  }
}

async function publish(value: Fixture, orderNumber: string, runId: string, products = 1) {
  await bundle(value, orderNumber, products);
  return await value.output.publish({
    orderNumber,
    fingerprint: `fingerprint-${orderNumber}`,
    runId,
    expectedProducts: products
  });
}

afterEach(() => {
  for (const value of fixtures.splice(0)) {
    value.database.close();
    fs.rmSync(value.root, { recursive: true, force: true });
  }
});

describe('numbered system order integration', () => {
  it('increments permanently across moved folders and an operational reset', async () => {
    const value = fixture();
    const first = await publish(value, '50000000000000000001', 'run-1', 2);
    const second = await publish(value, '50000000000000000002', 'run-2');
    const third = await publish(value, '50000000000000000003', 'run-3');
    expect([first.folderName, second.folderName, third.folderName]).toEqual([
      '系统订单 1', '系统订单 2', '系统订单 3'
    ]);
    for (const published of [first, second, third]) {
      expect(stagingImportShape(published.folderPath).valid).toBe(true);
      expect(fs.readdirSync(published.folderPath).some((name) => name.includes('manifest'))).toBe(false);
    }

    const moved = path.join(value.root, 'moved-away');
    fs.mkdirSync(moved);
    for (const published of [first, second, third]) {
      fs.renameSync(published.folderPath, path.join(moved, published.folderName));
    }
    const fourth = await publish(value, '50000000000000000004', 'run-4');
    expect(fourth.folderName).toBe('系统订单 4');

    resetCollectorData(value.dataRoot, value.dataRoot);
    expect(value.database.listOrders()).toHaveLength(0);
    expect(value.database.listSystemOrderAllocations()).toHaveLength(4);
    const fifth = await publish(value, '50000000000000000005', 'run-5');
    expect(fifth.folderName).toBe('系统订单 5');
    expect(value.output.audit().nextNumber).toBe(6);
  });

  it('does not consume 6 for a failed bundle and reuses an existing order allocation', async () => {
    const value = fixture();
    for (let number = 1; number <= 5; number += 1) {
      await publish(value, `5000000000000000000${number}`, `run-${number}`);
    }
    const failedOrder = '50000000000000000006';
    const invalid = path.join(value.config.paths.staging, failedOrder);
    fs.mkdirSync(invalid, { recursive: true });
    fs.writeFileSync(path.join(invalid, `${failedOrder}.pdf`), '%PDF-1.4\n%%EOF');
    await expect(value.output.publish({
      orderNumber: failedOrder,
      fingerprint: 'failed',
      runId: 'run-failed',
      expectedProducts: 1
    })).rejects.toThrow('SYSTEM_ORDER_FOLDER_SHAPE_INVALID');
    expect(value.output.audit().nextNumber).toBe(6);

    fs.rmSync(invalid, { recursive: true });
    const sixth = await publish(value, failedOrder, 'run-6');
    expect(sixth.folderName).toBe('系统订单 6');
    expect(value.output.findExisting('50000000000000000001', 'fingerprint-50000000000000000001'))
      .toMatchObject({ systemOrderNumber: 1, reused: true });
    expect(value.output.audit().nextNumber).toBe(7);
  });

  it('recovers the maximum from a published folder created before mirrors were written', async () => {
    const value = fixture();
    const recoveredOrder = '50000000000000000020';
    await bundle(value, recoveredOrder);
    fs.mkdirSync(value.systemRoot, { recursive: true });
    fs.renameSync(
      path.join(value.config.paths.staging, recoveredOrder),
      path.join(value.systemRoot, '系统订单 20')
    );
    const next = await publish(value, '50000000000000000021', 'run-21');
    expect(next.folderName).toBe('系统订单 21');
    expect(value.database.getSystemOrderAllocation(recoveredOrder)?.system_order_number).toBe(20);
    expect(value.output.audit().nextNumber).toBe(22);
  });

  it('migrates 1-20 privately, survives an empty output root and normal reset, then zero-resets to 1', async () => {
    const value = fixture();
    const allocations: Record<string, {
      systemOrderNumber: number;
      folderName: string;
      allocatedAt: string;
      completionStatus: string;
      fingerprint: string;
    }> = {};
    fs.mkdirSync(value.systemRoot, { recursive: true });
    for (let number = 1; number <= 20; number += 1) {
      const orderNumber = `500000000000000000${String(number).padStart(2, '0')}`;
      const allocatedAt = `2026-07-23T12:${String(number).padStart(2, '0')}:00.000Z`;
      const allocation = {
        order_number: orderNumber,
        system_order_number: number,
        folder_name: `系统订单 ${number}`,
        allocated_at: allocatedAt,
        completion_status: 'PUBLISHED',
        fingerprint: `fingerprint-${number}`
      };
      value.database.saveSystemOrderAllocation(allocation);
      allocations[orderNumber] = {
        systemOrderNumber: number,
        folderName: allocation.folder_name,
        allocatedAt,
        completionStatus: 'PUBLISHED',
        fingerprint: allocation.fingerprint
      };
      fs.mkdirSync(path.join(value.systemRoot, allocation.folder_name));
    }
    const legacyIndex = path.join(value.systemRoot, '.jc-system-order-index.json');
    fs.writeFileSync(legacyIndex, `${JSON.stringify({
      schemaVersion: 1,
      lastAllocatedNumber: 20,
      updatedAt: '2026-07-23T12:20:00.000Z',
      allocations
    }, null, 2)}\n`);

    value.output = new SystemOrderOutput(value.config, value.database);
    expect(value.output.indexMigration.status).toBe('MIGRATED');
    expect(value.output.audit()).toMatchObject({
      nextNumber: 21,
      allocatedCount: 20,
      indexStorage: 'COLLECTOR_PRIVATE_DATA',
      legacyIndexExists: false
    });
    expect(fs.existsSync(value.config.systemOrderIndexPath)).toBe(true);
    expect(fs.existsSync(legacyIndex)).toBe(false);

    const moved = path.join(value.root, 'moved-for-import');
    fs.mkdirSync(moved);
    for (let number = 1; number <= 20; number += 1) {
      fs.renameSync(
        path.join(value.systemRoot, `系统订单 ${number}`),
        path.join(moved, `系统订单 ${number}`)
      );
    }
    expect(fs.readdirSync(value.systemRoot)).toEqual([]);
    const twentyFirst = await publish(value, '50000000000000000021', 'run-21');
    expect(twentyFirst.folderName).toBe('系统订单 21');

    value.database.close();
    resetCollectorData(value.dataRoot, value.dataRoot);
    value.database = new CollectorDatabase(value.config.paths.db);
    value.output = new SystemOrderOutput(value.config, value.database);
    const twentySecond = await publish(value, '50000000000000000022', 'run-22');
    expect(twentySecond.folderName).toBe('系统订单 22');
    expect(value.output.audit().nextNumber).toBe(23);

    value.database.close();
    resetCollectorToZero({
      collectorRoot: value.dataRoot,
      expectedCollectorRoot: value.dataRoot,
      systemOrderRoot: value.systemRoot,
      expectedSystemOrderRoot: value.systemRoot,
      confirmation: ZERO_RESET_PHRASE
    });
    expect(fs.existsSync(value.config.systemOrderIndexPath)).toBe(false);
    expect(fs.existsSync(legacyIndex)).toBe(false);
    expect(fs.readdirSync(value.systemRoot)).toEqual([]);

    value.database = new CollectorDatabase(value.config.paths.db);
    value.output = new SystemOrderOutput(value.config, value.database);
    const resetFirst = await publish(value, '50000000000000000999', 'run-reset');
    expect(resetFirst.folderName).toBe('系统订单 1');
  });
});
