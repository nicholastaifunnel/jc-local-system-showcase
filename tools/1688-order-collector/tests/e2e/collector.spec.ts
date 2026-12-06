import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { CollectorDatabase } from '../../src/database.js';

interface ManifestShape {
  collectionStatus: string;
  productLines: Array<{ finalImageFilename: string | null }>;
}

async function api(page: import('@playwright/test').Page, route: string, body: unknown = {}) {
  return await page.evaluate(async ({ route, body }) => {
    const response = await fetch(route, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    return await response.json();
  }, { route, body });
}

async function waitStatus(page: import('@playwright/test').Page, pattern: RegExp) {
  await expect.poll(async () => {
    const response = await page.request.get('/api/status');
    const runtime = (await response.json()).runtime as { status: string; runActive: boolean };
    return runtime.runActive && /COMPLETED|FAILED/.test(runtime.status)
      ? 'RUN_ACTIVE'
      : runtime.status;
  }, { timeout: 35_000 }).toMatch(pattern);
}

async function collectOneAfterScenario(
  page: import('@playwright/test').Page,
  scenario: string
): Promise<Record<string, unknown>> {
  if (page.url() === 'about:blank') await page.goto('/');
  await page.request.post(`http://127.0.0.1:3868/api/scenario?value=${encodeURIComponent(scenario)}`);
  const previous = await page.request.get('/api/status').then((response) => response.json());
  await page.getByRole('button', { name: '测试收集 1 单' }).click();
  await expect.poll(async () => {
    const current = await page.request.get('/api/status').then((response) => response.json());
    return current.runtime.runId !== previous.runtime.runId &&
      !current.runtime.runActive &&
      /COMPLETED|FAILED/.test(current.runtime.status);
  }, { timeout: 35_000 }).toBe(true);
  return await page.request.get('/api/status').then((response) => response.json());
}

test.describe.serial('Collector management page and Fake 1688', () => {
  test('install/start launchers and management controls are present', async ({ page }) => {
    const toolRoot = path.resolve(process.cwd());
    expect(fs.readFileSync(path.join(toolRoot, 'install.bat'), 'utf8')).toContain('playwright install chromium');
    const startScript = fs.readFileSync(path.join(toolRoot, 'start-1688-collector.bat'), 'utf8');
    expect(startScript).toContain('1688_COLLECTOR_PORT');
    expect(startScript).toContain('npm run build');
    expect(fs.readFileSync(path.join(toolRoot, 'src', 'open-existing.mjs'), 'utf8'))
      .toContain('OUTDATED_COLLECTOR_RUNNING');
    await page.goto('/');
    await expect(page.getByRole('heading', { name: '1688 已发货订单收集器' })).toBeVisible();
    for (const label of ['开始收集','只扫描不下载','测试收集 1 单','暂停','继续','打开 1688']) {
      await expect(page.getByRole('button', { name: label })).toBeVisible();
    }
    await expect(page.getByRole('button', { name: '打开系统订单文件夹' }).first()).toBeVisible();
    await expect(page.locator('.primary-panel')).toHaveCount(3);
    await expect(page.locator('#advanced')).not.toHaveAttribute('open', '');
    await page.locator('#advanced summary').click();
    for (const label of ['只重试失败','打开 staging','清理已完成运行日志','预览清理过期失败证据','确认清理过期失败证据']) {
      await expect(page.getByRole('button', { name: label })).toBeVisible();
    }
    await expect(page.getByText('正式输出目录').locator('..')).toContainText(
      process.env.COLLECTOR_E2E_SYSTEM_ORDER_ROOT!
    );
    await expect(page.getByText('Collector 版本').locator('..')).toContainText('test-build');
    await expect(page.getByText('下一个系统订单').locator('..')).toContainText('系统订单 1');
    await expect(page.getByText('索引存储').locator('..')).toContainText('Collector内部资料');
    expect(fs.existsSync(path.join(
      process.env.COLLECTOR_E2E_SYSTEM_ORDER_ROOT!,
      '.jc-system-order-index.json'
    ))).toBe(false);
    await expect(page.locator('.run-panel').getByText('Collector 已就绪，目前没有运行中的任务。')).toBeVisible();
    await expect(page.locator('.run-panel').getByText('最旧订单 → 最新订单')).toBeVisible();
    await expect(page.locator('#order-count')).toHaveText(
      /^\d+ 笔｜表格：最新优先｜收集：最旧优先$/
    );
    await expect(page.locator('#advanced summary')).toContainText('高级诊断');
    await expect(page.getByText('独立工具 · 用户主动启动 · 不会自动写入 JC 正式系统'))
      .toHaveCount(0);
  });

  test('first run waits for manual login, then scan works after Fake login', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: '只扫描不下载' }).click();
    await waitStatus(page, /LOGIN_REQUIRED/);
    await expect(page.getByText('请在 1688 专用窗口完成扫码登录。')).toBeVisible();
    await api(page, '/api/test/fake-login', { account: 'ACCOUNT_A' });
    await page.getByRole('button', { name: '只扫描不下载' }).click();
    await waitStatus(page, /COMPLETED/);
    await expect(page.getByText('ACCOUNT_A', { exact: true })).toBeVisible();
    await expect(page.getByText('等待扫码')).toHaveCount(0);
    await expect(page.locator('.order-number').filter({ hasText: /^50000000000000000001$/ }).first()).toBeVisible();
    await expect(page.getByText('待收货', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('待付款', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('交易关闭', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('状态未知', { exact: true }).first()).toBeVisible();
    await expect(page.locator('.order-number').filter({ hasText: /^50000000000000000008$/ })).toHaveCount(0);
    await expect(page.getByText('最近 7 天发现').locator('..')).toContainText('100');
    if (!(await page.locator('#advanced').getAttribute('open'))) await page.locator('#advanced summary').click();
    await expect(page.getByText('缓冲页读取').locator('..')).toContainText('200');
    await expect(page.getByText('历史追踪').locator('..')).toContainText('0');
    await expect(page.getByText('每页订单').locator('..')).toContainText('100');
    await expect(page.locator('tbody .date-time').first()).toBeVisible();
    expect(await page.locator('body').innerText()).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/);
    const fakeState = await page.request.get('http://127.0.0.1:3868/api/state').then((response) => response.json());
    expect(fakeState.pageSizeSelections).toContain(100);
  });

  test('color-codes only 1688 status badges on desktop and 390px mobile', async ({ page }) => {
    await page.goto('/');
    const current = await page.request.get('/api/status').then((response) => response.json());
    const base = current.orders[0] as Record<string, unknown>;
    const variants = [
      ['61000000000000000001', 'READY_TO_COLLECT', '待收货', 'COLLECTED_COMPLETE'],
      ['61000000000000000002', 'WAITING_SHIPMENT', '待发货', 'DISCOVERED'],
      ['61000000000000000003', 'CLOSED', '交易关闭', 'FAILED'],
      ['61000000000000000004', 'WAITING_PAYMENT', '待付款', 'REVIEW_REQUIRED'],
      ['61000000000000000005', 'REFUND_REVIEW', '退款需检查', 'SCANNED'],
      ['61000000000000000006', 'UNKNOWN', '状态未知', 'SCANNED'],
      ['61000000000000000007', 'FUTURE_STATUS', 'FUTURE_STATUS', 'SCANNED']
    ] as const;
    const orders = variants.map(([orderNumber, normalizedStatus, rawStatus, collectionStatus]) => ({
      ...base,
      order_number: orderNumber,
      raw_status: rawStatus,
      normalized_status: normalizedStatus,
      collection_status: collectionStatus,
      handled_status: collectionStatus,
      last_error: null
    }));

    await page.route('**/api/status', async (route) => {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ runtime: current.runtime, orders })
      });
    });
    await page.reload();

    const desktopBadge = (orderNumber: string, column: number) => page.locator('tbody tr')
      .filter({ has: page.locator('.order-number', { hasText: orderNumber }) })
      .locator('td').nth(column).locator('.pill');
    const colors = async (locator: import('@playwright/test').Locator) => await locator.evaluate(
      (element) => {
        const style = getComputedStyle(element);
        return { color: style.color, backgroundColor: style.backgroundColor };
      }
    );

    expect(await colors(desktopBadge(variants[0][0], 2))).toEqual({
      color: 'rgb(139, 210, 170)',
      backgroundColor: 'rgb(21, 52, 38)'
    });
    expect(await colors(desktopBadge(variants[1][0], 2))).toEqual({
      color: 'rgb(251, 191, 36)',
      backgroundColor: 'rgba(245, 158, 11, 0.16)'
    });
    expect(await colors(desktopBadge(variants[2][0], 2))).toEqual({
      color: 'rgb(248, 113, 113)',
      backgroundColor: 'rgba(239, 68, 68, 0.16)'
    });
    expect(await colors(desktopBadge(variants[3][0], 2))).toEqual({
      color: 'rgb(147, 197, 253)',
      backgroundColor: 'rgba(59, 130, 246, 0.12)'
    });
    expect(await colors(desktopBadge(variants[4][0], 2))).toEqual({
      color: 'rgb(192, 132, 252)',
      backgroundColor: 'rgba(168, 85, 247, 0.16)'
    });
    for (const [orderNumber] of [variants[5], variants[6]]) {
      expect(await colors(desktopBadge(orderNumber, 2))).toEqual({
        color: 'rgb(203, 213, 225)',
        backgroundColor: 'rgba(100, 116, 139, 0.16)'
      });
    }

    await expect(desktopBadge(variants[0][0], 2)).toHaveText('待收货');
    await expect(desktopBadge(variants[6][0], 2)).toHaveText('FUTURE_STATUS');
    await expect(desktopBadge(variants[0][0], 2)).toHaveCSS('min-height', '24px');
    await expect(desktopBadge(variants[1][0], 2)).toHaveCSS('min-height', '24px');
    expect(await colors(desktopBadge(variants[0][0], 3))).toEqual(
      await colors(desktopBadge(variants[0][0], 2))
    );
    expect(await colors(desktopBadge(variants[1][0], 3))).toEqual({
      color: 'rgb(169, 184, 202)',
      backgroundColor: 'rgb(26, 41, 60)'
    });
    expect(await colors(desktopBadge(variants[3][0], 3))).toEqual({
      color: 'rgb(228, 189, 100)',
      backgroundColor: 'rgb(56, 43, 17)'
    });
    expect(await colors(desktopBadge(variants[2][0], 3))).toEqual({
      color: 'rgb(233, 138, 145)',
      backgroundColor: 'rgb(60, 29, 36)'
    });
    await page.getByRole('button', { name: '待发货', exact: true }).click();
    await expect(page.locator('tbody tr')).toHaveCount(1);
    await expect(page.locator('tbody tr')).toContainText('61000000000000000002');
    await page.getByRole('button', { name: '全部', exact: true }).click();
    await desktopBadge(variants[0][0], 2).locator('xpath=ancestor::tr')
      .getByRole('button', { name: '查看' }).click();
    await expect(page.getByRole('dialog')).toContainText(variants[0][0]);
    await page.getByRole('button', { name: '关闭', exact: true }).click();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('.table-wrap')).toBeHidden();
    await expect(page.locator('#mobile-orders')).toBeVisible();
    const mobileReceipt = page.locator('.order-card')
      .filter({ has: page.locator('.order-number', { hasText: variants[0][0] }) })
      .locator('.order-tone-receipt');
    const mobileFuture = page.locator('.order-card')
      .filter({ has: page.locator('.order-number', { hasText: variants[6][0] }) })
      .locator('.order-tone-neutral');
    await expect(mobileReceipt).toHaveText('待收货');
    await expect(mobileFuture).toHaveText('FUTURE_STATUS');
    expect(await colors(mobileReceipt)).toEqual({
      color: 'rgb(139, 210, 170)',
      backgroundColor: 'rgb(21, 52, 38)'
    });
    expect(await colors(mobileFuture)).toEqual({
      color: 'rgb(203, 213, 225)',
      backgroundColor: 'rgba(100, 116, 139, 0.16)'
    });
    expect((await page.locator('#mobile-orders').boundingBox())!.width).toBeLessThanOrEqual(366);
  });

  test('ordinary completion has one message while review, pause and login notices remain visible', async ({ page }) => {
    const current = await page.request.get('/api/status').then((response) => response.json());
    let runtime = {
      ...current.runtime,
      status: 'COMPLETED',
      runActive: false,
      lastStableMessage: '最近 7 天收集已经结束。',
      lastError: null,
      lastIssue: null,
      pauseReason: null,
      waitProgress: null,
      systemOrders: {
        ...current.runtime.systemOrders,
        warnings: []
      }
    };
    await page.route('**/api/status', async (route) => {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ runtime, orders: current.orders })
      });
    });

    await page.goto('/');
    await expect(page.locator('.run-panel')).toContainText('最近 7 天收集已经结束。');
    await expect(page.locator('#notice')).toBeHidden();

    runtime = {
      ...runtime,
      status: 'COMPLETED_WITH_REVIEW',
      lastStableMessage: '最近 7 天收集已经结束，有订单需要检查。'
    };
    await page.reload();
    await expect(page.locator('#notice')).toBeVisible();
    await expect(page.locator('#notice')).toContainText('有订单需要检查');

    runtime = {
      ...runtime,
      status: 'PAUSED',
      pauseReason: 'LOGIN_EXPIRED',
      lastStableMessage: null
    };
    await page.reload();
    await expect(page.locator('#notice')).toBeVisible();
    await expect(page.locator('#notice')).toContainText('Collector 已暂停');
    await expect(page.locator('#notice')).toContainText('1688 登录已失效');

    runtime = {
      ...runtime,
      status: 'LOGIN_REQUIRED',
      pauseReason: null
    };
    await page.reload();
    await expect(page.locator('#notice')).toBeVisible();
    await expect(page.locator('#notice')).toContainText('请在 1688 专用窗口完成扫码登录');
  });

  test('page size 100 safely falls back to 50, and failure of both pauses', async ({ page }) => {
    await page.request.post('http://127.0.0.1:3868/api/scenario?value=page-size-100-fail');
    await page.goto('/');
    await page.getByRole('button', { name: '只扫描不下载' }).click();
    await waitStatus(page, /COMPLETED/);
    await expect(page.getByText('每页订单', { exact: true }).locator('..')).toContainText('50');
    await expect(page.getByText('每页订单', { exact: true }).locator('..')).toContainText('安全降级');

    await page.request.post('http://127.0.0.1:3868/api/scenario?value=page-size-all-fail');
    await page.getByRole('button', { name: '开始收集' }).click();
    await waitStatus(page, /PAUSED/);
    await expect(page.locator('#notice')).toBeVisible();
    await expect(page.locator('#notice')).toContainText('每页100条与安全降级50条都未能确认');
    await expect(page.locator('#notice')).toContainText('尚未下载或写入文件');

    await page.request.post('http://127.0.0.1:3868/api/scenario?value=');
    await page.getByRole('button', { name: '只扫描不下载' }).click();
    await waitStatus(page, /COMPLETED/);
  });

  test('legacy completed order is shown as handled and one-order collects the next order', async ({ page }) => {
    await page.request.post('http://127.0.0.1:3868/api/scenario?value=inner-pages-no-account');
    await page.goto('/');
    const root = process.env.COLLECTOR_E2E_DATA_ROOT!;
    const database = new CollectorDatabase(path.join(root, 'collector.db'));
    database.saveProcessedOrder({
      order_number: '50000000000000000001',
      fingerprint: 'legacy-fingerprint',
      handled_status: 'LEGACY_IMPORTED',
      recorded_at: new Date().toISOString(),
      source: 'pre_numbered_folder_feature'
    });
    database.close();
    await page.reload();
    await expect(page.locator('tbody').getByText('已处理跳过', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('永久已处理').locator('..')).toContainText('1');
    const previousRunId = (await page.request.get('/api/status').then((response) => response.json())).runtime.runId;
    await page.getByRole('button', { name: '测试收集 1 单' }).click();
    await expect.poll(async () => {
      const runtime = (await page.request.get('/api/status').then((response) => response.json())).runtime;
      return runtime.runId !== previousRunId && !runtime.runActive && /COMPLETED/.test(runtime.status);
    }, { timeout: 35_000 }).toBe(true);
    const systemRoot = process.env.COLLECTOR_E2E_SYSTEM_ORDER_ROOT!;
    const order = '50000000000000000002';
    const files = fs.readdirSync(path.join(systemRoot, '系统订单 1')).sort();
    expect(files).toEqual(['1.jpg','2.jpg',`${order}.pdf`].sort());
    const imageFiles = files.filter((name) => !name.endsWith('.pdf'));
    expect(imageFiles.some((name) => /^0/.test(name))).toBe(false);
    expect(imageFiles.some((name) => name.includes('商品'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'metadata', `${order}.manifest.json`))).toBe(true);
    expect(fs.existsSync(path.join(root, '.jc-system-order-index.json'))).toBe(true);
    expect(fs.existsSync(path.join(systemRoot, '.jc-system-order-index.json'))).toBe(false);
    expect(fs.readdirSync(systemRoot, { withFileTypes: true }).every((entry) =>
      entry.isDirectory() && /^系统订单 [1-9]\d*$/.test(entry.name)
    )).toBe(true);
    expect(fs.existsSync(path.join(systemRoot, '系统订单 1', 'manifest.json'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'staging', order))).toBe(false);
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'metadata', `${order}.manifest.json`), 'utf8')) as ManifestShape;
    expect(manifest.collectionStatus).toBe('COLLECTED_COMPLETE');
    expect(manifest.productLines.map((line) => line.finalImageFilename)).toEqual(['1.jpg','2.jpg']);
    const completedRuntime = (await page.request.get('/api/status').then((response) => response.json())).runtime;
    expect(completedRuntime).toMatchObject({
      selectedOrderCount: 1,
      completedOrderCount: 1,
      processingOrder: 'OLDEST_FIRST',
      queueCandidateCount: 1
    });
    await expect(page.locator('#advanced summary')).toBeVisible();
    if (!(await page.locator('#advanced').getAttribute('open'))) await page.locator('#advanced summary').click();
    await expect(page.getByText('扫描顺序').locator('..')).toContainText('最新 → 最旧');
    await expect(page.getByText('收集队列').locator('..')).toContainText('最旧 → 最新');
    const fakeState = await page.request.get('http://127.0.0.1:3868/api/state').then((response) => response.json());
    expect(fakeState.printButtonClicks).toBe(0);
    expect(fakeState.dangerousClicks).toEqual({});
    await expect(page.getByText('系统订单 1', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('下一个系统订单').locator('..')).toContainText('系统订单 2');
    await page.route('**/api/open-system-orders', async (route) => {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          opened: 'SYSTEM_ORDER_ROOT',
          message: '已打开系统订单文件夹。'
        })
      });
    });
    await page.getByRole('button', { name: '打开系统订单文件夹' }).first().click();
    await expect(page.locator('#action-feedback')).toContainText('已打开系统订单文件夹');
    await page.unroute('**/api/open-system-orders');
    await page.request.post('http://127.0.0.1:3868/api/scenario?value=');
  });

  test('repeated one-order click skips handled orders and selects a different new order', async ({ page }) => {
    const status = await collectOneAfterScenario(page, 'numbered-order-2');
    expect(fs.existsSync(path.join(
      process.env.COLLECTOR_E2E_SYSTEM_ORDER_ROOT!, '系统订单 2', '50000000000000000011.pdf'
    ))).toBe(true);
    expect((status.runtime as { summary: { collectedComplete: number } }).summary)
      .toMatchObject({ collectedComplete: 1 });
    await expect(page.getByText('下一个系统订单').locator('..')).toContainText('系统订单 3');
    const fakeState = await page.request.get('http://127.0.0.1:3868/api/state').then((response) => response.json());
    expect(fakeState.dangerousClicks).toEqual({});
  });

  test('numbering survives moved folders, reset, retry and a failed order', async ({ page }) => {
    test.setTimeout(120_000);
    const systemRoot = process.env.COLLECTOR_E2E_SYSTEM_ORDER_ROOT!;
    expect(path.resolve(systemRoot).toLowerCase()).not.toBe(
      path.resolve('C:\\Users\\HP\\Desktop\\JC SYSTEM 订单\\系统订单').toLowerCase()
    );

    await collectOneAfterScenario(page, 'numbered-order-3');
    expect(fs.existsSync(path.join(systemRoot, '系统订单 3'))).toBe(true);

    const moved = path.join(path.dirname(systemRoot), 'moved-system-orders');
    fs.mkdirSync(moved, { recursive: true });
    fs.renameSync(path.join(systemRoot, '系统订单 1'), path.join(moved, '系统订单 1'));
    fs.renameSync(path.join(systemRoot, '系统订单 2'), path.join(moved, '系统订单 2'));
    fs.renameSync(path.join(systemRoot, '系统订单 3'), path.join(moved, '系统订单 3'));
    expect(fs.readdirSync(systemRoot)).toEqual([]);
    await page.reload();
    await expect(page.getByText('文件夹已移动').first()).toBeVisible();
    await expect(page.getByText('下一个系统订单').locator('..')).toContainText('系统订单 4');

    const database = new CollectorDatabase(path.join(process.env.COLLECTOR_E2E_DATA_ROOT!, 'collector.db'));
    database.resetOperationalData();
    database.close();
    await page.reload();
    await expect(page.getByText('下一个系统订单').locator('..')).toContainText('系统订单 4');

    await collectOneAfterScenario(page, 'numbered-order-3');
    expect(fs.existsSync(path.join(systemRoot, '系统订单 4'))).toBe(false);
    await expect(page.getByText('下一个系统订单').locator('..')).toContainText('系统订单 4');

    await collectOneAfterScenario(page, 'numbered-order-fail');
    expect(fs.existsSync(path.join(systemRoot, '系统订单 4'))).toBe(false);
    await expect(page.getByText('下一个系统订单').locator('..')).toContainText('系统订单 4');

    await collectOneAfterScenario(page, 'numbered-order-4');
    const final = path.join(systemRoot, '系统订单 4');
    expect(fs.existsSync(final)).toBe(true);
    const files = fs.readdirSync(final);
    expect(files.filter((name) => name.endsWith('.pdf'))).toHaveLength(1);
    expect(files.filter((name) => /^\d+\.(?:jpe?g|png|webp)$/i.test(name))).toHaveLength(2);
    expect(files.some((name) => /manifest|\.part|\.html$/i.test(name))).toBe(false);
    await expect(page.getByText('下一个系统订单').locator('..')).toContainText('系统订单 5');

    const fakeState = await page.request.get('http://127.0.0.1:3868/api/state').then((response) => response.json());
    expect(fakeState.printButtonClicks).toBe(0);
    expect(fakeState.dangerousClicks).toEqual({});
    await page.request.post('http://127.0.0.1:3868/api/scenario?value=');
  });

  test('test-one-order reports no eligible order without failure or pause', async ({ page }) => {
    await page.request.post('http://127.0.0.1:3868/api/scenario?value=no-eligible');
    await page.goto('/');
    const previousRunId = (await page.request.get('/api/status').then((response) => response.json())).runtime.runId;
    await page.getByRole('button', { name: '测试收集 1 单' }).click();
    await expect.poll(async () => {
      const runtime = (await page.request.get('/api/status').then((response) => response.json())).runtime;
      return runtime.runId !== previousRunId && !runtime.runActive && runtime.status === 'COMPLETED';
    }, { timeout: 35_000 }).toBe(true);
    await expect(page.locator('#notice')).toContainText('最近7天没有尚未处理的可测试订单');
    const runtime = (await page.request.get('/api/status').then((response) => response.json())).runtime;
    expect(runtime.summary).toMatchObject({ collectedComplete: 0, failed: 0 });
    expect(runtime.pauseReason).toBeNull();
    await page.request.post('http://127.0.0.1:3868/api/scenario?value=');
  });

  test('true reverse ordering pauses before download and shows actionable masked details', async ({ page }) => {
    await page.request.post('http://127.0.0.1:3868/api/scenario?value=sort-unknown');
    await page.goto('/');
    await page.getByRole('button', { name: '开始收集' }).click();
    await waitStatus(page, /PAUSED/);
    const notice = page.locator('#notice');
    await expect(notice).toContainText('订单排序异常，已安全暂停');
    await expect(notice).toContainText('页码：1');
    await expect(notice).toContainText('订单尾号');
    await expect(notice).toContainText('尚未开始下载，未写入文件');
    await expect(page.getByRole('button', { name: '继续' })).toBeDisabled();
    await page.request.post('http://127.0.0.1:3868/api/scenario?value=');
    await page.getByRole('button', { name: '只扫描不下载' }).click();
    await waitStatus(page, /COMPLETED/);
  });

  test('idle controls, filtering and ignore actions remain safe and non-transactional', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('button', { name: '暂停' })).toBeDisabled();
    await expect(page.getByRole('button', { name: '继续' })).toBeDisabled();
    await page.getByRole('button', { name: '失败', exact: true }).click();
    await page.getByRole('button', { name: '全部', exact: true }).click();
    const firstRow = page.locator('tbody tr').first();
    await firstRow.getByRole('button', { name: '查看' }).click();
    page.once('dialog', async (dialog) => {
      expect(dialog.message()).toContain('不会再自动收集，也不会生成系统订单');
      await dialog.accept();
    });
    await page.getByRole('button', { name: '人工忽略' }).click();
    await expect(page.locator('#action-feedback')).toContainText('订单已标记为人工忽略');
    await firstRow.getByRole('button', { name: '查看' }).click();
    await expect(page.getByRole('button', { name: '取消人工忽略' })).toBeVisible();
    await page.getByRole('button', { name: '取消人工忽略' }).click();
    await expect(page.locator('#action-feedback')).toContainText('已取消人工忽略');
    const fakeState = await page.request.get('http://127.0.0.1:3868/api/state').then((response) => response.json());
    expect(fakeState.dangerousClicks).toEqual({});
  });

  test('home and order folder actions load once, preserve UI state, and show every result', async ({ page }) => {
    const current = await page.request.get('/api/status').then((response) => response.json());
    const base = current.orders[0] as Record<string, unknown>;
    const publishedOrder = '5125049280240006438';
    const movedOrder = '5125623159037006438';
    const missingOrder = '5126062896894097639';
    const orders: Array<Record<string, unknown>> = [
      {
        ...base,
        order_number: publishedOrder,
        normalized_status: 'READY_TO_COLLECT',
        collection_status: 'COLLECTED_COMPLETE',
        handled_status: 'COLLECTED_COMPLETE',
        system_order_number: 7,
        system_order_folder: '系统订单 7',
        system_order_folder_state: 'PRESENT'
      },
      {
        ...base,
        order_number: movedOrder,
        normalized_status: 'READY_TO_COLLECT',
        collection_status: 'COLLECTED_COMPLETE',
        handled_status: 'COLLECTED_COMPLETE',
        system_order_number: 8,
        system_order_folder: '系统订单 8',
        system_order_folder_state: 'MOVED_OR_MISSING'
      },
      {
        ...base,
        order_number: missingOrder,
        normalized_status: 'READY_TO_COLLECT',
        collection_status: 'SCANNED',
        handled_status: 'SCANNED',
        system_order_number: null,
        system_order_folder: null,
        system_order_folder_state: null
      }
    ];
    let rootLaunches = 0;
    let failRoot = false;
    const folderRequests: Array<Record<string, unknown>> = [];
    await page.route('**/api/status', async (route) => {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ runtime: current.runtime, orders })
      });
    });
    await page.route('**/api/open-system-orders', async (route) => {
      rootLaunches += 1;
      await new Promise((resolve) => setTimeout(resolve, 180));
      if (failRoot) {
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: false,
            code: 'WINDOWS_EXPLORER_START_FAILED',
            message: '无法打开Windows文件资源管理器，请稍后重试。'
          })
        });
        return;
      }
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          opened: 'SYSTEM_ORDER_ROOT',
          message: '已打开系统订单文件夹。'
        })
      });
    });
    await page.route('**/api/order/action', async (route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      folderRequests.push(body);
      const orderNumber = String(body.orderNumber);
      if (orderNumber === missingOrder) {
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: false,
            code: 'LOCAL_DIRECTORY_NOT_FOUND',
            message: '当前订单没有可打开的本地资料文件夹。'
          })
        });
        return;
      }
      const moved = orderNumber === movedOrder;
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify(moved ? {
          ok: true,
          opened: 'SYSTEM_ORDER_ROOT',
          fallbackReason: 'SYSTEM_ORDER_FOLDER_MOVED',
          message: '该订单的系统订单文件夹已经移动，已打开系统订单根目录。'
        } : {
          ok: true,
          opened: 'SYSTEM_ORDER_DIRECTORY',
          message: '已打开系统订单 7 文件夹。'
        })
      });
    });

    await page.goto('/');
    await page.getByRole('button', { name: '可收集', exact: true }).click();
    const navigationCount = await page.evaluate(() =>
      performance.getEntriesByType('navigation').length
    );
    await page.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(
        '[data-action="open-system-orders"]'
      ));
      buttons[0]?.click();
      buttons[1]?.click();
    });
    await expect(page.getByRole('button', { name: '正在打开…' })).toHaveCount(2);
    await expect(page.getByRole('button', { name: '正在打开…' }).first()).toBeDisabled();
    await expect(page.locator('#action-feedback')).toContainText('已打开系统订单文件夹');
    expect(rootLaunches).toBe(1);
    await expect(page.getByRole('button', { name: '打开系统订单文件夹' })).toHaveCount(2);
    await expect(page.getByRole('button', { name: '可收集', exact: true })).toHaveClass(/active/);
    expect(await page.evaluate(() => performance.getEntriesByType('navigation').length))
      .toBe(navigationCount);

    const publishedRow = page.locator('tbody tr').filter({ hasText: publishedOrder });
    await publishedRow.getByRole('button', { name: '查看' }).click();
    await page.getByRole('button', { name: '打开系统文件夹' }).click();
    await expect(page.locator('#action-feedback')).toContainText('已打开系统订单 7 文件夹');
    await expect(page.locator('#order-dialog')).toBeVisible();
    expect(folderRequests.at(-1)).toEqual({
      action: 'open-folder',
      orderNumber: publishedOrder
    });

    await page.getByRole('button', { name: '关闭', exact: true }).click();
    const movedRow = page.locator('tbody tr').filter({ hasText: movedOrder });
    await movedRow.getByRole('button', { name: '查看' }).click();
    await page.getByRole('button', { name: '打开系统文件夹' }).click();
    await expect(page.locator('#action-feedback')).toContainText(
      '该订单的系统订单文件夹已经移动，已打开系统订单根目录'
    );
    await expect(page.locator('#order-dialog')).toBeVisible();

    await page.getByRole('button', { name: '关闭', exact: true }).click();
    const missingRow = page.locator('tbody tr').filter({ hasText: missingOrder });
    await missingRow.getByRole('button', { name: '查看' }).click();
    await page.getByRole('button', { name: '打开系统文件夹' }).click();
    await expect(page.locator('#action-feedback')).toContainText(
      '当前订单没有可打开的本地资料文件夹'
    );
    await expect(page.getByRole('button', { name: '打开系统文件夹' })).toBeEnabled();
    await expect(page.locator('#order-dialog')).toBeVisible();
    await page.getByRole('button', { name: '关闭', exact: true }).click();

    failRoot = true;
    await page.getByRole('button', { name: '打开系统订单文件夹' }).first().click();
    await expect(page.locator('#action-feedback')).toContainText(
      '无法打开Windows文件资源管理器，请稍后重试'
    );
    await expect(page.getByRole('button', { name: '打开系统订单文件夹' }).first()).toBeEnabled();

    await page.setViewportSize({ width: 390, height: 844 });
    failRoot = false;
    const mobileRoot = page.getByRole('button', { name: '打开系统订单文件夹' }).first();
    await page.getByRole('button', { name: '打开 1688' }).last().focus();
    await page.keyboard.press('Tab');
    const keyboardFocusedRoot = page.locator('[data-action="open-system-orders"]:focus');
    await expect(keyboardFocusedRoot).toHaveCount(1);
    expect(await keyboardFocusedRoot.evaluate((button) => getComputedStyle(button).boxShadow))
      .not.toBe('none');
    await mobileRoot.click();
    await expect(page.locator('#action-feedback')).toContainText('已打开系统订单文件夹');
    expect(await page.evaluate(() =>
      document.documentElement.scrollWidth <= document.documentElement.clientWidth
    )).toBe(true);
    await page.unrouteAll({ behavior: 'wait' });
  });

  test('order detail actions close, recover, copy full IDs, and respect retry policy', async ({ page }) => {
    const current = await page.request.get('/api/status').then((response) => response.json());
    const base = current.orders[0] as Record<string, unknown>;
    expect(base).toBeTruthy();
    const orderA = '5125049280240006438';
    const orderB = '5126062896894097639';
    const orders: Array<Record<string, unknown>> = [
      {
        ...base,
        order_number: orderA,
        normalized_status: 'READY_TO_COLLECT',
        collection_status: 'REVIEW_REQUIRED',
        handled_status: 'REVIEW_REQUIRED',
        last_error: 'PRINT_PAGE_STRUCTURE_UNKNOWN',
        diagnostic_eligible: true,
        diagnostic_error: 'PRODUCT_ORDER_MISMATCH',
        diagnostic_result: null,
        product_line_count: 3,
        image_complete_count: 3,
        pdf_status: 'FAILED',
        manual_ignored: 0,
        retryable: true,
        retryScope: 'PDF_AND_PUBLISH',
        retryReason: '现有图片将逐张校验并复用；只重试打印页、PDF 与发布。',
        system_order_folder: '系统订单 9',
        system_order_folder_state: 'PRESENT'
      },
      {
        ...base,
        order_number: orderB,
        normalized_status: 'READY_TO_COLLECT',
        collection_status: 'SCANNED',
        handled_status: 'SCANNED',
        last_error: null,
        manual_ignored: 0,
        retryable: false,
        retryScope: null,
        retryReason: '当前状态不允许自动重试；请先检查内部错误码。',
        system_order_folder: null,
        system_order_folder_state: null
      }
    ];
    const actionRequests: Array<Record<string, unknown>> = [];
    await page.route('**/api/status', async (route) => {
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ runtime: current.runtime, orders })
      });
    });
    await page.route('**/api/order/action', async (route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      actionRequests.push(body);
      if (body.action === 'open-folder' && body.orderNumber === orderB) {
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({
            ok: false,
            code: 'LOCAL_DIRECTORY_NOT_FOUND',
            message: '当前订单没有可打开的本地资料文件夹。'
          })
        });
        return;
      }
      if (body.action === 'retry-pdf-publish') {
        await new Promise((resolve) => setTimeout(resolve, 180));
      }
      if (body.action === 'export-print-diagnostic') {
        await new Promise((resolve) => setTimeout(resolve, 180));
        const result = {
          outputDirectory: 'C:\\jc-local-system\\data\\1688-order-collector\\runtime\\diagnostics\\fixture',
          summaryText: 'expected: 3\ndetected: 4\ndifference: EXPECTED_3_DETECTED_4',
          stable: true,
          mismatchReasons: ['EXPECTED_3_DETECTED_4']
        };
        orders[0]!.diagnostic_result = result;
        await route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, message: `诊断包已生成：\n${result.outputDirectory}`, result })
        });
        return;
      }
      const messages: Record<string, string> = {
        'open-remote': '已在 1688 专用窗口打开订单详情。',
        'open-folder': '已打开系统订单 9。',
        'open-diagnostic-folder': '已打开脱敏打印页诊断文件夹。',
        'retry-pdf-publish': '已开始重试 PDF 与发布；现有图片不会重新下载。',
        ignore: '订单已标记为人工忽略。'
      };
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, message: messages[String(body.action)] ?? '操作已完成。' })
      });
    });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (value: string) => {
            (window as typeof window & { copiedOrder?: string }).copiedOrder = value;
          }
        }
      });
    });
    await page.goto('/');
    await page.getByRole('button', { name: '可收集', exact: true }).click();
    const rowA = page.locator('tbody tr').filter({ hasText: orderA });
    const rowB = page.locator('tbody tr').filter({ hasText: orderB });
    await expect(rowA.getByText(orderA, { exact: true })).toBeVisible();
    await expect(rowB.getByText(orderB, { exact: true })).toBeVisible();

    const initialActions = actionRequests.length;
    await rowA.getByRole('button', { name: '查看' }).click();
    await page.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(page.locator('#order-dialog')).not.toBeVisible();
    expect(actionRequests).toHaveLength(initialActions);
    await expect(page.getByRole('button', { name: '可收集', exact: true })).toHaveClass(/active/);

    await rowA.getByRole('button', { name: '查看' }).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('#order-dialog')).not.toBeVisible();

    await rowA.getByRole('button', { name: '查看' }).click();
    await page.getByRole('button', { name: '复制订单号' }).click();
    await expect(page.locator('#action-feedback')).toContainText('已复制完整订单号');
    expect(await page.evaluate(() =>
      (window as typeof window & { copiedOrder?: string }).copiedOrder
    )).toBe(orderA);
    await expect(page.getByRole('button', { name: '复制订单号' })).toBeEnabled();
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async () => { throw new Error('denied'); } }
      });
    });
    await page.getByRole('button', { name: '复制订单号' }).click();
    await expect(page.locator('#action-feedback')).toContainText('复制失败');
    await expect(page.getByRole('button', { name: '复制订单号' })).toBeEnabled();

    await page.getByRole('button', { name: '打开 1688 订单详情' }).click();
    await expect(page.locator('#action-feedback')).toContainText('已在 1688 专用窗口打开订单详情');
    expect(actionRequests.at(-1)).toMatchObject({ action: 'open-remote', orderNumber: orderA });
    await page.getByRole('button', { name: '打开系统文件夹' }).click();
    await expect(page.locator('#action-feedback')).toContainText('已打开系统订单 9');
    expect(actionRequests.at(-1)).toMatchObject({ action: 'open-folder', orderNumber: orderA });

    const diagnostic = page.getByRole('button', { name: '导出脱敏打印页诊断包' });
    await expect(page.getByText('错误：PRODUCT_ORDER_MISMATCH')).toBeVisible();
    await expect(page.getByText('打印页中的商品结构与已经读取的3项商品不一致，尚未生成PDF。')).toBeVisible();
    await diagnostic.click();
    await expect(page.getByRole('button', {
      name: '正在只读检查打印页，不会重新下载或发布订单。'
    })).toBeDisabled();
    expect(await page.locator('.drawer-actions button').evaluateAll((buttons) =>
      buttons.every((button) => (button as HTMLButtonElement).disabled)
    )).toBe(true);
    await expect(page.locator('.diagnostic-result')).toContainText('诊断包已生成');
    expect(actionRequests.filter((request) => request.action === 'export-print-diagnostic')).toHaveLength(1);
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (value: string) => {
            (window as typeof window & { copiedOrder?: string }).copiedOrder = value;
          }
        }
      });
    });
    await page.getByRole('button', { name: '复制诊断摘要' }).click();
    expect(await page.evaluate(() =>
      (window as typeof window & { copiedOrder?: string }).copiedOrder
    )).toContain('EXPECTED_3_DETECTED_4');
    await page.getByRole('button', { name: '打开诊断文件夹' }).click();
    expect(actionRequests.at(-1)).toMatchObject({
      action: 'open-diagnostic-folder',
      orderNumber: orderA
    });

    const retry = page.getByRole('button', { name: '重试 PDF 与发布' });
    await expect(retry).toBeEnabled();
    await retry.click();
    await expect(page.getByRole('button', { name: '处理中…' })).toBeDisabled();
    expect(await page.locator('.drawer-actions button').evaluateAll((buttons) =>
      buttons.every((button) => (button as HTMLButtonElement).disabled)
    )).toBe(true);
    await expect(page.locator('#action-feedback')).toContainText('现有图片不会重新下载');
    await expect(page.locator('#order-dialog')).not.toBeVisible();

    await rowB.getByRole('button', { name: '查看' }).click();
    await expect(page.getByRole('button', { name: '重试 PDF 与发布' })).toBeDisabled();
    await page.getByRole('button', { name: '打开系统文件夹' }).click();
    await expect(page.locator('#action-feedback')).toContainText('当前订单没有可打开的本地资料文件夹');
    await expect(page.getByRole('button', { name: '复制订单号' })).toBeEnabled();

    const beforeCancel = actionRequests.length;
    page.once('dialog', (dialog) => void dialog.dismiss());
    await page.getByRole('button', { name: '人工忽略' }).click();
    expect(actionRequests).toHaveLength(beforeCancel);
    await expect(page.locator('#order-dialog')).toBeVisible();

    page.once('dialog', (dialog) => void dialog.accept());
    await page.getByRole('button', { name: '人工忽略' }).click();
    await expect(page.locator('#action-feedback')).toContainText('订单已标记为人工忽略');
    expect(actionRequests.at(-1)).toMatchObject({ action: 'ignore', orderNumber: orderB });
    await expect(page.locator('#order-dialog')).not.toBeVisible();

    await rowA.getByRole('button', { name: '查看' }).click();
    await expect(page.locator('#dialog-title')).toHaveText(orderA);
    await page.getByRole('button', { name: '关闭', exact: true }).click();
    await page.unrouteAll({ behavior: 'wait' });
  });

  test('responsive layout, Chinese headers, details drawer and button bounds are visually safe', async ({ page }) => {
    const output = path.resolve(process.cwd(), '..', '..', 'output', 'playwright');
    fs.mkdirSync(output, { recursive: true });
    await page.goto('/');
    const expectedOrder = String(
      (await page.request.get('/api/status').then((response) => response.json())).orders[0].order_number
    );
    const viewports = [
      { name: '1920x1080', width: 1920, height: 1080, mobile: false },
      { name: '1366x768', width: 1366, height: 768, mobile: false },
      { name: '1024x768', width: 1024, height: 768, mobile: false },
      { name: '390x844', width: 390, height: 844, mobile: true }
    ];
    for (const viewport of viewports) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.reload();
      await expect(page.locator('.primary-panel')).toHaveCount(3);
      await expect(page.locator('#advanced')).not.toHaveAttribute('open', '');
      const theme = await page.evaluate(() => {
        const body = getComputedStyle(document.body);
        const panel = getComputedStyle(document.querySelector('.panel')!);
        const primary = getComputedStyle(document.querySelector('button.primary')!);
        return {
          body: body.backgroundColor,
          bodyText: body.color,
          panel: panel.backgroundColor,
          panelBorder: panel.borderColor,
          primary: primary.backgroundColor,
          primaryText: primary.color,
          headingText: getComputedStyle(document.querySelector('header h1')!).color,
          mutedText: getComputedStyle(document.querySelector('.label')!).color,
          statText: getComputedStyle(document.querySelector('.stat b')!).color
        };
      });
      expect(theme).toEqual({
        body: 'rgb(7, 16, 31)',
        bodyText: 'rgb(169, 184, 202)',
        panel: 'rgb(16, 27, 46)',
        panelBorder: 'rgb(26, 43, 67)',
        primary: 'rgb(47, 125, 223)',
        primaryText: 'rgb(231, 237, 245)',
        headingText: 'rgb(231, 237, 245)',
        mutedText: 'rgb(117, 134, 157)',
        statText: 'rgb(231, 237, 245)'
      });
      expect(await page.locator('body *:visible').evaluateAll((elements) =>
        elements.every((element) => getComputedStyle(element).color !== 'rgb(255, 255, 255)')
      )).toBe(true);
      const orderNumber = viewport.mobile
        ? page.locator('.order-card .order-number').first()
        : page.locator('tbody .order-number').first();
      await expect(orderNumber).toHaveText(expectedOrder);
      expect(await orderNumber.evaluate((element) => ({
        text: element.textContent,
        whiteSpace: getComputedStyle(element).whiteSpace,
        scientific: /[eE][+-]?\d+$/.test(element.textContent ?? ''),
        middleEllipsis: (element.textContent ?? '').includes('…')
      }))).toEqual({
        text: expectedOrder,
        whiteSpace: 'nowrap',
        scientific: false,
        middleEllipsis: false
      });
      if (viewport.mobile) {
        await expect(page.locator('.table-wrap')).toBeHidden();
        await expect(page.locator('.mobile-orders')).toBeVisible();
        await expect(page.locator('.order-card').first()).toBeVisible();
      } else {
        await expect(page.locator('.table-wrap')).toBeVisible();
        await expect(page.locator('thead')).toBeVisible();
        const headerStyles = await page.locator('th').evaluateAll((headers) =>
          headers.map((header) => {
            const style = getComputedStyle(header);
            return {
              whiteSpace: style.whiteSpace,
              wordBreak: style.wordBreak,
              writingMode: style.writingMode
            };
          })
        );
        expect(headerStyles.every((style) =>
          style.whiteSpace === 'nowrap' &&
          style.wordBreak === 'keep-all' &&
          style.writingMode === 'horizontal-tb'
        )).toBe(true);
      }
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth
      }));
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);
      const buttonsInBounds = await page.locator('button:visible').evaluateAll((buttons) =>
        buttons.every((button) => {
          const rect = button.getBoundingClientRect();
          return rect.left >= -1 && rect.right <= window.innerWidth + 1 && rect.width > 0;
        })
      );
      expect(buttonsInBounds).toBe(true);
      const firstOrder = viewport.mobile
        ? page.locator('.order-card').first()
        : page.locator('tbody tr').first();
      await firstOrder.getByRole('button', { name: viewport.mobile ? '查看详情' : '查看' }).click();
      const dialog = page.locator('#order-dialog');
      await expect(dialog).toBeVisible();
      await expect(page.locator('#dialog-title')).toHaveText(expectedOrder);
      const close = page.getByRole('button', { name: '关闭', exact: true });
      expect(await close.evaluate((button) => {
        const rect = button.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return {
          dialogPointer: getComputedStyle(document.querySelector('#order-dialog')!).pointerEvents,
          buttonPointer: getComputedStyle(button).pointerEvents,
          receivesHit: hit === button || button.contains(hit)
        };
      })).toEqual({
        dialogPointer: 'auto',
        buttonPointer: 'auto',
        receivesHit: true
      });
      await close.click();
      await expect(dialog).not.toBeVisible();
      await firstOrder.getByRole('button', { name: viewport.mobile ? '查看详情' : '查看' }).click();
      await page.keyboard.press('Escape');
      await expect(dialog).not.toBeVisible();
      await page.screenshot({
        path: path.join(output, `collector-ui-${viewport.name}.png`),
        fullPage: true
      });
    }
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.reload();
    await page.locator('tbody tr').first().getByRole('button', { name: '查看' }).click();
    await expect(page.locator('#order-dialog')).toBeVisible();
    await expect(page.getByText('完整订单号')).toBeVisible();
    await expect(page.getByText('内部错误码', { exact: true })).toBeVisible();
    await expect(page.getByText('建议操作')).toBeVisible();
    await page.screenshot({ path: path.join(output, 'collector-ui-order-details.png') });
    await page.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(page.locator('#order-dialog')).not.toBeVisible();
  });

  test('no formal JC, Sheets, Formal Export, or Hotsnet endpoints are exposed', async ({ page }) => {
    const body = await page.locator('body').innerText();
    expect(body).not.toContain('自动正式导入');
    expect(body).not.toContain('Google Sheets');
    expect(body).not.toContain('Formal Export');
    expect(body).not.toContain('Hotsnet');
    for (const route of ['/api/import/subfolder', '/api/google-sheets', '/api/formal-export', '/api/hotsnet']) {
      expect((await page.request.post(route)).status()).toBe(404);
    }
  });
});
