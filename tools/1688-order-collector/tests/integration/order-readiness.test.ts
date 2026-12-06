import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CollectorBrowser } from '../../src/browser.js';
import { loadConfig } from '../../src/config.js';

const url = 'http://127.0.0.1:19999/order/buyer_order_list.htm';
const pagination = '<q-pagination style="display:block" current="1" pagesize="100" total="1">1</q-pagination>';
const card = '<div data-order-card data-order-number="123456789012">订单</div>';
let browser: Browser;
let page: Page;
let detector: CollectorBrowser;
beforeAll(async () => { browser = await chromium.launch({ headless: true }); });
beforeEach(async () => {
  page = await browser.newPage();
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<title>已买到的货品</title>' }));
  await page.goto(url);
  detector = new CollectorBrowser(loadConfig({
    COLLECTOR_1688_BASE_URL: 'http://127.0.0.1:19999', COLLECTOR_ORDER_LIST_URL: url,
    COLLECTOR_POLL_INTERVAL_MS: '10', COLLECTOR_ORDER_LIST_TIMEOUT_MS: '250'
  }));
});
afterEach(async () => { await page.close(); });
afterAll(async () => { await browser.close(); });

describe('order page readiness recovery', () => {
  it('reuses only page one of the unfiltered all-orders tab', async () => {
    const navigation = vi.spyOn(detector, 'safeNavigate').mockResolvedValue();
    await page.setContent(pagination + '<div class="menu-item active">全部订单</div>');
    expect(await detector.ensureAllOrdersPage(page)).toBe(false);
    expect(navigation).not.toHaveBeenCalled();
    await page.locator('q-pagination').evaluate(node => node.setAttribute('current', '2'));
    expect(await detector.ensureAllOrdersPage(page)).toBe(true);
    expect(navigation).toHaveBeenCalledOnce();
  });
  it('accepts legacy cards and current shadow hosts with tracker IDs', async () => {
    await page.setContent(pagination + card);
    expect((await detector.detectOrderPageReady(page)).evidence.status).toBe('READY_WITH_ORDERS');
    await page.setContent('<app-root></app-root>');
    await page.evaluate(({ pagination }) => {
      const root = document.querySelector('app-root')!.attachShadow({ mode: 'open' });
      root.innerHTML = pagination + '<order-item data-tracker-args="orderId=123456789012"></order-item>';
      root.querySelector('order-item')!.attachShadow({ mode: 'open' }).innerHTML = '<div>订单卡</div>';
    }, { pagination });
    const ready = await detector.waitForStableOrderList(page, { step: 'test' });
    expect(ready.readinessStatus).toBe('READY_WITH_ORDERS');
    expect(ready.orderIds).toEqual(['123456789012']);
  });

  it.each([
    ['<div>请先登录</div>', 'AUTH_REQUIRED'],
    ['<div>滑块验证</div>', 'BLOCKED_OR_CHALLENGE'],
    ['<div>订单加载中</div>', 'NOT_READY']
  ])('classifies visible ordinary markup: %s', async (html, status) => {
    await page.setContent(html);
    expect((await detector.detectOrderPageReady(page)).evidence.status).toBe(status);
  });

  it('A: does not treat unrelated visible empty copy as an empty order list', async () => {
    await page.setContent('<div>暂无订单</div>');
    expect((await detector.detectOrderPageReady(page)).evidence.status).toBe('NOT_READY');
  });

  it('B: waits past transient empty copy until all 100 real cards render', async () => {
    await page.setContent(
      '<title>已买到的货品</title>' + pagination.replace('total="1"', 'total="100"') +
      '<div class="menu-item active">全部订单</div>' +
      '<div data-order-list-container aria-busy="false"><div>暂无订单</div></div>'
    );
    expect((await detector.detectOrderPageReady(page)).evidence.status).toBe('NOT_READY');

    let settled = false;
    const pending = detector.waitForStableOrderList(page, { step: 'transient-empty', timeoutMs: 1_000 })
      .then((snapshot) => { settled = true; return snapshot; });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(settled).toBe(false);
    const cards = Array.from({ length: 100 }, (_, index) =>
      `<div data-order-card data-order-number="${String(80000000000000000000n + BigInt(index))}">订单</div>`
    ).join('');
    await page.locator('[data-order-list-container]').evaluate((container, html) => {
      container.innerHTML = html;
    }, cards);

    expect(await pending).toMatchObject({ readinessStatus: 'READY_WITH_ORDERS', orderCardCount: 100 });
  });

  it('C: accepts an explicitly empty active order list with validated zero pagination total', async () => {
    await page.setContent(
      '<title>已买到的货品</title>' + pagination.replace('total="1"', 'total="0"') +
      '<div class="menu-item active">全部订单</div>' +
      '<div data-order-list-container aria-busy="false"><div>暂无订单</div></div>'
    );
    expect((await detector.detectOrderPageReady(page)).evidence.status).toBe('READY_EMPTY');
  });

  it('does not mistake a zero-total shell, hidden login text, or partial IDs for readiness', async () => {
    await page.setContent('<title>已买到的货品</title><div data-order-list-container></div>' + pagination.replace('total="1"', 'total="0"'));
    expect((await detector.detectOrderPageReady(page)).evidence.status).toBe('NOT_READY');
    await page.setContent(pagination + card + '<div style="display:none">请登录</div>');
    expect((await detector.detectOrderPageReady(page)).evidence.status).toBe('READY_WITH_ORDERS');
    await page.setContent(pagination + card + '<div data-order-card>未完整渲染</div>');
    expect((await detector.detectOrderPageReady(page)).evidence.status).toBe('NOT_READY');
  });

  it('rejects a stable partial page when pagination promises more cards', async () => {
    await page.setContent(pagination.replace('total="1"', 'total="100"') + card);
    expect((await detector.detectOrderPageReady(page)).evidence.status).toBe('NOT_READY');
    await expect(detector.waitForStableOrderList(page, { step: 'partial' })).rejects.toThrow('ORDER_PAGE_TIMEOUT');
    await page.locator('q-pagination').evaluate(node => node.setAttribute('total', '1'));
    expect((await detector.waitForStableOrderList(page, { step: 'complete' })).readinessStatus).toBe('READY_WITH_ORDERS');
  });

  it('P2-03 waits through 10 -> 10 -> 10 -> 100 when total is missing, even if aria-busy is false', async () => {
    await page.setContent(pagination.replace('total="1"', '') + '<div data-order-list-container aria-busy="false"></div>');
    const renderCards = (count: number) => page.locator('[data-order-list-container]').evaluate((container, size) => {
      container.innerHTML = Array.from({ length: size }, (_, index) =>
        `<div data-order-card data-order-number="${BigInt('80000000000000000000') + BigInt(index)}">订单</div>`
      ).join('');
    }, count);
    await renderCards(10);
    expect((await detector.detectOrderPageReady(page)).evidence).toMatchObject({
      status: 'NOT_READY', totalKnown: false, missingSignals: expect.arrayContaining(['card-set-complete'])
    });
    const samples: number[] = [];
    detector.setHooks({ onProgress: value => samples.push(value.orderCardCount) });
    let settled = false;
    const pending = detector.waitForStableOrderList(page, { step: 'progressive', timeoutMs: 3000 })
      .then(value => { settled = true; return value; });
    await expect.poll(() => settled || samples.length >= 3).toBe(true);
    expect(settled).toBe(false);
    expect(samples.slice(0, 3)).toEqual([10, 10, 10]);
    await renderCards(100);
    expect(await pending).toMatchObject({ readinessStatus: 'READY_WITH_ORDERS', totalKnown: false, orderCardCount: 100 });
  });

  it('rejects wrong routes and ends persistent loading with explicit timeout evidence', async () => {
    await page.goto('http://127.0.0.1:19999/wrong-page');
    expect((await detector.detectOrderPageReady(page)).evidence.status).toBe('WRONG_PAGE');
    await page.goto(url);
    await page.setContent('<div>订单加载中</div>');
    const failures: unknown[] = [];
    detector.setHooks({ onReadinessFailure: value => failures.push(value) });
    await expect(detector.waitForStableOrderList(page, { step: 'loading' })).rejects.toThrow('ORDER_PAGE_TIMEOUT');
    expect(failures).toEqual([expect.objectContaining({ status: 'TIMEOUT', orderCardCount: 0, finalErrorCode: 'ORDER_PAGE_TIMEOUT' })]);
  });
});
