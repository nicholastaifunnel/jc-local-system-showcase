import path from 'path';
import { expect, test } from '@playwright/test';

test.describe('bound system order import source', () => {
  test('auto-scans without writing and keeps import behind the user button', async ({ page, request }) => {
    const expectedRoot = path.resolve(process.env.JC_SYSTEM_ORDER_IMPORT_ROOT!);
    const runsBefore = (await (await request.get('/api/import/runs')).json()) as { runs: unknown[] };
    const productsBefore = (await (await request.get('/api/products')).json()) as { count: number };

    await page.goto('/import');
    await expect(page.getByRole('heading', { name: '商品导入' })).toBeVisible();
    await expect(page.getByText('✓ 已绑定')).toBeVisible();
    await expect(page.getByText(expectedRoot)).toBeVisible();
    await expect(page.getByText('发现 2 个系统订单文件夹')).toBeVisible();
    await expect(page.getByText('可导入 2')).toBeVisible();
    await expect(page.getByText('异常 0')).toBeVisible();
    await expect(page.getByRole('button', { name: '开始导入 (2)' })).toBeVisible();

    const runsAfterScan = (await (await request.get('/api/import/runs')).json()) as { runs: unknown[] };
    const productsAfterScan = (await (await request.get('/api/products')).json()) as { count: number };
    expect(runsAfterScan.runs).toHaveLength(runsBefore.runs.length);
    expect(productsAfterScan.count).toBe(productsBefore.count);

    const rescanResponse = page.waitForResponse(
      (response) => response.url().includes('/api/import/system-orders/source') && response.request().method() === 'GET',
    );
    await page.getByRole('button', { name: '重新扫描' }).click();
    expect((await rescanResponse).ok()).toBe(true);
    await expect(page.getByText('发现 2 个系统订单文件夹')).toBeVisible();

    await page.getByText('手动选择其它文件夹（备用）').click();
    await expect(page.locator('input[type="file"]')).toBeVisible();

    const runCreated = page.waitForResponse(
      (response) => response.url().endsWith('/api/import/runs') && response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: '开始导入 (2)' }).click();
    expect((await runCreated).ok()).toBe(true);
    await expect(page.getByRole('button', { name: '开始导入 (2)' })).toBeEnabled({ timeout: 30_000 });

    await expect.poll(async () => {
      const body = (await (await request.get('/api/import/runs')).json()) as { runs: Array<{ items: unknown[] }> };
      return { runCount: body.runs.length, itemCount: body.runs[0]?.items.length ?? 0 };
    }).toEqual({ runCount: runsBefore.runs.length + 1, itemCount: 2 });
    await expect.poll(async () => {
      const body = (await (await request.get('/api/products')).json()) as { count: number };
      return body.count;
    }).toBe(productsBefore.count);
  });
});
