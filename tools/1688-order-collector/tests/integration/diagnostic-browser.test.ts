import fs from 'node:fs';
import type { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CollectorBrowser } from '../../src/browser.js';
import { loadConfig, type CollectorConfig } from '../../src/config.js';
import {
  CollectorDiagnostics,
  runWithCollectorDiagnostics,
  type DiagnosticEvidence
} from '../../src/diagnostics.js';
import { startFake1688 } from '../../src/fake-server.js';

describe('Collector browser diagnostic seams', () => {
  let root: string;
  let fake: Awaited<ReturnType<typeof startFake1688>>;
  let baseUrl: string;
  let browser: CollectorBrowser;
  let collectorConfig: CollectorConfig;
  let stalls: DiagnosticEvidence[];

  async function openBrowser(): Promise<Page> {
    const opened = await runWithCollectorDiagnostics(browserDiagnostics, () => browser.open());
    await opened.listPage.waitForLoadState('load');
    return opened.listPage;
  }

  let browserDiagnostics: CollectorDiagnostics;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-diagnostic-seam-'));
    fake = await startFake1688(0);
    baseUrl = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
    const initialUrl = `${baseUrl}/order/buyer_order_list.htm?access_token=DIAG_PRIVATE_TOKEN&orderId=DIAG_PRIVATE_ID`;
    collectorConfig = loadConfig({
      COLLECTOR_DATA_ROOT: root,
      SYSTEM_ORDER_ROOT: path.join(root, 'system-orders'),
      COLLECTOR_1688_BASE_URL: baseUrl,
      COLLECTOR_ORDER_LIST_URL: initialUrl,
      COLLECTOR_HEADLESS: '1',
      COLLECTOR_POLL_INTERVAL_MS: '10',
      COLLECTOR_ORDER_LIST_TIMEOUT_MS: '2000'
    });
    browser = new CollectorBrowser(collectorConfig);
    stalls = [];
    browserDiagnostics = new CollectorDiagnostics('browser-seam', (evidence) => stalls.push(evidence));
    browser.setDiagnosticRun(browserDiagnostics);
  });

  afterEach(async () => {
    try {
      await browser.close();
    } finally {
      browser.setDiagnosticRun(null);
      browserDiagnostics.dispose();
      await new Promise<void>((resolve) => fake.close(() => resolve()));
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('observes a stalled persistent-context launch without taking ownership of that promise', async () => {
    const preparedContext = await chromium.launchPersistentContext(path.join(root, 'prepared-profile'), {
      headless: true
    });
    let releaseLaunch!: (value: BrowserContext) => void;
    const launch = vi.spyOn(chromium, 'launchPersistentContext').mockImplementation(
      () => new Promise<BrowserContext>((resolve) => { releaseLaunch = resolve; })
    );
    collectorConfig.orderListTimeoutMs = 30;
    let settled = false;
    const pending = runWithCollectorDiagnostics(browserDiagnostics, () => browser.open())
      .then(() => { settled = true; });

    await expect.poll(() => stalls.length, { timeout: 5_000, interval: 10 }).toBe(1);
    expect(stalls[0]).toMatchObject({
      trigger: 'OPERATION_STALLED',
      lastStartedCheckpoint: 'BROWSER_OPEN_CONTEXT_LAUNCH_START',
      currentOperation: 'BROWSER_OPEN_CONTEXT_LAUNCH',
      browserOpen: false
    });
    expect(settled).toBe(false);
    launch.mockRestore();
    collectorConfig.orderListTimeoutMs = 2000;
    releaseLaunch(preparedContext);
    await pending;
    expect(settled).toBe(true);
  });

  it('captures order-list navigation and snapshot stalls at their real Playwright seams', async () => {
    const openedPage = await openBrowser();
    collectorConfig.orderListTimeoutMs = 40;
    let releaseNavigation!: () => void;
    const goto = vi.spyOn(openedPage, 'goto').mockImplementation(() => new Promise((resolve) => {
      releaseNavigation = () => resolve(null);
    }));
    const navigation = runWithCollectorDiagnostics(browserDiagnostics, () => browser.safeNavigate(
      openedPage,
      `${baseUrl}/order/buyer_order_list.htm?blocked=1&access_token=DIAG_PRIVATE_TOKEN`,
      'ALL_ORDERS_TAB',
      '全部订单'
    ));
    await expect.poll(() => stalls.length, { timeout: 5_000, interval: 10 }).toBe(1);
    expect(stalls[0]).toMatchObject({
      lastStartedCheckpoint: 'ORDER_LIST_NAVIGATION_START',
      stalledOperation: 'ORDER_LIST_NAVIGATION'
    });
    releaseNavigation();
    await navigation;
    goto.mockRestore();

    browserDiagnostics.dispose();
    browserDiagnostics = new CollectorDiagnostics('snapshot-stall', (evidence) => stalls.push(evidence));
    browser.setDiagnosticRun(browserDiagnostics);
    collectorConfig.orderListTimeoutMs = 40;
    let releaseEvaluateAll!: () => void;
    const originalLocator = openedPage.locator.bind(openedPage);
    let intercepted = false;
    const restoreLocator = vi.spyOn(openedPage, 'locator').mockImplementation((selector, options) => {
      const locator = originalLocator(selector, options);
      if (selector !== '[data-order-card], [data-testid="order-card"], order-item' || intercepted) return locator;
      intercepted = true;
      return new Proxy(locator, {
        get(target, property, receiver) {
          if (property === 'evaluateAll') {
            return (...args: unknown[]) => new Promise<unknown>((resolve, reject) => {
              releaseEvaluateAll = () => {
                const method = Reflect.get(target, property, target) as (...values: unknown[]) => Promise<unknown>;
                void method.apply(target, args).then(resolve, reject);
              };
            });
          }
          const value = Reflect.get(target, property, receiver) as unknown;
          return typeof value === 'function' ? value.bind(target) : value;
        }
      }) as typeof locator;
    });
    const snapshot = runWithCollectorDiagnostics(browserDiagnostics, () => browser.readOrderListSnapshot(openedPage));
    await expect.poll(() => stalls.length, { timeout: 5_000, interval: 10 }).toBe(2);
    expect(stalls[1]).toMatchObject({
      lastStartedCheckpoint: 'ORDER_LIST_SNAPSHOT_START',
      currentOperation: 'ORDER_LIST_SNAPSHOT'
    });
    await expect.poll(() => Boolean(releaseEvaluateAll)).toBe(true);
    releaseEvaluateAll();
    await snapshot;
    restoreLocator.mockRestore();
  });

  it('observes a stalled order-page signals evaluation without changing its eventual result', async () => {
    const openedPage = await openBrowser();
    collectorConfig.orderListTimeoutMs = 40;
    let releaseEvaluate!: () => void;
    const originalEvaluate = openedPage.evaluate.bind(openedPage);
    openedPage.evaluate = (() => new Promise<unknown>((resolve) => {
      releaseEvaluate = () => resolve({
        readyState: 'complete', auth: false, challenge: false, loadingText: false,
        empty: false, loading: 0, allOrders: true
      });
    })) as typeof openedPage.evaluate;
    const snapshot = {
      page: 1, pageSize: 100, total: 0, totalKnown: true, orderCardCount: 0, orderIds: [],
      firstOrderId: null, lastOrderId: null, generation: 'test', signature: 'empty'
    };
    const signals = runWithCollectorDiagnostics(browserDiagnostics, () =>
      browser.detectOrderPageReady(openedPage, snapshot));
    await expect.poll(() => stalls.length, { timeout: 5_000, interval: 10 }).toBe(1);
    expect(stalls[0]).toMatchObject({
      lastStartedCheckpoint: 'ORDER_PAGE_SIGNALS_START',
      currentOperation: 'ORDER_PAGE_SIGNALS'
    });
    releaseEvaluate();
    await signals;
    openedPage.evaluate = originalEvaluate as typeof openedPage.evaluate;
  });

  it('records only bounded, sanitized lifecycle evidence from registered page listeners', async () => {
    const openedPage = await openBrowser();
    (openedPage as unknown as EventEmitter).emit('crash');
    (openedPage as unknown as EventEmitter).emit('pageerror', new TypeError('DIAG_PRIVATE_TOKEN customer text'));
    const crashEvidence = browserDiagnostics.evidence('RUN_FAILED');
    expect(crashEvidence.lifecycle.some((event) => event.type === 'PAGE_CRASHED')).toBe(true);
    expect(crashEvidence.lifecycle).toContainEqual(expect.objectContaining({
      type: 'PAGE_ERROR', errorCode: 'PAGE_ERROR', errorType: 'TypeError'
    }));
    expect(JSON.stringify(crashEvidence)).not.toContain('DIAG_PRIVATE_TOKEN');
    await browser.pageForWork();
    await browser.closeWorkPage();
    for (let index = 0; index < 24; index += 1) {
      await openedPage.goto(`${baseUrl}/order/buyer_order_list.htm?token=DIAG_PRIVATE_TOKEN_${index}`);
    }
    await openedPage.route('**/request-failure*', (route) => route.abort('failed'));
    await expect(browser.safeNavigate(
      openedPage,
      `${baseUrl}/request-failure?access_token=DIAG_PRIVATE_TOKEN&orderId=DIAG_PRIVATE_ID`,
      'ALL_ORDERS_TAB',
      '全部订单'
    )).rejects.toBeTruthy();
    const beforeBound = browserDiagnostics.evidence('RUN_FAILED');
    expect(beforeBound.lifecycle.some((event) => event.type === 'MAIN_FRAME_REQUEST_FAILED')).toBe(true);
    expect(beforeBound.pageCrashed).toBe(true);
    expect(beforeBound.pageClosed).toBe(false);
    expect(JSON.stringify(beforeBound)).not.toMatch(/DIAG_PRIVATE_TOKEN|DIAG_PRIVATE_ID|access_token|orderId=/);

    const evidence = browserDiagnostics.evidence('RUN_FAILED');
    expect(evidence.lifecycle).toHaveLength(50);
    const serialized = JSON.stringify(evidence);
    expect(serialized).not.toMatch(/DIAG_PRIVATE_TOKEN|DIAG_PRIVATE_ID|access_token|orderId=/);
    expect(serialized).toContain('[redacted]');
    browser.setDiagnosticRun(null);
    const detachedEvidence = browserDiagnostics.evidence('RUN_FAILED');
    (openedPage as unknown as EventEmitter).emit('crash');
    expect(browserDiagnostics.evidence('RUN_FAILED').lifecycle).toEqual(detachedEvidence.lifecycle);
  });

  it('isolates a late old run operation from the next run diagnostics', async () => {
    const openedPage = await openBrowser();
    let releaseEvaluateAll!: () => void;
    const originalLocator = openedPage.locator.bind(openedPage);
    let intercepted = false;
    const restoreLocator = vi.spyOn(openedPage, 'locator').mockImplementation((selector, options) => {
      const locator = originalLocator(selector, options);
      if (selector !== '[data-order-card], [data-testid="order-card"], order-item' || intercepted) return locator;
      intercepted = true;
      return new Proxy(locator, {
        get(target, property, receiver) {
          if (property === 'evaluateAll') {
            return (...args: unknown[]) => new Promise<unknown>((resolve, reject) => {
              releaseEvaluateAll = () => {
                const method = Reflect.get(target, property, target) as (...values: unknown[]) => Promise<unknown>;
                void method.apply(target, args).then(resolve, reject);
              };
            });
          }
          const value = Reflect.get(target, property, receiver) as unknown;
          return typeof value === 'function' ? value.bind(target) : value;
        }
      }) as typeof locator;
    });
    const oldDiagnostics = browserDiagnostics;
    const oldRead = runWithCollectorDiagnostics(oldDiagnostics, () => browser.readOrderListSnapshot(openedPage));
    await expect.poll(() => Boolean(releaseEvaluateAll), { timeout: 2_000 }).toBe(true);

    const nextStalls: DiagnosticEvidence[] = [];
    const nextDiagnostics = new CollectorDiagnostics('next-run', (evidence) => nextStalls.push(evidence));
    oldDiagnostics.dispose();
    browser.setDiagnosticRun(nextDiagnostics);
    browserDiagnostics = nextDiagnostics;
    releaseEvaluateAll();
    await oldRead;
    restoreLocator.mockRestore();
    expect(nextDiagnostics.evidence('RUN_FAILED').lastStartedCheckpoint).toBeNull();
    await runWithCollectorDiagnostics(nextDiagnostics, () => browser.readOrderListSnapshot(openedPage));

    expect(nextDiagnostics.evidence('RUN_FAILED')).toMatchObject({
      lastStartedCheckpoint: 'ORDER_LIST_SNAPSHOT_START',
      currentOperation: null
    });
    expect(nextStalls).toEqual([]);
  });
});
