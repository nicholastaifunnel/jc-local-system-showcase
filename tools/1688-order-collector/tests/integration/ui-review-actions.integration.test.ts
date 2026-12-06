import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DirectoryActionError } from '../../src/directory-actions.js';
import { startCollectorServer } from '../../src/server.js';

const ORDERS = {
  published: '5125049280240006438',
  moved: '5125623159037006438',
  staging: '5126062896894097639',
  failure: '5125799954520006438',
  missing: '5125621215508015620'
} as const;

function sha256(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

async function availablePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('TEST_PORT_NOT_AVAILABLE');
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
}

describe('collector UI directory action routes', () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-ui-directory-'));
  const systemOrderRoot = path.join(dataRoot, 'system-orders');
  const previous = new Map<string, string | undefined>();
  const launches: string[] = [];
  let failNextLaunch = false;
  let baseUrl = '';
  let fixture: Awaited<ReturnType<typeof startCollectorServer>>;
  let databaseHashAfterSetup = '';

  beforeAll(async () => {
    const port = await availablePort();
    const env = {
      '1688_COLLECTOR_PORT': String(port),
      COLLECTOR_DATA_ROOT: dataRoot,
      SYSTEM_ORDER_ROOT: systemOrderRoot,
      COLLECTOR_1688_BASE_URL: 'http://127.0.0.1:3868',
      COLLECTOR_HEADLESS: '1',
      COLLECTOR_DISABLE_SHELL_OPEN: '1',
      COLLECTOR_TEST_MODE: '1',
      COLLECTOR_BUILD_COMMIT: 'ui-directory-test'
    };
    for (const [key, value] of Object.entries(env)) {
      previous.set(key, process.env[key]);
      process.env[key] = value;
    }
    fs.mkdirSync(systemOrderRoot, { recursive: true });
    fixture = await startCollectorServer({
      directoryLauncher: async (target) => {
        if (failNextLaunch) {
          failNextLaunch = false;
          throw new DirectoryActionError(
            'WINDOWS_EXPLORER_START_FAILED',
            '无法打开Windows文件资源管理器，请稍后重试。'
          );
        }
        launches.push(target);
      }
    });
    baseUrl = `http://127.0.0.1:${port}`;
    for (const [index, orderNumber] of Object.values(ORDERS).entries()) {
      fixture.database.upsertSummary({
        orderNumber,
        orderTime: `2026-07-24 ${String(9 + index).padStart(2, '0')}:00:00`,
        rawStatus: '待收货',
        normalizedStatus: 'READY_TO_COLLECT',
        detailUrl: `http://127.0.0.1:3868/order/detail?order_id=${orderNumber}`
      });
    }
    fixture.database.saveSystemOrderAllocation({
      order_number: ORDERS.published,
      system_order_number: 7,
      folder_name: '系统订单 7',
      allocated_at: '2026-07-24T09:00:00.000Z',
      completion_status: 'COLLECTED_COMPLETE',
      fingerprint: 'published-fingerprint'
    });
    fixture.database.saveSystemOrderAllocation({
      order_number: ORDERS.moved,
      system_order_number: 8,
      folder_name: '系统订单 8',
      allocated_at: '2026-07-24T10:00:00.000Z',
      completion_status: 'COLLECTED_COMPLETE',
      fingerprint: 'moved-fingerprint'
    });
    const published = path.join(systemOrderRoot, '系统订单 7');
    const staging = path.join(dataRoot, 'staging', ORDERS.staging);
    const failure = path.join(dataRoot, 'failures', ORDERS.failure);
    fs.mkdirSync(published, { recursive: true });
    fs.mkdirSync(staging, { recursive: true });
    fs.mkdirSync(failure, { recursive: true });
    fs.writeFileSync(path.join(published, `${ORDERS.published}.pdf`), 'verified-pdf');
    fs.writeFileSync(path.join(staging, '1.jpg'), 'verified-image');
    fs.writeFileSync(path.join(failure, 'error.txt'), 'failure evidence');
    databaseHashAfterSetup = sha256(path.join(dataRoot, 'collector.db'));
  });

  afterAll(async () => {
    await fixture.close();
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  async function post(route: string, body: Record<string, unknown> = {}): Promise<Response> {
    return await fetch(`${baseUrl}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
  }

  async function action(orderNumber: string): Promise<Response> {
    return await post('/api/order/action', {
      action: 'open-folder',
      orderNumber
    });
  }

  it('serves one root action and an order action that submits only the order identity', async () => {
    const html = await fetch(baseUrl).then((response) => response.text());
    expect(html.match(/<button type="button" data-action="open-system-orders"/g)).toHaveLength(2);
    expect(html).toContain('data-order-action="open-folder"');
    expect(html).toContain('>打开系统文件夹</button>');
    expect(html).toContain("post('/api/order/action',{action:orderAction,orderNumber:order");
    expect(html).not.toContain('window.open("file://');
  });

  it('opens only the fixed root and ignores a client-supplied path', async () => {
    const response = await post('/api/open-system-orders', {
      path: 'C:\\Windows\\System32',
      runState: 'LOGIN_REQUIRED'
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      opened: 'SYSTEM_ORDER_ROOT',
      message: '已打开系统订单文件夹。'
    });
    expect(launches.at(-1)).toBe(fs.realpathSync.native(systemOrderRoot));
  });

  it('opens published, staging and failure directories and falls back for a moved allocation', async () => {
    const cases = [
      {
        order: ORDERS.published,
        opened: 'SYSTEM_ORDER_DIRECTORY',
        target: path.join(systemOrderRoot, '系统订单 7')
      },
      {
        order: ORDERS.staging,
        opened: 'STAGING_DIRECTORY',
        target: path.join(dataRoot, 'staging', ORDERS.staging)
      },
      {
        order: ORDERS.failure,
        opened: 'FAILURE_DIRECTORY',
        target: path.join(dataRoot, 'failures', ORDERS.failure)
      }
    ];
    for (const entry of cases) {
      const response = await action(entry.order);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true, opened: entry.opened });
      expect(launches.at(-1)).toBe(fs.realpathSync.native(entry.target));
    }
    const moved = await action(ORDERS.moved);
    expect(moved.status).toBe(200);
    expect(await moved.json()).toEqual({
      ok: true,
      opened: 'SYSTEM_ORDER_ROOT',
      fallbackReason: 'SYSTEM_ORDER_FOLDER_MOVED',
      message: '该订单的系统订单文件夹已经移动，已打开系统订单根目录。'
    });
    expect(launches.at(-1)).toBe(fs.realpathSync.native(systemOrderRoot));
  });

  it('returns a Chinese missing-directory contract without launching or creating anything', async () => {
    const before = launches.length;
    const missingPath = path.join(dataRoot, 'staging', ORDERS.missing);
    const response = await action(ORDERS.missing);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      ok: false,
      code: 'LOCAL_DIRECTORY_NOT_FOUND',
      message: '当前订单没有可打开的本地资料文件夹。'
    });
    expect(launches).toHaveLength(before);
    expect(fs.existsSync(missingPath)).toBe(false);
  });

  it('returns a Chinese Explorer failure and does not silently claim success', async () => {
    const before = launches.length;
    failNextLaunch = true;
    const response = await post('/api/open-system-orders');
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      ok: false,
      code: 'WINDOWS_EXPLORER_START_FAILED',
      message: '无法打开Windows文件资源管理器，请稍后重试。'
    });
    expect(launches).toHaveLength(before);
  });

  it('keeps retry blocked unless the existing backend policy allows the exact scope', async () => {
    const response = await post('/api/order/action', {
      action: 'retry-pdf-publish',
      orderNumber: ORDERS.staging
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'ORDER_RETRY_NOT_ALLOWED' });
  });

  it('updates only the temporary Collector database for confirmed ignore and unignore', async () => {
    const ignored = await post('/api/order/action', {
      action: 'ignore',
      orderNumber: ORDERS.missing,
      reason: 'Fake UI integration confirmation'
    });
    expect(ignored.status).toBe(200);
    expect(fixture.database.getOrder(ORDERS.missing)?.manual_ignored).toBe(1);

    const restored = await post('/api/order/action', {
      action: 'unignore',
      orderNumber: ORDERS.missing
    });
    expect(restored.status).toBe(200);
    expect(fixture.database.getOrder(ORDERS.missing)?.manual_ignored).toBe(0);
    databaseHashAfterSetup = sha256(path.join(dataRoot, 'collector.db'));
  });

  it('does not modify the Collector database during any folder action', async () => {
    const before = sha256(path.join(dataRoot, 'collector.db'));
    await post('/api/open-system-orders');
    await action(ORDERS.published);
    await action(ORDERS.moved);
    await action(ORDERS.staging);
    await action(ORDERS.failure);
    await action(ORDERS.missing);
    expect(before).toBe(databaseHashAfterSetup);
    expect(sha256(path.join(dataRoot, 'collector.db'))).toBe(before);
  });

  it('requires manual snapshot confirmation and dispatches exactly the selected review order', async () => {
    fixture.database.db.prepare(`UPDATE orders SET collection_status='REVIEW_REQUIRED',
      last_error='SNAPSHOT_PAGE_STRUCTURE_UNKNOWN', product_line_count=3,
      image_complete_count=2, pdf_status='COMPLETE', manifest_status='COMPLETE'
      WHERE order_number=?`).run(ORDERS.failure);
    // The existing global button intentionally does not include structural review.
    expect(fixture.database.failedOrReview().some(o => o.order_number === ORDERS.failure)).toBe(false);
    const start = vi.spyOn(fixture.collector, 'start').mockReturnValue({ accepted: true, runId: 'synthetic-snapshot-recovery' });
    try {
      const body = { action: 'retry-snapshot-images', orderNumber: ORDERS.failure };
      expect((await post('/api/order/action', body)).status).toBe(400);
      expect(start).not.toHaveBeenCalled();
      expect((await post('/api/order/action', { ...body, confirmSnapshot: 'CONFIRMED' })).status).toBe(200);
      expect(start).toHaveBeenCalledExactlyOnceWith('rescan-order', ORDERS.failure);
      expect((await post('/api/order/action', { ...body, orderNumber: ORDERS.published, confirmSnapshot: 'CONFIRMED' })).status).toBe(400);
      expect(start).toHaveBeenCalledTimes(1);
    } finally { start.mockRestore(); }
  });
});
