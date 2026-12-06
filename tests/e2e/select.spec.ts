import { expect, test } from '@playwright/test';

async function openSelect(page: import('@playwright/test').Page, name: string) {
  const trigger = page.getByRole('combobox', { name });
  await expect(trigger).toBeVisible({ timeout: 15000 });
  await trigger.scrollIntoViewIfNeeded();
  await trigger.click({ force: true });
  const listbox = page.getByTestId('jc-select-listbox');
  if ((await listbox.count()) === 0) {
    await trigger.focus();
    await page.keyboard.press('Alt+ArrowDown');
  }
  if ((await listbox.count()) === 0) {
    await trigger.focus();
    await page.keyboard.press('ArrowDown');
  }
  await expect(listbox).toBeVisible({ timeout: 10000 });
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  return trigger;
}

test.describe('custom dark select controls', () => {
  test('receiving shipment select uses custom listbox without native select', async ({ page }) => {
    await page.goto('/receiving');
    await expect(page.getByText('点货').first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });
    await expect(page.locator('select')).toHaveCount(0);

    const trigger = await openSelect(page, '海运批次');
    const before = await trigger.innerText();
    const listbox = page.getByTestId('jc-select-listbox');
    const options = listbox.getByRole('option');
    const count = await options.count();
    expect(count).toBeGreaterThan(0);

    if (count > 1) {
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await expect(listbox).toHaveCount(0);
      await expect(trigger).not.toHaveText(before);
    } else {
      await page.keyboard.press('Escape');
      await expect(listbox).toHaveCount(0);
    }
  });

  test('supports keyboard navigation and escape close', async ({ page }) => {
    await page.goto('/export');
    await expect(page.getByText('导出').first()).toBeVisible({ timeout: 15000 });
    const trigger = await openSelect(page, '海运批次');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('jc-select-listbox')).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test('pdf library status filter uses custom select', async ({ page }) => {
    await page.goto('/pdf-library');
    await expect(page.getByText('PDF资料库').first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });

    const trigger = await openSelect(page, '解析状态');
    await expect(trigger).toContainText('全部状态');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('jc-select-listbox')).toHaveCount(0);
    await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });
    await expect(trigger).toContainText('解析成功');
  });

  test('settings selects are custom and keep values', async ({ page }) => {
    await page.goto('/settings');
    await expect(page.getByText('设置').first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });
    await expect(page.locator('select')).toHaveCount(0);

    const dateBasis = await openSelect(page, 'PDF 日期依据');
    await page.getByRole('option', { name: '发货日期' }).click({ force: true });
    await expect(page.getByTestId('jc-select-listbox')).toHaveCount(0);
    await expect(dateBasis).toContainText('发货日期');

    const retention = await openSelect(page, '图片保留月数');
    await page.getByRole('option', { name: '6 个月' }).click({ force: true });
    await expect(retention).toContainText('6 个月');
  });

  test('product pool shipment filter select works in shipment view', async ({ page }) => {
    await page.goto('/products');
    await expect(page.getByText('商品池').first()).toBeVisible({ timeout: 15000 });
    await page.getByRole('button', { name: '已入海运 / 点货' }).click();
    await expect(
      page.getByTestId('product-pool-table').or(page.getByText('暂无商品')),
    ).toBeVisible({ timeout: 30000 });

    const trigger = page.getByRole('combobox', { name: '海运批次筛选' });
    if ((await trigger.count()) === 0) {
      test.skip(true, 'Shipment filter not available');
      return;
    }
    await openSelect(page, '海运批次筛选');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('jc-select-listbox')).toHaveCount(0);
  });

  test('menu stays inside viewport at 1366 width', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto('/receiving');
    await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });
    await openSelect(page, '海运批次');
    const listbox = page.getByTestId('jc-select-listbox');
    const box = await listbox.boundingBox();
    expect(box).toBeTruthy();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(1366 + 1);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(768 + 1);
  });

  test('clicking outside closes the menu', async ({ page }) => {
    await page.goto('/export');
    await expect(page.getByText('导出').first()).toBeVisible({ timeout: 15000 });
    await openSelect(page, '海运批次');
    await page.mouse.click(8, 8);
    await expect(page.getByTestId('jc-select-listbox')).toHaveCount(0);
  });
});
