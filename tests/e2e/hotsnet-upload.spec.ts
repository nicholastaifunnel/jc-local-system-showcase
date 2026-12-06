import fs from 'fs';
import path from 'path';
import { expect, test } from '@playwright/test';

test('历史 schema 2 与 schema 1 父任务从 URL 恢复而不自动上传', async ({ page, request }) => {
  test.setTimeout(180_000);
  await page.goto('/hotsnet-upload');
  await page.getByTestId('prepare-upload-data').click();
  await expect(page).toHaveURL(/prepareId=prepare-/);
  const prepareId = new URL(page.url()).searchParams.get('prepareId');
  expect(prepareId).toMatch(/^prepare-/);

  const dryStart = await request.post('/api/hotsnet-uploader/dry-run/start', {
    data: { prepareId },
  });
  expect(dryStart.status()).toBe(202);
  const dry = await dryStart.json() as { runId: string };
  await expect.poll(async () => {
    const response = await request.get(`/api/hotsnet-uploader/runs/${dry.runId}`);
    return (await response.json() as { effectiveState: string }).effectiveState;
  }, { timeout: 90_000 }).toBe('COMPLETED');

  const planResponse = await request.post('/api/hotsnet-uploader/large-jobs/plan', {
    data: { prepareId, dryRunId: dry.runId, productCodes: ['E2E001'] },
  });
  expect(planResponse.status()).toBe(201);
  const plan = await planResponse.json() as { largeJobId: string; state: string; schemaVersion: number };
  expect(plan).toMatchObject({ state: 'WAITING_CONFIRMATION', schemaVersion: 2 });

  let automaticStarts = 0;
  page.on('request', (outgoing) => {
    if (outgoing.method() === 'POST' && outgoing.url().includes('/large-jobs/start')) automaticStarts += 1;
  });
  const url = `/hotsnet-upload?prepareId=${prepareId}&dryRunId=${dry.runId}&largeJobId=${plan.largeJobId}`;
  await page.goto(url);
  await expect(page.getByTestId('large-job-summary')).toContainText('0 / 1');
  await expect(page.getByText(/状态: WAITING_CONFIRMATION/)).toBeVisible();
  await expect(page.getByTestId('legacy-dry-run-tools')).not.toHaveAttribute('open');
  await expect(page.getByRole('button', { name: '恢复大任务', exact: true })).toBeDisabled();
  expect(automaticStarts).toBe(0);

  const runtimeRoot = process.env.HOTSNET_RUNTIME_ROOT;
  expect(runtimeRoot).toBeTruthy();
  expect(path.basename(path.dirname(path.dirname(runtimeRoot!)))).toMatch(/^jc-playwright-/);
  const jobPath = path.join(runtimeRoot!, 'large-jobs', plan.largeJobId, 'large-job.json');
  const historical = JSON.parse(fs.readFileSync(jobPath, 'utf8')) as Record<string, unknown>;
  historical.schemaVersion = 1;
  fs.writeFileSync(jobPath, `${JSON.stringify(historical, null, 2)}\n`, 'utf8');
  await page.reload();
  await expect(page.getByTestId('large-job-summary')).toContainText('0 / 1');
  await expect(page.getByText(/状态: WAITING_CONFIRMATION/)).toBeVisible();
  expect(automaticStarts).toBe(0);
});

test('直播图片上传 200 件父任务、长会话、停止恢复与结果分页', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto('/');
  await page.getByRole('link', { name: '直播图片上传' }).click();
  await expect(page.getByRole('heading', { name: '直播图片上传' })).toBeVisible();
  await expect(page.getByText('上传引擎已就绪')).toBeVisible();

  await page.getByTestId('prepare-upload-data').click();
  const preflight = page.getByTestId('preflight-summary');
  await expect(preflight).toContainText('总商品');
  await expect(preflight).toContainText('203');
  await expect(preflight).toContainText('可继续处理');
  await expect(preflight).toContainText('202');
  await expect(page.getByTestId('missing-image-nonblocking-message')).toContainText('可继续处理 202 件，1 件待补图');
  await expect(page.getByTestId('deferred-missing-images')).toContainText('E2E201');
  await expect(page.getByTestId('deferred-missing-images')).toContainText('Fixture E2E201');
  await expect(page.getByTestId('legacy-dry-run-tools')).not.toHaveAttribute('open');
  await expect(page.getByTestId('start-dry-run')).toBeHidden();
  await expect(page).toHaveURL(/prepareId=prepare-/);
  await expect(page).not.toHaveURL(/dryRunId=/);

  const selection = page.getByTestId('upload-code-selection').locator('input[type="checkbox"]');
  await expect(selection).toHaveCount(202);
  await expect(page.getByTestId('upload-code-selection').getByRole('checkbox', { name: '选择 E2E201' })).toHaveCount(0);
  await expect(selection.nth(0)).toBeEnabled();
  await expect(page.getByText('可上传 202 件，本次最多选择 200 件')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('large-job-selection-count')).toContainText('已选择 200 / 200');
  await expect(page.getByTestId('large-job-batch-plan').locator('details')).toHaveCount(20);
  await expect(page.getByTestId('large-job-batch-plan').locator('details[open]')).toHaveCount(0);
  await page.getByTestId('large-job-batch-plan').locator('summary').first().click();
  await expect(page.getByTestId('large-job-batch-plan').locator('details[open]')).toHaveCount(1);
  await selection.nth(200).click();
  await expect(page.getByText('第 201 件已拒绝')).toBeVisible();
  await expect(page.getByTestId('large-job-selection-count')).toContainText('已选择 200 / 200');
  await expect(page.getByTestId('start-integrated-upload')).toBeDisabled();
  await expect(page.locator('#upload-confirm')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('large-job-selection-count')).toContainText('已选择 200 / 200');
  await expect(page.getByTestId('start-integrated-upload')).toBeDisabled();
  const startRequests: Array<Record<string, unknown>> = [];
  page.on('request', (request) => {
    if (request.url().includes('/large-jobs/review-upload/start') && request.method() === 'POST') {
      startRequests.push(request.postDataJSON() as Record<string, unknown>);
    }
  });
  await page.getByText('我确认已将同一份 Live_Import.xlsx 导入直播系统').click();
  await expect(page.getByTestId('start-integrated-upload')).toBeEnabled();
  await expect(page.getByTestId('start-integrated-upload')).toHaveText('开始审核并上传（200 件）');
  await page.getByTestId('start-integrated-upload').click();
  await expect(page.getByTestId('large-job-summary')).toBeVisible({ timeout: 10_000 });
  expect(startRequests).toHaveLength(1);
  expect(startRequests[0]).toMatchObject({ importConfirmed: true, confirmUpload: 'UPLOAD' });
  expect(startRequests[0].productCodes).toHaveLength(200);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).not.toHaveURL(/dryRunId=/);
  const stopButton = page.getByRole('button', { name: '安全停止' });
  await expect(stopButton).toBeEnabled({ timeout: 10_000 });
  await page.waitForTimeout(900);
  await stopButton.click();
  await expect(page.getByText(/状态: STOPPED/)).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: '恢复大任务', exact: true }).click();
  await expect(page.getByText(/状态: COMPLETED/)).toBeVisible({ timeout: 90_000 });
  const progressTable = page.getByTestId('hotsnet-progress-table');
  await expect(progressTable.locator('tbody tr').filter({ hasText: 'SUCCESS' })).toHaveCount(25);
  await expect(page.getByRole('link', { name: '查看图片' })).toHaveCount(25);
  await expect(page).toHaveURL(/largeJobId=large-job-/);
  await expect(page.getByTestId('large-job-batch-statuses')).toContainText('第 20 批');
  await expect(page.getByTestId('large-job-batch-statuses')).toContainText('COMPLETED');
  await expect(page.getByTestId('large-job-summary')).toContainText('最大页面数');
  await expect(page.getByTestId('large-job-summary')).toContainText('运行资料');
  const paginationStartedAt = Date.now();
  await page.getByRole('button', { name: '下一页' }).click();
  await expect(page.getByTestId('hotsnet-result-pagination')).toContainText('第 2 / 8 页');
  expect(Date.now() - paginationStartedAt).toBeLessThan(1_500);
  for (let pageNumber = 3; pageNumber <= 8; pageNumber += 1) {
    await page.getByRole('button', { name: '下一页' }).click();
  }
  await expect(page.getByTestId('hotsnet-result-pagination')).toContainText('第 8 / 8 页');
  await expect(page.getByRole('button', { name: '下一页' })).toBeDisabled();

  await progressTable.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  const stickyEvidence = await progressTable.evaluate((element) => {
    const header = element.querySelector('th');
    const style = header ? getComputedStyle(header) : null;
    const containerRect = element.getBoundingClientRect();
    const headerRect = header?.getBoundingClientRect();
    return {
      position: style?.position,
      backgroundColor: style?.backgroundColor,
      headerTop: headerRect?.top ?? -1,
      containerTop: containerRect.top,
      horizontalScrollable: element.scrollWidth > element.clientWidth,
    };
  });
  expect(stickyEvidence.position).toBe('sticky');
  expect(stickyEvidence.backgroundColor).not.toContain('rgba');
  expect(Math.abs(stickyEvidence.headerTop - stickyEvidence.containerTop)).toBeLessThanOrEqual(2);
  expect(stickyEvidence.horizontalScrollable).toBe(true);
  await page.screenshot({ path: 'output/playwright/hotsnet-phase5-200-full-page.png', fullPage: true });
  await progressTable.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'output/playwright/hotsnet-phase5-200-1366x768.png', fullPage: false });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);

  await page.reload();
  await expect(page.getByTestId('large-job-summary')).toContainText('200 / 200', { timeout: 15_000 });
  await expect(page).toHaveURL(/largeJobId=large-job-/);

  await page.getByRole('button', { name: '只读重新验证' }).click();
  await expect(page.getByTestId('verification-summary')).toContainText('状态 COMPLETED', { timeout: 15_000 });
  await expect(page.getByTestId('verification-summary')).toContainText('PASS 10 / 10');
  await expect(page.getByTestId('verification-summary')).toContainText('编辑页 否');
  await expect(page.getByTestId('verification-summary')).toContainText('生产写入 否');

  await page.setViewportSize({ width: 760, height: 768 });
  const narrowOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(narrowOverflow).toBeLessThanOrEqual(1);
  await expect(progressTable).toBeVisible();
  expect(await progressTable.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  await progressTable.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'output/playwright/hotsnet-phase5-200-760x768.png', fullPage: false });
  await page.setViewportSize({ width: 1366, height: 768 });

  await expect(page.getByRole('checkbox', { name: '选择 E2E001' })).toBeDisabled();
  await page.getByRole('button', { name: '清除选择' }).click();
  const auth = page.getByTestId('upload-code-selection').locator('label').filter({ hasText: 'E2E-AUTH' }).locator('input');
  await expect(auth).toBeEnabled();
  await auth.check();
  await page.getByText('我确认已将同一份 Live_Import.xlsx 导入直播系统').click();
  await page.getByTestId('start-integrated-upload').click();
  await expect(page.getByText(/状态: WAITING_FOR_LOGIN/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('large-job-summary')).toContainText('等待登录');
  await expect(page.getByTestId('large-job-summary')).toContainText('登录已失效');
  await expect(page.getByRole('button', { name: '恢复大任务', exact: true })).toBeEnabled({ timeout: 15_000 });
  await page.getByRole('button', { name: '恢复大任务', exact: true }).click();
  await expect(page.getByText(/状态: COMPLETED/)).toBeVisible({ timeout: 60_000 });

  const previousLargeJobId = new URL(page.url()).searchParams.get('largeJobId');
  const unverified = page.getByTestId('upload-code-selection').locator('label').filter({ hasText: 'E2E-UNVERIFIED' }).locator('input');
  await expect(unverified).toBeEnabled();
  await unverified.check();
  await page.getByText('我确认已将同一份 Live_Import.xlsx 导入直播系统').click();
  await expect(page.getByTestId('start-integrated-upload')).toHaveText('开始审核并上传（1 件）');
  await page.getByTestId('start-integrated-upload').click();
  await expect(page.getByText(/状态: COMPLETED_WITH_ATTENTION/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('large-job-start-status')).toContainText(/审核并上传任务已建立|已恢复同一次审核并上传任务/);
  await expect(page.getByTestId('completed-with-attention')).toContainText('需要人工处理');
  await expect(page.getByTestId('completed-with-attention')).toContainText('SAVED_UNVERIFIED');
  const statusLine = await page.locator('p').filter({ hasText: /largeJobId: large-job-/ }).first().textContent();
  const attentionJobId = /largeJobId:\s*(large-job-[^\s|]+)/.exec(statusLine ?? '')?.[1];
  expect(attentionJobId).toMatch(/^large-job-/);
  expect(attentionJobId).not.toBe(previousLargeJobId);
  const prepareId = new URL(page.url()).searchParams.get('prepareId');
  expect(prepareId).toBeTruthy();

  await page.goto(
    `/hotsnet-upload?prepareId=${encodeURIComponent(prepareId!)}&largeJobId=${encodeURIComponent(attentionJobId!)}`,
  );
  await expect(page.getByText(/状态: COMPLETED_WITH_ATTENTION/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('completed-with-attention')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('completed-with-attention')).toContainText('需要人工处理');
  await expect(page.locator('#upload-confirm')).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: '选择 E2E-UNVERIFIED' })).toBeDisabled();
  const finalOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(finalOverflow).toBeLessThanOrEqual(1);
});

test('直播图片上传在唯一商品缺图时显示没有可处理商品并锁定启动', async ({ page, request }) => {
  const exportsResponse = await request.get('/api/hotsnet-uploader/export-runs');
  expect(exportsResponse.ok()).toBe(true);
  const exportsBody = await exportsResponse.json() as {
    exportRuns: Array<{ exportRunId: number; itemCount: number }>;
  };
  const missingOnly = exportsBody.exportRuns.find((item) => item.itemCount === 1);
  expect(missingOnly).toBeTruthy();
  const prepareResponse = await request.post('/api/hotsnet-uploader/prepare', {
    data: { exportRunId: missingOnly!.exportRunId },
  });
  expect(prepareResponse.ok()).toBe(true);
  const prepared = await prepareResponse.json() as { prepareId: string };

  await page.goto(`/hotsnet-upload?prepareId=${encodeURIComponent(prepared.prepareId)}`);
  await expect(page.getByTestId('no-ready-items-message')).toContainText('没有可处理商品');
  await expect(page.getByTestId('deferred-missing-images')).toContainText('E2E-ONLY-MISSING');
  await expect(page.getByTestId('start-integrated-upload')).toHaveText('开始审核并上传（0 件）');
  await expect(page.getByTestId('start-integrated-upload')).toBeDisabled();
});

for (const route of [
  { path: '/products', title: '商品池' },
  { path: '/receiving', title: '点货' },
  { path: '/restock', title: '补货' },
  { path: '/export', title: '导出' },
]) {
  test(`直播图片上传集成不影响 ${route.title}`, async ({ page }) => {
    const response = await page.goto(route.path);
    expect(response?.ok()).toBeTruthy();
    await expect(page.getByText(route.title, { exact: true }).first()).toBeVisible();
  });
}
