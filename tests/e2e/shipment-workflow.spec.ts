import { expect, test } from '@playwright/test';

test.describe('shipment completion workflow UI', () => {
  test('keeps shipment layout and manual pull card stable at desktop acceptance widths', async ({ page }) => {
    for (const width of [1920, 1600, 1440, 1366]) {
      await page.setViewportSize({ width, height: width === 1920 ? 1080 : width === 1366 ? 768 : 900 });
      await page.goto('/shipments');
      await expect(page.getByText('海运').first()).toBeVisible({ timeout: 15000 });
      await expect(page.getByText('手动整份 PDF 拉入点货', { exact: true })).toBeVisible();
      await expect(page.getByTestId('shipment-workflow-filter')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    }
  });

  test('shipments page defaults to in-progress filter with status actions', async ({ page }) => {
    await page.goto('/shipments');
    await expect(page.getByText('海运').first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('shipment-workflow-filter')).toBeVisible();
    await expect(page.getByTestId('shipment-filter-in_progress')).toBeVisible();
    await expect(page.getByTestId('shipment-filter-completed')).toBeVisible();
    await expect(page.getByTestId('shipment-filter-all')).toBeVisible();

    await page.getByTestId('shipment-filter-completed').click();
    await page.getByTestId('shipment-filter-all').click();
    await page.getByTestId('shipment-filter-in_progress').click();
  });

  test('receiving defaults to unfinished shipments and can switch status', async ({ page }) => {
    await page.goto('/receiving');
    await expect(page.getByText('点货').first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('receiving-workflow-filter')).toBeVisible();
    await expect(page.getByRole('combobox', { name: '海运状态' })).toContainText('未完成');

    const workflow = page.getByRole('combobox', { name: '海运状态' });
    await workflow.click({ force: true });
    await page.getByRole('option', { name: '已完成' }).click({ force: true });
    await expect(workflow).toContainText('已完成');

    await workflow.click({ force: true });
    await page.getByRole('option', { name: '全部' }).click({ force: true });
    await expect(workflow).toContainText('全部');
  });

  test('product pool shows workflow filter only in shipment view', async ({ page }) => {
    await page.goto('/products');
    await expect(page.getByText('商品池').first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('products-workflow-filter')).toHaveCount(0);

    await page.getByRole('button', { name: '已入海运 / 点货' }).click();
    await expect(page.getByTestId('products-workflow-filter')).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('combobox', { name: '海运状态' })).toContainText('未完成');
  });

  test('export still lists all shipments including completed labels when present', async ({ page, request }) => {
    const list = await (await request.get('/api/shipments?workflowStatus=all')).json();
    await page.goto('/export');
    await expect(page.getByText('导出').first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('export-shipment-select')).toBeVisible();
    if ((list.items ?? []).some((s: { workflowStatus?: string }) => s.workflowStatus === 'completed')) {
      const trigger = page.getByRole('combobox', { name: '海运批次' });
      await trigger.click({ force: true });
      await expect(page.getByRole('option', { name: /已完成/ })).toBeVisible();
      await page.keyboard.press('Escape');
    }
  });
});
