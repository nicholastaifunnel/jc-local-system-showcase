import fs from 'node:fs';
import type { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type http from 'node:http';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startFake1688 } from '../../src/fake-server.js';
import { loadConfig } from '../../src/config.js';
import { ensureCollectorDirs, stagingImportShape } from '../../src/storage.js';
import { CollectorDatabase } from '../../src/database.js';
import { OrderCollector } from '../../src/collector.js';
import { CollectorDiagnostics } from '../../src/diagnostics.js';
import { collectorDiagnosticDatabaseSnapshot } from '../../src/print-diagnostics.js';

interface Fixture {
  root: string;
  fake: http.Server;
  fakePort: number;
  collector: OrderCollector;
  db: CollectorDatabase;
}
interface FakeState {
  printButtonClicks: number;
  dangerousClicks: Record<string, number>;
  orderListPages: number[];
  orderListLoads: Array<{ page: number; pageSize: number }>;
  imageRequests: Record<string, number>;
  detailRequests: Record<string, number>;
  pageSizeSelections: number[];
  pageSizesServed: number[];
}
interface ManifestShape {
  productLines: Array<{ finalImageFilename: string | null }>;
  pdfPageCount: number;
  pdfSha256: string;
  collectionStatus: string;
  errorCodes: string[];
}
const fixtures: Fixture[] = [];

async function makeFixture(scenario = ''): Promise<Fixture> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-integration-'));
  const jcDatabasePath = path.join(root, 'jc-local.db');
  const jcDatabase = new Database(jcDatabasePath);
  jcDatabase.exec(
    'CREATE TABLE orders(id INTEGER PRIMARY KEY); CREATE TABLE products(id INTEGER PRIMARY KEY);'
  );
  jcDatabase.close();
  const fake = await startFake1688(0);
  const fakePort = (fake.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${fakePort}`;
  const config = loadConfig({
    COLLECTOR_DATA_ROOT: root,
    COLLECTOR_JC_DATABASE_PATH: jcDatabasePath,
    SYSTEM_ORDER_ROOT: path.join(root, 'system-orders'),
    COLLECTOR_1688_BASE_URL: baseUrl,
    COLLECTOR_ORDER_LIST_URL: `${baseUrl}/order/buyer_order_list.htm${scenario ? `?scenario=${scenario}` : ''}`,
    COLLECTOR_HEADLESS: '1',
    COLLECTOR_DISABLE_SHELL_OPEN: '1',
    COLLECTOR_POLL_INTERVAL_MS: '20',
    COLLECTOR_ORDER_LIST_TIMEOUT_MS: '1000',
    // The budget now covers navigation, initial readiness, retries and fallback together.
    COLLECTOR_PAGE_SIZE_TIMEOUT_MS: '3000',
    COLLECTOR_PAGE_NAVIGATION_TIMEOUT_MS: '1000',
    COLLECTOR_ORDER_DETAIL_TIMEOUT_MS: '1000',
    COLLECTOR_SNAPSHOT_TIMEOUT_MS: '1000',
    COLLECTOR_PRINT_PAGE_TIMEOUT_MS: '1000',
    COLLECTOR_IMAGE_DOWNLOAD_TIMEOUT_MS: '2000'
  });
  ensureCollectorDirs(config.paths);
  const db = new CollectorDatabase(config.paths.db);
  const collector = new OrderCollector(config, db);
  const fixture = { root, fake, fakePort, collector, db };
  fixtures.push(fixture);
  return fixture;
}

async function makeShadowFixture(scenario = ''): Promise<Fixture> {
  const fixture = await makeFixture();
  fixture.collector.config.orderListUrl =
    `http://127.0.0.1:${fixture.fakePort}/app/ctf-page/trade-order-list/buyer-order-list.html${scenario ? `?scenario=${scenario}` : ''}`;
  return fixture;
}

async function login(fixture: Fixture, account = 'ACCOUNT_A'): Promise<void> {
  const { listPage } = await fixture.collector.browser.open();
  await listPage.goto(`http://127.0.0.1:${fixture.fakePort}/fake/login?account=${account}`);
  await listPage.waitForSelector('[data-collector-account]');
  await listPage.goto(fixture.collector.config.orderListUrl);
}

async function waitTerminal(collector: OrderCollector): Promise<string> {
  await expect.poll(() => collector.snapshot().status, { timeout: 30_000, interval: 100 })
    .toMatch(/COMPLETED|FAILED|LOGIN_REQUIRED|PAUSED/);
  return collector.snapshot().status;
}

async function startEventually(collector: OrderCollector, mode: 'one-order' | 'retry-failed'): Promise<void> {
  await expect.poll(() => collector.start(mode).accepted, { timeout: 3_000, interval: 25 }).toBe(true);
}

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    await fixture.collector.shutdown();
    fixture.db.close();
    await new Promise<void>((resolve) => fixture.fake.close(() => resolve()));
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

describe('Fake 1688 integration', () => {
  it('persists at most five stall events per run while checkpoints keep advancing', async () => {
    const fixture = await makeFixture();
    const runId = 'bounded-stall-events';
    fixture.db.startRun(runId, 'scan-only');
    let monotonic = 0;
    const timers = new Map<NodeJS.Timeout, () => void>();
    const diagnostics = new CollectorDiagnostics(runId, (evidence) => {
      fixture.db.event(runId, null, 'OPERATION_STALLED', JSON.stringify(evidence));
    }, {
      monotonicNow: () => monotonic,
      utcNow: () => '2026-09-24T13:00:00.000Z',
      setTimer: (callback) => {
        const id = {} as NodeJS.Timeout;
        timers.set(id, callback);
        return id;
      },
      clearTimer: (id) => { timers.delete(id); }
    });

    for (const name of ['A', 'B', 'C', 'D', 'E', 'F']) {
      monotonic += 100;
      const operation = diagnostics.begin(`OPERATION_${name}_START`, 10);
      const timer = timers.values().next().value as (() => void) | undefined;
      expect(timer).toBeDefined();
      monotonic += 10;
      timer!();
      timer!();
      operation.complete(`OPERATION_${name}_END`);
    }

    const stallEvents = fixture.db.db.prepare(
      "SELECT message FROM events WHERE run_id=? AND code='OPERATION_STALLED' ORDER BY id"
    ).all(runId) as Array<{ message: string }>;
    expect(stallEvents).toHaveLength(5);
    expect(stallEvents.map(({ message }) => JSON.parse(message).stalledOperation))
      .toEqual(['OPERATION_A', 'OPERATION_B', 'OPERATION_C', 'OPERATION_D', 'OPERATION_E']);
    expect(diagnostics.evidence('RUN_FAILED')).toMatchObject({
      lastStartedCheckpoint: 'OPERATION_F_START',
      lastCompletedCheckpoint: 'OPERATION_F_END'
    });
    diagnostics.dispose();
  });

  it('persists sanitized failure diagnostics and keeps successful scan diagnostics bounded', async () => {
    const fixture = await makeFixture();
    await login(fixture);
    const { listPage } = await fixture.collector.browser.open();
    const eventsFor = (runId: string) => fixture.db.db.prepare(
      'SELECT order_number, code, message FROM events WHERE run_id=? ORDER BY id'
    ).all(runId) as Array<{ order_number: string | null; code: string; message: string }>;
    const injected = vi.spyOn(fixture.collector.browser, 'ensureAllOrdersPage').mockImplementation(async () => {
      await listPage.evaluate(() => history.replaceState(null, '', '?token=SUPER_SECRET&orderId=123456789'));
      (listPage as unknown as EventEmitter).emit('pageerror', new TypeError('SUPER_SECRET customer content'));
      (listPage as unknown as EventEmitter).emit('crash');
      throw new Error('SYNTHETIC_PRIVATE_FAILURE SECRET_BEFORE_COLON: net::ERR_FAILED https://www.1688.com/order?token=SUPER_SECRET&orderId=123456789');
    });
    const failed = fixture.collector.start('scan-only');
    await expect.poll(() => fixture.collector.snapshot().runActive).toBe(false);
    const failedSnapshot = fixture.collector.snapshot();
    expect(failedSnapshot.status).toBe('FAILED');
    expect(failedSnapshot.lastError).toBe('REQUEST_FAILED');
    expect(failedSnapshot.currentPhase).toMatchObject({ outcome: 'FAILED', detail: 'UNKNOWN' });
    const failedPhase = fixture.db.db.prepare(
      "SELECT message FROM events WHERE run_id=? AND code='PHASE_FAILED' ORDER BY id DESC LIMIT 1"
    ).get(failed.runId) as { message: string } | undefined;
    expect(JSON.parse(failedPhase!.message).detail).toBe('UNKNOWN');
    expect(JSON.stringify(failedSnapshot.currentPhase)).not.toMatch(/SECRET_BEFORE_COLON|SUPER_SECRET|123456789/);
    const failureEvents = eventsFor(failed.runId!);
    const immediate = JSON.parse(failureEvents.find((event) => event.code === 'RUN_DIAGNOSTICS_IMMEDIATE')!.message);
    expect(immediate.lifecycle).toContainEqual(expect.objectContaining({ type: 'PAGE_CRASHED' }));
    expect(immediate.lifecycle).toContainEqual(expect.objectContaining({ type: 'PAGE_ERROR', errorType: 'TypeError' }));
    expect(failureEvents).toContainEqual({ order_number: null, code: 'REQUEST_FAILED', message: 'REQUEST_FAILED' });
    expect(JSON.stringify(failureEvents.filter((event) => event.code.startsWith('RUN_DIAGNOSTICS') || event.code === 'OPERATION_STALLED')))
      .not.toMatch(/SUPER_SECRET|123456789/);
    expect(JSON.stringify(failureEvents)).not.toMatch(/SECRET_BEFORE_COLON|SUPER_SECRET|123456789|customer content|token=|orderId=/);
    const log = fs.readFileSync(path.join(fixture.collector.config.paths.logs, 'collector.log'), 'utf8');
    expect(log).not.toMatch(/SUPER_SECRET|123456789|customer content|token=|orderId=/);
    injected.mockRestore();

    const success = fixture.collector.start('scan-only');
    expect(success.accepted).toBe(true);
    await expect.poll(() => fixture.collector.snapshot().runActive, { timeout: 15000 }).toBe(false);
    expect(fixture.collector.snapshot()).toMatchObject({ status: 'COMPLETED_WITH_REVIEW', lastError: null });
    const successEvents = eventsFor(success.runId!);
    const diagnostics = successEvents.filter((event) => event.code.startsWith('RUN_DIAGNOSTICS') || event.code === 'OPERATION_STALLED');
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]!.code).toBe('RUN_DIAGNOSTICS_SUMMARY');
    const summary = JSON.parse(diagnostics[0]!.message);
    expect(summary).not.toHaveProperty('lifecycle');
    expect(summary.checkpointCount).toBeLessThan(500);
    expect(Object.keys(summary.operationMetrics).length).toBeLessThan(30);
    expect(successEvents.length).toBeLessThan(200);
  });

  it('associates a top-level failure with the active order', async () => {
    const fixture = await makeFixture('oldest-first-three');
    await login(fixture);
    let activeOrder: string | null = null;
    vi.spyOn(fixture.db, 'markRunQueueEntry').mockImplementationOnce(() => {
      activeOrder = fixture.collector.snapshot().currentOrder;
      throw new Error('SYNTHETIC_TASK_FAILURE SECRET_BEFORE_COLON: https://www.1688.com/order/TOP_LEVEL_PATH_SECRET?access_token=TOP_LEVEL_TOKEN PRIVATE_TOP_LEVEL_BODY');
    });

    const started = fixture.collector.start('collect');
    await expect.poll(() => fixture.collector.snapshot().runActive).toBe(false);
    const failure = fixture.db.db.prepare(
      "SELECT order_number FROM events WHERE run_id=? AND code='UNKNOWN' AND message='UNKNOWN' ORDER BY id DESC LIMIT 1"
    ).get(started.runId) as { order_number: string | null } | undefined;

    expect(activeOrder).toBeTruthy();
    expect(failure?.order_number).toBe(activeOrder);
    expect(fixture.collector.snapshot().lastError).toBe('UNKNOWN');
    const persisted = JSON.stringify(fixture.db.db.prepare(
      'SELECT order_number, code, message FROM events WHERE run_id=? ORDER BY id'
    ).all(started.runId));
    expect(persisted).not.toMatch(/SECRET_BEFORE_COLON|TOP_LEVEL_PATH_SECRET|TOP_LEVEL_TOKEN|PRIVATE_TOP_LEVEL_BODY/);
    expect(fs.readFileSync(path.join(fixture.collector.config.paths.logs, 'collector.log'), 'utf8'))
      .not.toMatch(/SECRET_BEFORE_COLON|TOP_LEVEL_PATH_SECRET|TOP_LEVEL_TOKEN|PRIVATE_TOP_LEVEL_BODY/);
  });

  it('sanitizes an order-detail network error and preserves its classified failure-log code', async () => {
    const fixture = await makeFixture();
    await login(fixture);
    const originalNavigate = fixture.collector.browser.safeNavigate.bind(fixture.collector.browser);
    vi.spyOn(fixture.collector.browser, 'safeNavigate').mockImplementation(async (page, url, action, label) => {
      if (action === 'ORDER_DETAIL') {
        throw new Error('page.goto: net::ERR_FAILED https://www.1688.com/order/RAW_PATH_SECRET?access_token=RAW_QUERY_SECRET PRIVATE_RAW_BODY');
      }
      await originalNavigate(page, url, action, label);
    });

    const started = fixture.collector.start('one-order');
    expect(await waitTerminal(fixture.collector)).toBe('COMPLETED_WITH_REVIEW');
    const orderNumber = '50000000000000000001';
    expect(fixture.db.getOrder(orderNumber)?.last_error).toBe('REQUEST_FAILED');
    const failureLog = fs.readFileSync(
      path.join(fixture.collector.config.paths.failures, orderNumber, 'latest-error.log'), 'utf8'
    );
    expect(failureLog).toMatch(/REQUEST_FAILED\s*$/);
    expect(failureLog).not.toMatch(/RAW_PATH_SECRET|RAW_QUERY_SECRET|PRIVATE_RAW_BODY/);
    const events = fixture.db.db.prepare(
      'SELECT order_number, code, message FROM events WHERE run_id=? ORDER BY id'
    ).all(started.runId);
    expect(JSON.stringify(events)).not.toMatch(/RAW_PATH_SECRET|RAW_QUERY_SECRET|PRIVATE_RAW_BODY/);
  }, 40_000);

  it('preserves the inner snapshot inspection failure after bounded retries without publishing the order', async () => {
    const fixture = await makeFixture('normal-product');
    await login(fixture);
    const started = fixture.collector.start('one-order');
    expect(await waitTerminal(fixture.collector)).toBe('COMPLETED_WITH_REVIEW');
    const failure = fixture.db.db.prepare(
      'SELECT message FROM events WHERE run_id=? AND code=? ORDER BY id LIMIT 1'
    ).get(started.runId, 'SNAPSHOT_PAGE_STRUCTURE_UNKNOWN') as { message: string };
    expect(JSON.parse(failure.message)).toMatchObject({
      productOrdinal: 1,
      snapshotInspection: { inspectionCode: 'SNAPSHOT_PAGE_NOT_CONFIRMED', confirmed: false, mainSelector: '[data-main-image]' },
      snapshotLocation: { host: expect.any(String), path: expect.any(String) }
    });
    expect(fixture.db.getOrder('50000000000000000001')?.complete).toBe(0);
    expect(fixture.db.db.prepare('SELECT COUNT(*) AS n FROM system_order_allocations').get()).toEqual({ n: 0 });
  }, 40_000);

  it('sanitizes an unknown image exception before events, order state, and manifest persistence', async () => {
    const fixture = await makeFixture();
    await login(fixture);
    const { context } = await fixture.collector.browser.open();
    vi.spyOn(context.request, 'get').mockImplementationOnce(async () => {
      throw new Error('SYNTHETIC_PRIVATE_IMAGE_FAILURE https://www.1688.com/order/IMAGE_PATH_SECRET?access_token=IMAGE_QUERY_SECRET PRIVATE_IMAGE_BODY');
    });
    const originalNavigate = fixture.collector.browser.safeNavigate.bind(fixture.collector.browser);
    let changedImage = false;
    vi.spyOn(fixture.collector.browser, 'safeNavigate').mockImplementation(async (page, url, action, label) => {
      await originalNavigate(page, url, action, label);
      if (action === 'PRODUCT_SNAPSHOT' && !changedImage) {
        changedImage = true;
        await page.evaluate((port) => {
          const image = document.querySelector<HTMLImageElement>('[data-main-image]');
          image?.setAttribute('src', `http://127.0.0.1:${port}/images/main.jpg/IMAGE_PATH_SECRET?access_token=IMAGE_QUERY_SECRET`);
          image?.setAttribute('data-original', `http://127.0.0.1:${port}/images/main.jpg/IMAGE_PATH_SECRET?access_token=IMAGE_QUERY_SECRET`);
          image?.removeAttribute('srcset');
        }, fixture.fakePort);
      }
    });

    const started = fixture.collector.start('one-order');
    expect(await waitTerminal(fixture.collector)).toBe('COMPLETED_WITH_REVIEW');
    const orderNumber = '50000000000000000001';
    expect(changedImage).toBe(true);
    expect(fixture.db.getOrder(orderNumber)?.last_error).toBe('UNKNOWN');
    const manifestPath = path.join(fixture.collector.config.paths.metadata, `${orderNumber}.manifest.json`);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as ManifestShape;
    expect(manifest.errorCodes).toContain('UNKNOWN');
    const events = fixture.db.db.prepare(
      'SELECT order_number, code, message FROM events WHERE run_id=? ORDER BY id'
    ).all(started.runId);
    expect(JSON.stringify({ events, lastError: fixture.db.getOrder(orderNumber)?.last_error, manifest }))
      .not.toMatch(/IMAGE_PATH_SECRET|IMAGE_QUERY_SECRET|PRIVATE_IMAGE_BODY/);
  }, 40_000);

  it('stores only categorized image hosts, media types, and route-safe paths in diagnostics', async () => {
    const fixture = await makeFixture();
    await login(fixture);
    const { context } = await fixture.collector.browser.open();
    const privateImageUrls = [1, 2].map((line) =>
      `https://raw-host-token-secret.example/images/main.jpg/RAW_IMAGE_PATH_SECRET?order_id=50000000000000000001&line=${line}&access_token=RAW_IMAGE_QUERY_SECRET`
    );
    const privateContentTypes = [
      'image/jpeg; private-token=RAW_CONTENT_TYPE_SECRET',
      'text/html; private-token=RAW_CONTENT_TYPE_SECRET'
    ];
    const verifiedBytes = Buffer.from(await fetch(
      `http://127.0.0.1:${fixture.fakePort}/images/main.jpg?order_id=50000000000000000001&line=2`
    ).then((response) => response.arrayBuffer()) as ArrayBuffer);
    const fakeResponse = (url: string, status: number, bytes: Buffer, contentType: string) => ({
      ok: () => status >= 200 && status < 300,
      status: () => status,
      headers: () => ({ 'content-type': contentType }),
      body: async () => bytes,
      url: () => url
    } as never);
    const originalRequestGet = context.request.get.bind(context.request);
    vi.spyOn(context.request, 'get').mockImplementation(async (url, options) => {
      const target = String(url);
      if (new URL(target).hostname === 'raw-host-token-secret.example') {
        const line = new URL(target).searchParams.get('line');
        if (line === '1') return fakeResponse(target, 404, Buffer.alloc(0), privateContentTypes[0]!);
        if (line === '2') return fakeResponse(target, 200, verifiedBytes, privateContentTypes[1]!);
        throw new Error('UNEXPECTED_SYNTHETIC_IMAGE_LINE');
      }
      return originalRequestGet(url, options);
    });
    const originalNavigate = fixture.collector.browser.safeNavigate.bind(fixture.collector.browser);
    let modifiedImages = 0;
    vi.spyOn(fixture.collector.browser, 'safeNavigate').mockImplementation(async (page, url, action, label) => {
      await originalNavigate(page, url, action, label);
      if (action === 'PRODUCT_SNAPSHOT' && modifiedImages < privateImageUrls.length) {
        const target = privateImageUrls[modifiedImages]!;
        modifiedImages += 1;
        await page.evaluate((target) => {
          const image = document.querySelector<HTMLImageElement>('[data-main-image]');
          image?.removeAttribute('src');
          image?.setAttribute('data-original', target);
          image?.removeAttribute('srcset');
        }, target);
      }
    });

    const started = fixture.collector.start('one-order');
    expect(await waitTerminal(fixture.collector)).toBe('COMPLETED_WITH_REVIEW');
    const orderNumber = '50000000000000000001';
    const manifest = JSON.parse(fs.readFileSync(
      path.join(fixture.collector.config.paths.metadata, `${orderNumber}.manifest.json`), 'utf8'
    )) as ManifestShape;
    expect(fixture.db.getOrder(orderNumber)?.last_error).toBe('IMAGE_HTTP_404');
    expect(manifest.errorCodes).toContain('IMAGE_HTTP_404');
    const imageEvents = fixture.db.db.prepare(
      "SELECT message FROM events WHERE run_id=? AND code='IMAGE_HTTP_404' ORDER BY id"
    ).all(started.runId) as Array<{ message: string }>;
    expect(imageEvents.length).toBeGreaterThan(0);
    for (const { message } of imageEvents) {
      const payload = JSON.parse(message) as {
        image: { host: string; path: string };
        final: { host: string; path: string };
        contentType: string;
      };
      expect(payload.image.host).toBe('EXTERNAL');
      expect(payload.final.host).toBe('EXTERNAL');
      expect(payload.image.path).toBe('/images/main.jpg/[redacted]');
      expect(payload.final.path).toBe('/images/main.jpg/[redacted]');
      expect(payload.contentType).toBe('image/jpeg');
    }
    const verifiedEvents = fixture.db.db.prepare(
      "SELECT message FROM events WHERE run_id=? AND code='IMAGE_DOWNLOAD_VERIFIED' ORDER BY id"
    ).all(started.runId) as Array<{ message: string }>;
    const verifiedPayload = JSON.parse(verifiedEvents.find(({ message }) =>
      JSON.parse(message).productOrdinal === 2
    )!.message) as {
      image: { host: string; path: string };
      final: { host: string; path: string };
      contentType: string;
    };
    expect(verifiedPayload.image.host).toBe('EXTERNAL');
    expect(verifiedPayload.final.host).toBe('EXTERNAL');
    expect(verifiedPayload.image.path).toBe('/images/main.jpg/[redacted]');
    expect(verifiedPayload.final.path).toBe('/images/main.jpg/[redacted]');
    expect(verifiedPayload.contentType).toBe('UNKNOWN');
    expect(JSON.stringify({ imageEvents, lastError: fixture.db.getOrder(orderNumber)?.last_error, manifest }))
      .not.toMatch(/raw-host-token-secret|RAW_IMAGE_PATH_SECRET|RAW_IMAGE_QUERY_SECRET|RAW_CONTENT_TYPE_SECRET/i);
    expect(JSON.stringify(verifiedEvents)).not.toMatch(
      /raw-host-token-secret|RAW_IMAGE_PATH_SECRET|RAW_IMAGE_QUERY_SECRET|RAW_CONTENT_TYPE_SECRET/i
    );
  }, 40_000);

  it.each(['PRINT_PRODUCT_MATCH_AMBIGUOUS', 'PRINT_PRODUCT_ORDINAL_INVALID'])(
    'keeps deterministic print content error %s in manual review without page retry',
    async (printError) => {
      const fixture = await makeFixture();
      await login(fixture);
      const originalNavigate = fixture.collector.browser.safeNavigate.bind(fixture.collector.browser);
      let printNavigations = 0;
      vi.spyOn(fixture.collector.browser, 'safeNavigate').mockImplementation(async (page, url, action, label) => {
        await originalNavigate(page, url, action, label);
        if (printError === 'PRINT_PRODUCT_MATCH_AMBIGUOUS' && action === 'ORDER_DETAIL') {
          await page.evaluate(() => {
            const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-product-line]'));
            const first = rows[0];
            const second = rows[1];
            if (!first || !second) return;
            for (const attribute of ['productTitle', 'specification', 'quantity']) {
              const value = first.dataset[attribute];
              if (value != null) second.dataset[attribute] = value;
            }
          });
        }
        if (action !== 'PRINT_ORDER_DETAIL') return;
        printNavigations += 1;
        if (printError === 'PRINT_PRODUCT_ORDINAL_INVALID') await page.evaluate(() => {
          const rows = Array.from(document.querySelectorAll<HTMLTableRowElement>('tr[data-print-product-line]'));
          const ordinal = rows[0]?.querySelector('td');
          if (ordinal) ordinal.textContent = '99';
        });
      });

      const started = fixture.collector.start('one-order');
      expect(await waitTerminal(fixture.collector)).toBe('COMPLETED_WITH_REVIEW');
      const orderNumber = '50000000000000000001';
      expect(printNavigations).toBe(1);
      expect(fixture.db.getOrder(orderNumber)).toMatchObject({
        collection_status: 'REVIEW_REQUIRED',
        image_complete_count: 4,
        pdf_status: 'FAILED',
        last_error: printError
      });
      const manifest = JSON.parse(fs.readFileSync(
        path.join(fixture.collector.config.paths.metadata, `${orderNumber}.manifest.json`), 'utf8'
      )) as ManifestShape;
      expect(manifest.errorCodes).toContain(printError);
      expect(manifest.collectionStatus).toBe('REVIEW_REQUIRED');
      const events = fixture.db.db.prepare(
        'SELECT order_number, code, message FROM events WHERE run_id=? ORDER BY id'
      ).all(started.runId);
      expect(JSON.stringify(events)).toContain(printError);
    },
    40_000
  );

  it('does not attribute a between-orders failure to the prior order', async () => {
    const fixture = await makeFixture('oldest-first-three');
    await login(fixture);
    let firstProcessedOrder: string | null = null;
    const internals = fixture.collector as unknown as {
      pausePoint: () => Promise<void>;
      processOrder: (
        summary: { orderNumber: string },
        runId: string
      ) => Promise<'collected' | 'already' | 'review' | 'failed' | 'skipped'>;
    };
    const originalPausePoint = internals.pausePoint.bind(fixture.collector);
    let pausedBetweenOrders = false;
    vi.spyOn(internals, 'processOrder').mockImplementation(async (summary) => {
      firstProcessedOrder = summary.orderNumber;
      return 'collected';
    });
    vi.spyOn(internals, 'pausePoint').mockImplementation(async () => {
      if (!firstProcessedOrder) {
        await originalPausePoint();
        return;
      }
      if (!pausedBetweenOrders) {
        pausedBetweenOrders = true;
        fixture.collector.pause();
        await originalPausePoint();
      }
      throw new Error('SYNTHETIC_NEXT_ORDER_FAILURE');
    });

    const started = fixture.collector.start('collect');
    await expect.poll(() => fixture.collector.snapshot().status).toBe('PAUSED');
    expect(fixture.collector.snapshot()).toMatchObject({ runActive: true, currentOrder: null });
    expect(fixture.collector.start('scan-only')).toEqual({ accepted: false, runId: started.runId });
    fixture.collector.resume();
    await expect.poll(() => fixture.collector.snapshot().runActive).toBe(false);
    const failure = fixture.db.db.prepare(
      "SELECT order_number FROM events WHERE run_id=? AND code='UNKNOWN' AND message='UNKNOWN' ORDER BY id DESC LIMIT 1"
    ).get(started.runId) as { order_number: string | null } | undefined;

    expect(firstProcessedOrder).toBeTruthy();
    expect(failure?.order_number).toBeNull();
  });

  it('persists a passive pre-phase session stall while leaving the original session read alive', async () => {
    const fixture = await makeFixture();
    await login(fixture);
    fixture.collector.config.orderListTimeoutMs = 100;
    const { listPage } = await fixture.collector.browser.open();
    const originalLocator = listPage.locator.bind(listPage);
    let releaseBodyText: ((value: string) => void) | null = null;
    let blockNextBodyText = true;
    vi.spyOn(listPage, 'locator').mockImplementation((selector, options) => {
      const locator = originalLocator(selector, options);
      if (selector !== 'body' || !blockNextBodyText) return locator;
      blockNextBodyText = false;
      return new Proxy(locator, {
        get(target, property, receiver) {
          if (property === 'innerText') {
            return () => new Promise<string>((resolve) => { releaseBodyText = resolve; });
          }
          const value = Reflect.get(target, property, receiver) as unknown;
          return typeof value === 'function' ? value.bind(target) : value;
        }
      }) as typeof locator;
    });

    const started = fixture.collector.start('scan-only');
    expect(started.accepted).toBe(true);
    expect(started.runId).toBeTruthy();
    const stalledEvent = (): { message: string } | undefined => fixture.db.db.prepare(
      "SELECT message FROM events WHERE run_id=? AND code='OPERATION_STALLED' ORDER BY id LIMIT 1"
    ).get(started.runId) as { message: string } | undefined;
    await expect.poll(stalledEvent, { timeout: 5_000, interval: 20 }).toBeTruthy();
    const evidence = JSON.parse(stalledEvent()!.message);
    expect(evidence).toMatchObject({
      trigger: 'OPERATION_STALLED',
      lastStartedCheckpoint: 'SESSION_STATE_START',
      currentOperation: 'SESSION_STATE',
      stalledOperation: 'SESSION_STATE',
      phaseName: null
    });
    expect(fixture.collector.snapshot().runActive).toBe(true);

    fixture.collector.config.orderListTimeoutMs = 1_000;
    releaseBodyText!(await originalLocator('body').innerText());
    expect(await waitTerminal(fixture.collector)).toMatch(/COMPLETED/);
    expect(fixture.db.db.prepare(
      "SELECT 1 FROM events WHERE run_id=? AND code='RUN_DIAGNOSTICS_SUMMARY'"
    ).get(started.runId)).toBeTruthy();
  });

  it('finalizes a stuck initial phase and permits a clean next run', async () => {
    const fixture = await makeFixture();
    await login(fixture);
    fixture.collector.config.pageSizeTimeoutMs = 100;
    const navigation = vi.spyOn(fixture.collector.browser, 'ensureAllOrdersPage').mockResolvedValue(false);
    const readiness = vi.spyOn(fixture.collector.browser, 'ensurePreferredPageSize').mockImplementation(
      async (_page, signal) => new Promise((_resolve, reject) => {
        signal!.addEventListener('abort', () => reject(new Error('POLL_ABORTED')), { once: true });
      })
    );
    fixture.collector.start('scan-only');
    await expect.poll(() => fixture.collector.snapshot().runActive, { timeout: 5000 }).toBe(false);
    const failed = fixture.collector.snapshot();
    expect(failed).toMatchObject({ status: 'FAILED', lastError: 'SCANNING_PAGE_SIZE_TIMEOUT', browserOpen: false });
    expect(failed.currentPhase).toMatchObject({ outcome: 'TIMEOUT', finishedAt: expect.any(String) });
    const unsampled = fixture.db.db.prepare("SELECT message FROM events WHERE run_id=? AND code='ORDER_PAGE_READINESS'")
      .get(failed.runId) as { message: string };
    expect(JSON.parse(unsampled.message)).toMatchObject({
      status: 'TIMEOUT', timeoutSource: 'PHASE_WATCHDOG', sampled: false,
      missingSignals: ['readiness-not-sampled']
    });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(fixture.collector.snapshot().currentPhase).toEqual(failed.currentPhase);
    expect(fixture.collector.snapshot().phaseElapsedSeconds).toBe(failed.phaseElapsedSeconds);
    navigation.mockRestore();
    readiness.mockRestore();
    fixture.collector.config.pageSizeTimeoutMs = 3000;
    await login(fixture);
    expect(fixture.collector.start('scan-only').accepted).toBe(true);
    expect(await waitTerminal(fixture.collector)).toMatch(/COMPLETED/);
  });

  it('persists the phase watchdog snapshot before a hanging browser cleanup', async () => {
    const fixture = await makeFixture();
    await login(fixture);
    fixture.collector.config.pageSizeTimeoutMs = 100;
    vi.spyOn(fixture.collector.browser, 'ensureAllOrdersPage').mockResolvedValue(false);
    const readiness = vi.spyOn(fixture.collector.browser, 'ensurePreferredPageSize').mockImplementation(
      async () => new Promise(() => undefined)
    );
    let releaseClose: (() => void) | null = null;
    const close = vi.spyOn(fixture.collector.browser, 'close').mockImplementation(
      () => new Promise<void>((resolve) => { releaseClose = resolve; })
    );

    const started = fixture.collector.start('scan-only');
    expect(started.accepted).toBe(true);
    const immediateEvent = (): { message: string } | undefined => fixture.db.db.prepare(
      "SELECT message FROM events WHERE run_id=? AND code='RUN_DIAGNOSTICS_IMMEDIATE' ORDER BY id LIMIT 1"
    ).get(started.runId) as { message: string } | undefined;
    await expect.poll(immediateEvent, { timeout: 5_000, interval: 20 }).toBeTruthy();
    expect(JSON.parse(immediateEvent()!.message)).toMatchObject({
      trigger: 'PHASE_TIMEOUT',
      phaseName: 'SCANNING_PAGE_SIZE'
    });
    expect(fixture.db.db.prepare(
      "SELECT message FROM events WHERE run_id=? AND code='SCANNING_PAGE_SIZE_TIMEOUT'"
    ).get(started.runId)).toEqual({ message: 'SCANNING_PAGE_SIZE_TIMEOUT' });
    expect(fixture.collector.snapshot()).toMatchObject({ status: 'FAILED', runActive: true });
    expect(fixture.db.db.prepare(
      "SELECT 1 FROM events WHERE run_id=? AND code='RUN_DIAGNOSTICS_FINAL'"
    ).get(started.runId)).toBeUndefined();

    releaseClose!();
    await expect.poll(() => fixture.collector.snapshot().runActive, { timeout: 5_000 }).toBe(false);
    close.mockRestore();
    readiness.mockRestore();
  });

  it('P2-01 persists the last sanitized sample on outer timeout, freezes the timer and permits the next run', async () => {
    const fixture = await makeFixture();
    await login(fixture);
    fixture.collector.config.pageSizeTimeoutMs = 600;
    fixture.collector.config.orderListTimeoutMs = 3000;
    const navigation = vi.spyOn(fixture.collector.browser, 'ensureAllOrdersPage').mockImplementation(async (page) => {
      await page.evaluate(() => history.replaceState(null, '', '?access_token=FAKE_QUERY_SECRET#FAKE_FRAGMENT_SECRET'));
      await page.setContent('<title>FAKE_CUSTOMER_SECRET</title><div data-order-list-container aria-busy="true">订单加载中</div>' +
        '<q-pagination style="display:block" current="1" pagesize="100">1</q-pagination>');
      // The inner readiness deadline starts later than the outer phase deadline.
      await new Promise(resolve => setTimeout(resolve, 150));
      return false;
    });
    expect(fixture.collector.start('scan-only').accepted).toBe(true);
    await expect.poll(() => fixture.collector.snapshot().runActive, { timeout: 5000 }).toBe(false);
    const failed = fixture.collector.snapshot();
    expect(failed).toMatchObject({ status: 'FAILED', lastError: 'SCANNING_PAGE_SIZE_TIMEOUT', browserOpen: false });
    expect(failed.currentPhase).toMatchObject({ outcome: 'TIMEOUT', finishedAt: expect.any(String) });
    const events = fixture.db.db.prepare("SELECT message FROM events WHERE run_id=? AND code='ORDER_PAGE_READINESS'")
      .all(failed.runId) as Array<{ message: string }>;
    expect(events).toHaveLength(1);
    const evidence = JSON.parse(events[0]!.message);
    expect(evidence).toMatchObject({
      status: 'TIMEOUT', sampled: true, timeoutSource: 'PHASE_WATCHDOG',
      finalErrorCode: 'SCANNING_PAGE_SIZE_TIMEOUT', page: 1, pageSize: 100,
      totalKnown: false, total: null, paginationDetected: true, loadingDetected: true,
      orderCardCount: 0, pageTitle: 'OTHER',
      currentUrl: fixture.collector.config.orderListUrl,
      missingSignals: expect.arrayContaining(['loading-finished', 'order-cards'])
    });
    expect(events[0]!.message).not.toMatch(/FAKE_QUERY_SECRET|FAKE_FRAGMENT_SECRET|FAKE_CUSTOMER_SECRET|access_token/);
    await new Promise(resolve => setTimeout(resolve, 1100));
    expect(fixture.collector.snapshot().phaseElapsedSeconds).toBe(failed.phaseElapsedSeconds);
    expect(fixture.collector.snapshot().currentPhase).toEqual(failed.currentPhase);
    navigation.mockRestore();
    fixture.collector.config.pageSizeTimeoutMs = 3000;
    await login(fixture);
    expect(fixture.collector.start('scan-only').accepted).toBe(true);
    expect(await waitTerminal(fixture.collector)).toMatch(/COMPLETED/);
  });

  it.each([false, true])('P2-02 recreates/navigates the list page with a surviving blank tab: %s', async (keepBlankTab) => {
    const fixture = await makeFixture();
    await login(fixture);
    const { context, listPage } = await fixture.collector.browser.open();
    const survivingTab = keepBlankTab ? await context.newPage() : null;
    if (survivingTab) expect(survivingTab.url()).toBe('about:blank');
    await listPage.close();
    if (!keepBlankTab) expect(context.pages()).toHaveLength(0);

    const reopened = await fixture.collector.browser.open();
    expect(reopened.context).toBe(context);
    if (survivingTab) expect(reopened.listPage).toBe(survivingTab);
    else expect(reopened.listPage).not.toBe(listPage);
    expect(reopened.listPage.url()).toBe(fixture.collector.config.orderListUrl);

    fixture.collector.start('scan-only');
    expect(await waitTerminal(fixture.collector)).toMatch(/COMPLETED/);
    expect(fixture.collector.snapshot().status).not.toBe('LOGIN_REQUIRED');
  });

  it('restores the latest completed run summary after restart', async () => {
    const fixture = await makeFixture();
    await fixture.collector.shutdown();
    fixture.db.setMeta('last_scan_at', '2026-07-24T06:05:42.743Z');
    fixture.db.startRun('completed-run', 'collect');
    fixture.db.finishRun('completed-run', 'COMPLETED_WITH_REVIEW', {
      recentOrders: 73,
      bufferOrdersReadNotPersisted: 227,
      historicalTracked: 0,
      eligibleOrders: 54,
      waitingPayment: 1,
      waitingShipment: 9,
      closed: 9,
      refundReview: 0,
      unknown: 0,
      collectedComplete: 51,
      alreadyComplete: 0,
      reviewRequired: 2,
      failed: 1,
      skipped: 19
    });
    fixture.collector = new OrderCollector(fixture.collector.config, fixture.db);

    expect(fixture.collector.snapshot()).toMatchObject({
      status: 'COMPLETED_WITH_REVIEW',
      runId: 'completed-run',
      lastScanAt: '2026-07-24T06:05:42.743Z',
      targetOrderCount: 54,
      completedOrderCount: 54,
      runActive: false,
      summary: {
        recentOrders: 73,
        eligibleOrders: 54,
        collectedComplete: 51,
        reviewRequired: 2,
        failed: 1
      }
    });
  });

  it('prompts for first login and then persists the session in the dedicated profile', async () => {
    const fixture = await makeFixture();
    fixture.collector.start('scan-only');
    expect(await waitTerminal(fixture.collector)).toBe('LOGIN_REQUIRED');
    await login(fixture);
    await expect.poll(() => fixture.collector.snapshot().status, { timeout: 30_000, interval: 100 }).toMatch(/COMPLETED/);
    await fixture.collector.shutdown();
    const { listPage } = await fixture.collector.browser.open();
    expect(await listPage.locator('[data-collector-account]').getAttribute('data-collector-account')).toBe('ACCOUNT_A');
  });

  it('automatically binds and advances after login on the new Shadow DOM order page', async () => {
    const fixture = await makeShadowFixture();
    fixture.collector.start('scan-only');
    expect(await waitTerminal(fixture.collector)).toBe('LOGIN_REQUIRED');
    const { listPage } = await fixture.collector.browser.open();
    await listPage.goto(`http://127.0.0.1:${fixture.fakePort}/fake/login?account=ACCOUNT_A`);
    await listPage.goto(fixture.collector.config.orderListUrl);
    await expect.poll(() => fixture.collector.snapshot().status, { timeout: 30_000, interval: 100 }).toMatch(/COMPLETED/);
    expect(fixture.collector.snapshot().boundAccount).toBe('ACCOUNT_A');
  });

  it('does not stay LOGIN_REQUIRED when the logged-in order page temporarily lacks an account identifier', async () => {
    const fixture = await makeShadowFixture('missing-account');
    const { listPage } = await fixture.collector.browser.open();
    await listPage.goto(`http://127.0.0.1:${fixture.fakePort}/fake/login?account=ACCOUNT_A`);
    await listPage.goto(fixture.collector.config.orderListUrl);
    fixture.collector.start('scan-only');
    expect(await waitTerminal(fixture.collector)).toMatch(/COMPLETED/);
    expect(fixture.collector.snapshot().boundAccount).toBe('1688账号');
    expect(fixture.db.getMeta('bound_account_id')).toMatch(/^profile:/);
  });

  it('recognizes the persisted Shadow DOM login again after browser restart', async () => {
    const fixture = await makeShadowFixture();
    await login(fixture);
    await fixture.collector.shutdown();
    fixture.collector.start('scan-only');
    expect(await waitTerminal(fixture.collector)).toMatch(/COMPLETED/);
    expect(fixture.collector.snapshot().boundAccount).toBe('ACCOUNT_A');
  });

  it('does not misclassify the committed order route as logged out before its Shadow DOM mounts', async () => {
    const fixture = await makeShadowFixture('delayed-authenticated-shell');
    await login(fixture);
    fixture.collector.start('scan-only');
    await expect.poll(
      () => {
        const snapshot = fixture.collector.snapshot();
        return `${snapshot.status}:${snapshot.pauseReason ?? snapshot.lastError ?? ''}`;
      },
      { timeout: 30_000, interval: 100 }
    ).toMatch(/COMPLETED/);
    expect(fixture.collector.snapshot()).toMatchObject({
      pauseReason: null,
      lastError: null,
      boundAccount: 'ACCOUNT_A'
    });
  });

  it('scans recent pages plus exactly one safety buffer page', async () => {
    const fixture = await makeFixture();
    await login(fixture);
    fixture.collector.start('scan-only');
    expect(await waitTerminal(fixture.collector)).toBe('COMPLETED_WITH_REVIEW');
    const snapshot = fixture.collector.snapshot();
    expect(snapshot.summary?.recentOrders).toBe(100);
    expect(snapshot.summary?.bufferOrdersReadNotPersisted).toBe(200);
    expect(fixture.db.listOrders()).toHaveLength(100);
    expect(fixture.db.listOrders().some((row) => ['COMPLETED', 'CLOSED'].includes(row.normalized_status) &&
      new Date(row.order_time.replace(' ', 'T') + '+08:00').getTime() < Date.now() - 7 * 86_400_000)).toBe(false);
    expect(snapshot.summary?.unknown).toBeGreaterThan(0);
    const fakeState = await fetch(`http://127.0.0.1:${fixture.fakePort}/api/state`).then((response) => response.json()) as FakeState;
    expect(fakeState.orderListPages.slice(-3)).toEqual([1, 2, 3]);
    expect(fakeState.pageSizeSelections).toContain(100);
    expect(snapshot.activePageSize).toBe(100);
    expect(snapshot.pageSizeFallback).toBe(false);
    expect(snapshot.queueCreatedAt).toEqual(expect.any(String));
    expect(snapshot.queueCandidateCount).toBeGreaterThan(0);
    expect(fixture.db.listRunQueue(snapshot.runId!)).toEqual([]);
    expect(fixture.db.latestResumableRun()).toBeNull();
    expect(fixture.db.listSystemOrderAllocations()).toEqual([]);
    expect(fs.readdirSync(fixture.collector.config.paths.staging)).toEqual([]);
    expect(Object.values(fakeState.imageRequests).reduce((sum, count) => sum + count, 0)).toBe(0);
    expect(fakeState.printButtonClicks).toBe(0);
  });

  it('does not click page size again when 100 is already active', async () => {
    const fixture = await makeFixture();
    fixture.collector.config.orderListUrl += '?page=1&pageSize=100';
    await login(fixture);
    fixture.collector.start('scan-only');
    expect(await waitTerminal(fixture.collector)).toMatch(/COMPLETED/);
    const fakeState = await fetch(`http://127.0.0.1:${fixture.fakePort}/api/state`).then((response) => response.json()) as FakeState;
    expect(fakeState.pageSizeSelections).toEqual([]);
  });

  it('waits for a progressively loaded 100-card page and keeps 100 on real next-page clicks', async () => {
    const fixture = await makeFixture('slow-progressive-100');
    await login(fixture);
    const startedAt = Date.now();
    fixture.collector.start('scan-only');
    const terminal = await waitTerminal(fixture.collector);
    expect(terminal, JSON.stringify(fixture.collector.snapshot())).toMatch(/COMPLETED/);
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(fixture.collector.snapshot()).toMatchObject({ activePageSize: 100, pageSizeFallback: false });
    expect(fixture.db.listOrders()).toHaveLength(100);
    expect(fixture.collector.snapshot().summary?.bufferOrdersReadNotPersisted).toBe(137);
    const fakeState = await fetch(`http://127.0.0.1:${fixture.fakePort}/api/state`).then((response) => response.json()) as FakeState;
    expect(fakeState.orderListPages.slice(-3)).toEqual([1, 2, 3]);
    expect(fakeState.pageSizesServed.slice(-3)).toEqual([100, 100, 100]);
  }, 15_000);

  it('keeps a partial confirmed 100-card page in place while its remaining cards arrive within the phase budget', async () => {
    const fixture = await makeFixture('delayed-progressive-100');
    fixture.collector.config.pageSizeTimeoutMs = 5_000;
    fixture.collector.config.orderListTimeoutMs = 5_000;
    fixture.collector.config.pollIntervalMs = 50;
    await login(fixture);
    fixture.collector.start('scan-only');
    const terminal = await waitTerminal(fixture.collector);
    const fakeState = await fetch(`http://127.0.0.1:${fixture.fakePort}/api/state`).then((response) => response.json()) as FakeState;
    const readinessEvidence = fixture.db.db.prepare(
      'SELECT message FROM events WHERE run_id = ? AND code = ? ORDER BY id'
    ).all(fixture.collector.snapshot().runId, 'ORDER_PAGE_READINESS');
    expect(terminal, JSON.stringify({ snapshot: fixture.collector.snapshot(), fakeState, readinessEvidence })).toMatch(/COMPLETED/);
    expect(fixture.collector.snapshot()).toMatchObject({ activePageSize: 100, pageSizeFallback: false });
    expect(fixture.db.listOrders()).toHaveLength(100);
    expect(fakeState.pageSizeSelections).toEqual([100]);
    expect(fakeState.pageSizesServed.slice(-3)).toEqual([100, 100, 100]);
    expect(fakeState.orderListLoads.filter(({ page, pageSize }) => page === 1 && pageSize === 100)).toHaveLength(1);
  }, 15_000);

  it('fails closed when a confirmed 100-card page stays incomplete until the phase deadline', async () => {
    const fixture = await makeFixture('incomplete-100');
    fixture.collector.config.pageSizeTimeoutMs = 1_200;
    fixture.collector.config.orderListTimeoutMs = 1_200;
    fixture.collector.config.pollIntervalMs = 50;
    await login(fixture);
    fixture.collector.start('scan-only');
    expect(await waitTerminal(fixture.collector)).toBe('FAILED');
    expect(fixture.collector.snapshot()).toMatchObject({
      lastError: 'SCANNING_PAGE_SIZE_TIMEOUT',
      activePageSize: 100,
      pageSizeFallback: false,
      queueCandidateCount: 0
    });
    expect(fixture.db.listOrders()).toEqual([]);
    expect(fixture.db.listSystemOrderAllocations()).toEqual([]);
    const fakeState = await fetch(`http://127.0.0.1:${fixture.fakePort}/api/state`).then((response) => response.json()) as FakeState;
    expect(fakeState.pageSizeSelections).toEqual([100]);
    expect(fakeState.orderListLoads.filter(({ page, pageSize }) => page === 1 && pageSize === 100)).toHaveLength(1);
    expect(Object.values(fakeState.imageRequests)).toEqual([]);
    expect(fakeState.detailRequests).toEqual({});
  }, 15_000);

  it('falls back to 50 after two bounded 100 confirmations fail', async () => {
    const fixture = await makeFixture('page-size-100-fail');
    await login(fixture);
    fixture.collector.start('scan-only');
    expect(await waitTerminal(fixture.collector)).toMatch(/COMPLETED/);
    expect(fixture.collector.snapshot()).toMatchObject({ activePageSize: 50, pageSizeFallback: true });
    const fakeState = await fetch(`http://127.0.0.1:${fixture.fakePort}/api/state`).then((response) => response.json()) as FakeState;
    expect(fakeState.pageSizeSelections.filter((value) => value === 100).length).toBeGreaterThanOrEqual(2);
    expect(fakeState.pageSizeSelections).toContain(50);
  });

  it('pauses instead of silently scanning 10 when both 100 and 50 fail', async () => {
    const fixture = await makeFixture('page-size-all-fail');
    await login(fixture);
    fixture.collector.start('collect');
    expect(await waitTerminal(fixture.collector)).toBe('PAUSED');
    expect(fixture.collector.snapshot()).toMatchObject({
      pauseReason: 'PAGE_SIZE_100_NOT_CONFIRMED',
      lastIssue: { code: 'PAGE_SIZE_100_NOT_CONFIRMED', downloadStarted: false, filesWritten: false }
    });
    expect(fs.readdirSync(fixture.collector.config.paths.staging)).toHaveLength(0);
  });

  it('retries the real next-page control once when the first click is not confirmed', async () => {
    const fixture = await makeFixture('next-page-fails-once');
    await login(fixture);
    fixture.collector.start('scan-only');
    expect(await waitTerminal(fixture.collector)).toMatch(/COMPLETED/);
    expect(fixture.collector.snapshot().pauseReason).toBeNull();
  });

  it('pauses with NEXT_PAGE_NOT_CONFIRMED after bounded next-page retries', async () => {
    const fixture = await makeFixture('next-page-always-fails');
    await login(fixture);
    fixture.collector.start('collect');
    expect(await waitTerminal(fixture.collector)).toBe('PAUSED');
    expect(fixture.collector.snapshot()).toMatchObject({
      pauseReason: 'NEXT_PAGE_NOT_CONFIRMED',
      lastIssue: { code: 'NEXT_PAGE_NOT_CONFIRMED', downloadStarted: false, filesWritten: false }
    });
    expect(fs.readdirSync(fixture.collector.config.paths.staging)).toHaveLength(0);
  });

  it('blocks download when page ordering is abnormal', async () => {
    const fixture = await makeFixture('sort-unknown');
    await login(fixture);
    fixture.collector.start('collect');
    expect(await waitTerminal(fixture.collector)).toBe('PAUSED');
    expect(fixture.collector.snapshot().lastError).toBe('ORDER_SORT_UNKNOWN');
    expect(fixture.collector.snapshot().lastIssue).toMatchObject({
      pageNumber: 1,
      downloadStarted: false,
      filesWritten: false
    });
    expect(fs.readdirSync(fixture.collector.config.paths.staging)).toHaveLength(0);
  });

  it('accepts equal timestamps within a page and continues scanning', async () => {
    const fixture = await makeFixture('equal-times');
    await login(fixture);
    fixture.collector.start('scan-only');
    expect(await waitTerminal(fixture.collector)).toMatch(/COMPLETED/);
    expect(fixture.collector.snapshot().pauseReason).toBeNull();
  });

  it('accepts equal timestamps across a page boundary', async () => {
    const fixture = await makeFixture('cross-page-equal');
    await login(fixture);
    fixture.collector.start('scan-only');
    const terminal = await waitTerminal(fixture.collector);
    expect(terminal, JSON.stringify(fixture.collector.snapshot())).toMatch(/COMPLETED/);
    expect(fixture.collector.snapshot().pauseReason).toBeNull();
  });

  it('marks one invalid order time for review while scanning the other orders', async () => {
    const fixture = await makeFixture('invalid-time');
    await login(fixture);
    fixture.collector.start('scan-only');
    expect(await waitTerminal(fixture.collector)).toBe('COMPLETED_WITH_REVIEW');
    expect(fixture.collector.snapshot().lastIssue).toMatchObject({ code: 'ORDER_TIME_PARSE_FAILED', pageNumber: 1 });
    expect(fixture.db.listOrders().find((row) => row.order_time === '无法识别')).toBeUndefined();
    expect(fixture.collector.snapshot().summary?.recentOrders).toBeGreaterThan(0);
  });

  it('collects one four-product shipped order serially with numeric filenames and a direct PDF', async () => {
    const fixture = await makeFixture();
    await login(fixture);
    fixture.collector.start('one-order');
    expect(await waitTerminal(fixture.collector)).toBe('COMPLETED_WITH_REVIEW');
    const orderNumber = '50000000000000000001';
    const orderDir = path.join(fixture.collector.config.systemOrderRoot, '系统订单 1');
    expect(fs.readdirSync(orderDir).sort()).toEqual([
      '1.jpg', '2.jpg', '3.jpg', '4.jpg', `${orderNumber}.pdf`
    ].sort());
    expect(stagingImportShape(orderDir).valid).toBe(true);
    expect(fs.existsSync(path.join(orderDir, 'manifest.json'))).toBe(false);
    expect(fs.existsSync(path.join(fixture.collector.config.paths.staging, orderNumber))).toBe(false);
    const manifestPath = path.join(fixture.collector.config.paths.metadata, `${orderNumber}.manifest.json`);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as ManifestShape;
    expect(manifest.productLines.map((line) => line.finalImageFilename)).toEqual(['1.jpg', '2.jpg', '3.jpg', '4.jpg']);
    expect(manifest.pdfPageCount).toBeGreaterThan(0);
    expect(manifest.pdfSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(manifest.collectionStatus).toBe('COLLECTED_COMPLETE');
    const fakeState = await fetch(`http://127.0.0.1:${fixture.fakePort}/api/state`).then((response) => response.json()) as FakeState;
    expect(fakeState.printButtonClicks).toBe(0);
    expect(Object.values(fakeState.dangerousClicks).reduce((sum, value) => sum + value, 0)).toBe(0);
  }, 40_000);

  it('freezes a newest-to-oldest scan as an oldest-to-newest full collection queue', async () => {
    const fixture = await makeFixture('oldest-first-three');
    await login(fixture);
    fixture.collector.start('collect');
    expect(await waitTerminal(fixture.collector)).toMatch(/COMPLETED/);

    const allocations = fixture.db.listSystemOrderAllocations();
    const rows = allocations.map((allocation) => ({
      number: allocation.system_order_number,
      order: allocation.order_number,
      time: fixture.db.getOrder(allocation.order_number)!.order_time
    }));
    expect(rows.map((row) => row.order)).toEqual([
      '50000000000000000003',
      '50000000000000000001',
      '50000000000000000002'
    ]);
    expect(rows.map((row) => row.number)).toEqual([1, 2, 3]);
    expect(rows.slice(1).every((row, index) => row.time >= rows[index]!.time)).toBe(true);
    expect(fixture.db.listRunQueue(fixture.collector.snapshot().runId!).map((entry) => [
      entry.queue_position,
      entry.order_number,
      entry.status,
      entry.final_sequence
    ])).toEqual([
      [1, '50000000000000000003', 'COMPLETE', 1],
      [2, '50000000000000000001', 'COMPLETE', 2],
      [3, '50000000000000000002', 'COMPLETE', 3]
    ]);
    expect(fixture.collector.snapshot()).toMatchObject({
      processingOrder: 'OLDEST_FIRST',
      queueCandidateCount: 3,
      targetOrderCount: 3,
      completedOrderCount: 3
    });
  }, 90_000);

  it('continues after a middle failure without consuming its number and retries failures oldest first', async () => {
    const fixture = await makeFixture('oldest-first-three-middle-fails');
    await login(fixture);
    fixture.collector.start('collect');
    expect(await waitTerminal(fixture.collector)).toBe('COMPLETED_WITH_REVIEW');
    expect(fixture.db.listSystemOrderAllocations().map((row) => [
      row.system_order_number,
      row.order_number
    ])).toEqual([
      [1, '50000000000000000003'],
      [2, '50000000000000000002']
    ]);
    expect(fixture.db.getOrder('50000000000000000001')?.collection_status).toBe('FAILED');

    await fetch(
      `http://127.0.0.1:${fixture.fakePort}/api/scenario?value=oldest-first-three`,
      { method: 'POST' }
    );
    const failedOrder = fixture.db.getOrder('50000000000000000001')!;
    fixture.db.upsertSummary({
      orderNumber: failedOrder.order_number,
      orderTime: failedOrder.order_time,
      rawStatus: failedOrder.raw_status,
      normalizedStatus: failedOrder.normalized_status,
      detailUrl: failedOrder.detail_url.replace(
        'oldest-first-three-middle-fails',
        'oldest-first-three'
      )
    });
    await startEventually(fixture.collector, 'retry-failed');
    expect(await waitTerminal(fixture.collector)).toMatch(/COMPLETED/);
    const retryAllocation = fixture.db.getSystemOrderAllocation('50000000000000000001');
    expect(retryAllocation).not.toBeNull();
    expect(retryAllocation?.system_order_number).toBe(3);
  }, 90_000);

  it('restores the exact durable queue after restart without inserting newly discovered orders', async () => {
    const fixture = await makeFixture('oldest-first-three');
    await fixture.collector.shutdown();
    const queue = [
      {
        orderNumber: '50000000000000000003',
        orderTime: '2026-07-21 10:00:00',
        rawStatus: '待收货',
        normalizedStatus: 'READY_TO_COLLECT' as const,
        detailUrl: `http://127.0.0.1:${fixture.fakePort}/order/detail?order_id=50000000000000000003&scenario=oldest-first-three`,
        sourcePage: 1,
        sourceCardIndex: 2,
        queuePosition: 1
      },
      {
        orderNumber: '50000000000000000001',
        orderTime: '2026-07-22 10:00:00',
        rawStatus: '待收货',
        normalizedStatus: 'READY_TO_COLLECT' as const,
        detailUrl: `http://127.0.0.1:${fixture.fakePort}/order/detail?order_id=50000000000000000001&scenario=oldest-first-three`,
        sourcePage: 1,
        sourceCardIndex: 1,
        queuePosition: 2
      },
      {
        orderNumber: '50000000000000000002',
        orderTime: '2026-07-23 10:00:00',
        rawStatus: '待收货',
        normalizedStatus: 'READY_TO_COLLECT' as const,
        detailUrl: `http://127.0.0.1:${fixture.fakePort}/order/detail?order_id=50000000000000000002&scenario=oldest-first-three`,
        sourcePage: 1,
        sourceCardIndex: 0,
        queuePosition: 3
      }
    ];
    for (const entry of queue) fixture.db.upsertSummary(entry);
    const newestQueued = queue.at(-1);
    if (!newestQueued) throw new Error('TEST_QUEUE_SETUP_FAILED');
    fixture.db.startRun('restart-oldest-first', 'collect');
    fixture.db.saveRunQueue('restart-oldest-first', queue);
    fixture.db.upsertSummary({
      ...newestQueued,
      orderNumber: '50000000000000000009',
      orderTime: '2026-07-24 10:00:00'
    });
    fixture.db.interruptUnfinishedRuns();

    fixture.collector = new OrderCollector(fixture.collector.config, fixture.db);
    await login(fixture);
    expect(fixture.collector.snapshot()).toMatchObject({
      status: 'PAUSED',
      pauseReason: 'INTERRUPTED_BY_SHUTDOWN',
      queueCandidateCount: 3
    });
    fixture.collector.resume();
    expect(await waitTerminal(fixture.collector)).toMatch(/COMPLETED/);
    expect(fixture.db.listRunQueue('restart-oldest-first').map((entry) => entry.order_number))
      .toEqual(queue.map((entry) => entry.orderNumber));
    expect(fixture.db.getSystemOrderAllocation('50000000000000000009')).toBeNull();
  }, 90_000);

  it('skips a Collector-complete first order and collects the next unprocessed eligible order', async () => {
    const fixture = await makeFixture();
    await login(fixture);
    fixture.db.upsertSummary({
      orderNumber: '50000000000000000001',
      orderTime: '2026-07-23 12:00:00',
      rawStatus: '待收货',
      normalizedStatus: 'READY_TO_COLLECT',
      detailUrl: `http://127.0.0.1:${fixture.fakePort}/order/detail?order_id=50000000000000000001`
    });
    fixture.db.updateCollection('50000000000000000001', {
      status: 'COLLECTED_COMPLETE',
      imageCompleteCount: 4,
      pdfStatus: 'COMPLETE',
      manifestStatus: 'COMPLETE',
      complete: true
    });

    fixture.collector.start('one-order');
    expect(await waitTerminal(fixture.collector)).toMatch(/COMPLETED/);
    const state = await fetch(`http://127.0.0.1:${fixture.fakePort}/api/state`).then((response) => response.json()) as FakeState;
    expect(Object.keys(state.detailRequests)).toEqual(['50000000000000000002']);
    expect(fixture.db.getOrder('50000000000000000002')).toMatchObject({
      normalized_status: 'COMPLETED',
      collection_status: 'COLLECTED_COMPLETE',
      complete: 1
    });
    expect(fixture.db.getSystemOrderAllocation('50000000000000000001')).toBeNull();
    expect(fixture.db.getSystemOrderAllocation('50000000000000000002')?.system_order_number).toBe(1);
    expect(fixture.collector.snapshot().summary).toMatchObject({
      collectedComplete: 1,
      alreadyComplete: 1
    });
  }, 40_000);

  it('preserves LEGACY_IMPORTED through reset and gives system order 1 to the next new order', async () => {
    const fixture = await makeFixture();
    await login(fixture);
    fixture.db.saveProcessedOrder({
      order_number: '50000000000000000001',
      fingerprint: 'legacy-fingerprint',
      handled_status: 'LEGACY_IMPORTED',
      recorded_at: new Date().toISOString(),
      source: 'pre_numbered_folder_feature'
    });
    fixture.db.resetOperationalData();
    expect(fixture.db.getProcessedOrder('50000000000000000001')?.handled_status).toBe('LEGACY_IMPORTED');

    fixture.collector.start('one-order');
    expect(await waitTerminal(fixture.collector)).toMatch(/COMPLETED/);
    const state = await fetch(`http://127.0.0.1:${fixture.fakePort}/api/state`).then((response) => response.json()) as FakeState;
    expect(Object.keys(state.detailRequests)).toEqual(['50000000000000000002']);
    expect(fixture.db.getSystemOrderAllocation('50000000000000000001')).toBeNull();
    expect(fixture.db.getSystemOrderAllocation('50000000000000000002')?.system_order_number).toBe(1);
    expect(fs.existsSync(path.join(fixture.collector.config.systemOrderRoot, '系统订单 1'))).toBe(true);
  }, 40_000);

  it('stops test-one-order after the first attempted order fails', async () => {
    const fixture = await makeFixture('image-html');
    await login(fixture);
    fixture.collector.start('one-order');
    expect(await waitTerminal(fixture.collector)).toBe('COMPLETED_WITH_REVIEW');
    const state = await fetch(`http://127.0.0.1:${fixture.fakePort}/api/state`).then((response) => response.json()) as FakeState;
    expect(Object.keys(state.detailRequests)).toEqual(['50000000000000000001']);
    expect(fixture.collector.snapshot()).toMatchObject({
      selectedOrderCount: 1,
      currentOrderIndex: 1,
      lastStableMessage: '测试订单失败，任务已结束。不会继续处理其他订单。'
    });
    expect(fixture.db.getOrder('50000000000000000001')).toMatchObject({
      collection_status: 'FAILED',
      image_complete_count: 0,
      pdf_status: 'COMPLETE',
      manifest_status: 'COMPLETE',
      complete: 0
    });
    expect(fixture.db.getOrder('50000000000000000002')?.collection_status).toBe('DISCOVERED');
  }, 40_000);

  it.each([
    ['image-octet', 'jpg'],
    ['image-no-type', 'png'],
    ['image-webp', 'webp'],
    ['protocol-relative-image', 'jpg'],
    ['image-require-cookie', 'jpg'],
    ['image-require-referer', 'jpg']
  ])('collects verified image scenario %s as %s', async (scenario, extension) => {
    const fixture = await makeFixture(scenario);
    await login(fixture);
    await startEventually(fixture.collector, 'one-order');
    await waitTerminal(fixture.collector);
    expect(fs.existsSync(path.join(
      fixture.collector.config.systemOrderRoot, '系统订单 1', `1.${extension}`
    ))).toBe(true);
    expect(fixture.db.getOrder('50000000000000000001')?.image_complete_count).toBe(4);
  }, 40_000);

  it('collects when detail, snapshot and print pages do not expose an account nickname', async () => {
    const fixture = await makeFixture('inner-pages-no-account');
    await login(fixture);
    fixture.collector.start('one-order');
    expect(await waitTerminal(fixture.collector)).toBe('COMPLETED_WITH_REVIEW');
    expect(fixture.db.getOrder('50000000000000000001')).toMatchObject({
      collection_status: 'COLLECTED_COMPLETE',
      last_error: null
    });
    expect(fixture.collector.snapshot().pauseReason).toBeNull();
  }, 40_000);

  it('collects from the current class-based detail structure after legacy selectors disappear', async () => {
    const fixture = await makeFixture('real-detail-no-account');
    await login(fixture);
    fixture.collector.start('one-order');
    expect(await waitTerminal(fixture.collector)).toBe('COMPLETED_WITH_REVIEW');
    expect(fixture.db.getOrder('50000000000000000001')).toMatchObject({
      product_line_count: 4,
      image_complete_count: 4,
      collection_status: 'COLLECTED_COMPLETE'
    });
  }, 40_000);

  it('finishes cleanly when no scanned order is eligible', async () => {
    const fixture = await makeFixture('no-eligible');
    await login(fixture);
    fixture.collector.start('one-order');
    expect(await waitTerminal(fixture.collector)).toBe('COMPLETED');
    expect(fixture.collector.snapshot().lastStableMessage).toContain('最近7天没有尚未处理的可测试订单');
    expect(fixture.collector.snapshot().summary).toMatchObject({ collectedComplete: 0, failed: 0 });
    expect(fs.readdirSync(fixture.collector.config.paths.staging)).toHaveLength(0);
  });

  it('feeds Collector numeric output directly into the unchanged JC image mapper', async () => {
    const moduleUrl = pathToFileURL(path.resolve(process.cwd(), '..', '..', 'lib', 'source-image-reconciliation.ts')).href;
    const mapperModule = await import(/* @vite-ignore */ moduleUrl) as {
      planSourceImageMapping: (
        assets: Array<{ filename: string; buffer: Buffer }>,
        sequences: number[]
      ) => { mapped: Map<number, { mappingReason: string }> };
    };
    const files = ['1.jpg', '2.png', '3.webp', '4.jpeg'];
    const plan = mapperModule.planSourceImageMapping(
      files.map((filename) => ({ filename, buffer: Buffer.from(`verified-${filename}`) })),
      [1, 2, 3, 4]
    );
    expect([...plan.mapped.keys()]).toEqual([1, 2, 3, 4]);
    expect([...plan.mapped.values()].map((asset) => asset.mappingReason)).toEqual([
      'numeric_exact', 'numeric_exact', 'numeric_exact', 'numeric_exact'
    ]);
  });

  it('keeps prior artifacts unchanged and selects the next unprocessed order on rerun', async () => {
    const fixture = await makeFixture();
    await login(fixture);
    await startEventually(fixture.collector, 'one-order');
    await waitTerminal(fixture.collector);
    const dir = path.join(fixture.collector.config.systemOrderRoot, '系统订单 1');
    const before = Object.fromEntries(fs.readdirSync(dir).map((name) => [name, fs.statSync(path.join(dir, name)).mtimeMs]));
    await startEventually(fixture.collector, 'one-order');
    await waitTerminal(fixture.collector);
    const after = Object.fromEntries(fs.readdirSync(dir).map((name) => [name, fs.statSync(path.join(dir, name)).mtimeMs]));
    expect(after).toEqual(before);
    expect(fixture.db.getSystemOrderAllocation('50000000000000000001')?.system_order_number).toBe(1);
    expect(fixture.db.getSystemOrderAllocation('50000000000000000002')?.system_order_number).toBe(2);
    expect(fixture.collector.systemOrders.audit().nextNumber).toBe(3);
  }, 50_000);

  it('keeps later ordinals stable, retries only image 2, and reuses the verified PDF', async () => {
    const fixture = await makeFixture('image-2-fails-once');
    await login(fixture);
    fixture.collector.start('one-order');
    await waitTerminal(fixture.collector);
    const order = '50000000000000000001';
    const stagingDir = path.join(fixture.collector.config.paths.staging, order);
    expect(fs.readdirSync(stagingDir).sort()).toEqual(['1.jpg', '3.jpg', '4.jpg', `${order}.pdf`].sort());
    const pdfMtime = fs.statSync(path.join(stagingDir, `${order}.pdf`)).mtimeMs;
    await startEventually(fixture.collector, 'retry-failed');
    await waitTerminal(fixture.collector);
    const dir = path.join(fixture.collector.config.systemOrderRoot, '系统订单 1');
    const retryState = await fetch(`http://127.0.0.1:${fixture.fakePort}/api/state`).then((response) => response.json()) as FakeState;
    expect(
      fs.readdirSync(dir).sort(),
      JSON.stringify({ retryState, order: fixture.db.getOrder(order) })
    ).toEqual(['1.jpg', '2.jpg', '3.jpg', '4.jpg', `${order}.pdf`].sort());
    expect(fs.statSync(path.join(dir, `${order}.pdf`)).mtimeMs).toBe(pdfMtime);
    const fakeState = await fetch(`http://127.0.0.1:${fixture.fakePort}/api/state`).then((response) => response.json()) as FakeState;
    expect(fakeState.imageRequests[`${order}:1`]).toBe(2);
    expect(fakeState.imageRequests[`${order}:2`]).toBe(4);
    expect(fakeState.imageRequests[`${order}:3`]).toBe(2);
    expect(fakeState.imageRequests[`${order}:4`]).toBe(2);
  }, 50_000);

  it('reuses all eight verified images during a PDF-only retry and publishes split reordered print output', async () => {
    const fixture = await makeFixture('split-print-missing');
    await login(fixture);
    fixture.collector.start('one-order');
    await waitTerminal(fixture.collector);
    const order = '50000000000000000001';
    expect(fixture.db.getOrder(order)).toMatchObject({
      collection_status: 'REVIEW_REQUIRED',
      image_complete_count: 8,
      pdf_status: 'FAILED',
      last_error: 'PRINT_PAGE_STRUCTURE_UNKNOWN'
    });
    const before = await fetch(`http://127.0.0.1:${fixture.fakePort}/api/state`)
      .then((response) => response.json()) as FakeState;
    fixture.db.db.prepare(`
      UPDATE orders
      SET detail_url=REPLACE(detail_url, 'split-print-missing', 'split-print-reordered'),
          last_error='PRINT_PAGE_STRUCTURE_UNKNOWN'
      WHERE order_number=?
    `).run(order);
    await expect.poll(
      () => fixture.collector.start('rescan-order', order).accepted,
      { timeout: 3_000, interval: 25 }
    ).toBe(true);
    await waitTerminal(fixture.collector);
    const after = await fetch(`http://127.0.0.1:${fixture.fakePort}/api/state`)
      .then((response) => response.json()) as FakeState;
    expect(after.imageRequests).toEqual(before.imageRequests);
    expect(fixture.db.getOrder(order)).toMatchObject({
      collection_status: 'COLLECTED_COMPLETE',
      image_complete_count: 8,
      pdf_status: 'COMPLETE',
      complete: 1,
      last_error: null
    });
    const output = path.join(fixture.collector.config.systemOrderRoot, '系统订单 1');
    expect(stagingImportShape(output)).toMatchObject({ valid: true });
    expect(fs.readdirSync(output).filter((name) => /^\d+\.jpg$/.test(name)).sort()).toEqual(
      ['1.jpg', '2.jpg', '3.jpg', '4.jpg', '5.jpg', '6.jpg', '7.jpg', '8.jpg']
    );
  }, 50_000);

  it('runs one read-only print diagnostic, deduplicates double clicks, and blocks collection', async () => {
    const fixture = await makeFixture('split-print-missing');
    await login(fixture);
    fixture.collector.start('one-order');
    await waitTerminal(fixture.collector);
    // A terminal status is published before asynchronous browser cleanup completes.
    await expect.poll(() => fixture.collector.snapshot().runActive, { timeout: 5000 }).toBe(false);
    const order = '50000000000000000001';
    const beforeDatabase = collectorDiagnosticDatabaseSnapshot(fixture.db, order);
    const beforeRemote = await fetch(`http://127.0.0.1:${fixture.fakePort}/api/state`)
      .then((response) => response.json()) as FakeState;
    const first = fixture.collector.exportPrintDiagnostic(order);
    const second = fixture.collector.exportPrintDiagnostic(order);
    expect(second).toBe(first);
    expect(fixture.collector.snapshot()).toMatchObject({
      diagnosticActive: true,
      diagnosticOrder: order
    });
    expect(fixture.collector.start('retry-failed')).toMatchObject({ accepted: false });
    const result = await first;
    expect(result.mismatchReasons).toContain('EXPECTED_8_DETECTED_0');
    expect(fixture.collector.snapshot().diagnosticActive).toBe(false);
    expect(fixture.collector.latestPrintDiagnostic(order)?.outputDirectory).toBe(
      result.outputDirectory
    );
    expect(fs.readdirSync(result.outputDirectory).sort()).toEqual([
      'hashes.json',
      'print-product-area.png',
      'product-structure.json',
      'readiness-timeline.json',
      'sanitized-print-page.html',
      'selector-summary.json',
      'summary.json'
    ]);
    expect(fs.readdirSync(result.outputDirectory).some((name) => /\.pdf$/i.test(name))).toBe(false);
    const afterRemote = await fetch(`http://127.0.0.1:${fixture.fakePort}/api/state`)
      .then((response) => response.json()) as FakeState;
    expect(afterRemote.imageRequests).toEqual(beforeRemote.imageRequests);
    expect(afterRemote.printButtonClicks).toBe(beforeRemote.printButtonClicks);
    expect(collectorDiagnosticDatabaseSnapshot(fixture.db, order)).toEqual(beforeDatabase);
    expect(fixture.db.getSystemOrderAllocation(order)).toBeNull();
  }, 50_000);

  it('reuses verified images when a PDF-only content mismatch is fixed and retried', async () => {
    const fixture = await makeFixture('pdf-product-count-mismatch');
    await login(fixture);
    fixture.collector.start('one-order');
    await waitTerminal(fixture.collector);
    const order = '50000000000000000001';
    expect(fixture.db.getOrder(order)).toMatchObject({
      collection_status: 'REVIEW_REQUIRED',
      image_complete_count: 4,
      pdf_status: 'FAILED',
      last_error: 'PDF_PRODUCT_COUNT_MISMATCH'
    });
    const before = await fetch(`http://127.0.0.1:${fixture.fakePort}/api/state`)
      .then((response) => response.json()) as FakeState;
    fixture.db.db.prepare(`
      UPDATE orders
      SET detail_url=REPLACE(detail_url, 'pdf-product-count-mismatch', ''),
          last_error='PDF_PRODUCT_COUNT_MISMATCH'
      WHERE order_number=?
    `).run(order);
    await expect.poll(
      () => fixture.collector.start('rescan-order', order).accepted,
      { timeout: 3_000, interval: 25 }
    ).toBe(true);
    await waitTerminal(fixture.collector);
    const after = await fetch(`http://127.0.0.1:${fixture.fakePort}/api/state`)
      .then((response) => response.json()) as FakeState;
    expect(after.imageRequests).toEqual(before.imageRequests);
    expect(fixture.db.getOrder(order)).toMatchObject({
      collection_status: 'COLLECTED_COMPLETE',
      image_complete_count: 4,
      pdf_status: 'COMPLETE',
      complete: 1,
      last_error: null
    });
    expect(stagingImportShape(path.join(
      fixture.collector.config.systemOrderRoot,
      '系统订单 1'
    ))).toMatchObject({ valid: true });
  }, 50_000);

  it('continues tracking an old waiting-shipment order and collects it when detail becomes shipped', async () => {
    const fixture = await makeFixture('historical-shipped');
    fixture.db.upsertSummary({
      orderNumber: '50000000000000000004',
      orderTime: new Date(Date.now() - 8 * 86_400_000).toISOString().replace('T', ' ').slice(0, 19),
      rawStatus: '待发货',
      normalizedStatus: 'WAITING_SHIPMENT',
      detailUrl: `http://127.0.0.1:${fixture.fakePort}/order/detail?order_id=50000000000000000004&scenario=historical-shipped`
    });
    await login(fixture);
    fixture.collector.start('collect');
    await waitTerminal(fixture.collector);
    const old = fixture.db.getOrder('50000000000000000004');
    expect(old?.normalized_status).toBe('READY_TO_COLLECT');
    expect(old?.collection_status).toBe('COLLECTED_COMPLETE');
  }, 50_000);

  it('has no historical tracking set after an operational reset', async () => {
    const fixture = await makeFixture();
    expect(fixture.db.historicalTracked()).toHaveLength(0);
  });

  it('blocks an account switch', async () => {
    const fixture = await makeFixture();
    await login(fixture, 'ACCOUNT_A');
    fixture.collector.start('scan-only');
    await waitTerminal(fixture.collector);
    const { listPage } = await fixture.collector.browser.open();
    await listPage.goto(`http://127.0.0.1:${fixture.fakePort}/fake/login?account=ACCOUNT_B`);
    await listPage.waitForSelector('[data-collector-account="ACCOUNT_B"]');
    fixture.collector.start('scan-only');
    expect(await waitTerminal(fixture.collector)).toBe('PAUSED');
    expect(fixture.collector.snapshot().pauseReason).toBe('ACCOUNT_SWITCH_BLOCKED');
  });
});
