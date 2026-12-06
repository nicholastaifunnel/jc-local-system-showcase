import { expect, test, type Locator } from '@playwright/test';
import { PRODUCT_POOL_IMAGE_SIZE_PX } from '../../lib/product-pool-ui';

async function expectFontMetrics(
  locator: Locator,
  expected: { fontSize: string; lineHeight?: string },
) {
  const metrics = await locator.evaluate((el) => {
    const style = window.getComputedStyle(el);
    return {
      fontSize: style.fontSize,
      lineHeight: style.lineHeight,
    };
  });
  expect(metrics.fontSize).toBe(expected.fontSize);
  if (expected.lineHeight) expect(metrics.lineHeight).toBe(expected.lineHeight);
}

test.describe('product pool inline editing', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/products');
    await expect(page.getByText('商品池').first()).toBeVisible({ timeout: 15000 });
    await expect(
      page.getByTestId('product-pool-table').or(page.getByText('暂无商品')),
    ).toBeVisible({ timeout: 30000 });
    const allResponse = page.waitForResponse(
      (res) => res.url().includes('/api/products') && res.url().includes('filter=all'),
    );
    await page.getByRole('button', { name: '全部商品' }).click();
    await allResponse;
    await expect(
      page.getByTestId('product-pool-table').or(page.getByText('暂无商品')),
    ).toBeVisible({ timeout: 30000 });
  });

  test('shows larger product images that open preview', async ({ page }) => {
    const imageCell = page.locator('[data-testid^="product-image-"]:not([data-testid*="placeholder"])').first();
    const placeholder = page.locator('[data-testid^="product-image-placeholder-"]').first();
    const hasImage = (await imageCell.count()) > 0;
    if (hasImage) {
      const box = await imageCell.boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(88);
      expect(box?.width).toBeLessThanOrEqual(100);
      expect(box?.height).toBeGreaterThanOrEqual(88);
      expect(box?.height).toBeLessThanOrEqual(100);
      expect(Math.round(box?.width ?? 0)).toBe(PRODUCT_POOL_IMAGE_SIZE_PX);

      await Promise.all([page.waitForSelector('img[alt="预览"]'), imageCell.locator('button').click()]);
      await expect(page.getByRole('dialog')).toBeVisible();
    } else {
      await expect(placeholder).toBeVisible();
      const box = await placeholder.boundingBox();
      expect(Math.round(box?.width ?? 0)).toBe(PRODUCT_POOL_IMAGE_SIZE_PX);
    }
  });

  test('renders inline short name textarea with current value', async ({ page }) => {
    const textarea = page.locator('[data-testid^="short-name-input-"]').first();
    await expect(textarea).toBeVisible();
    const value = await textarea.inputValue();
    expect(value.length).toBeGreaterThan(0);

    const box = await textarea.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(60);

    await expect(page.getByRole('button', { name: '编辑' })).toHaveCount(0);
    await expect(page.getByText('编辑直播短名')).toHaveCount(0);
  });

  test('matches confirmed product pool typography at desktop widths', async ({ page }) => {
    for (const width of [1920, 1600, 1440, 1366]) {
      await page.setViewportSize({
        width,
        height: width === 1920 ? 1080 : width === 1366 ? 768 : 900,
      });

      const originalName = page.locator('[data-testid^="product-original-name-"]').first();
      const shortNameInput = page.locator('[data-testid^="short-name-input-"]').first();
      const spec = page.locator('[data-testid^="product-spec-"]').first();
      const color = page.locator('[data-testid^="product-color-"]').first();

      await expect(originalName).toBeVisible();
      await expect(shortNameInput).toBeVisible();

      await expectFontMetrics(originalName, { fontSize: '14px' });
      const originalWeight = await originalName.evaluate((el) => window.getComputedStyle(el).fontWeight);
      expect(['700', 'bold'].includes(originalWeight)).toBe(true);

      await expectFontMetrics(shortNameInput, { fontSize: '12px' });
      const shortWeight = await shortNameInput.evaluate((el) => window.getComputedStyle(el).fontWeight);
      expect(['400', 'normal'].includes(shortWeight)).toBe(true);

      if ((await spec.count()) > 0) {
        await expectFontMetrics(spec, { fontSize: '12px' });
        const specWeight = await spec.evaluate((el) => window.getComputedStyle(el).fontWeight);
        expect(['400', 'normal'].includes(specWeight)).toBe(true);
      }
      if ((await color.count()) > 0) {
        await expectFontMetrics(color, { fontSize: '12px' });
        const colorWeight = await color.evaluate((el) => window.getComputedStyle(el).fontWeight);
        expect(['400', 'normal'].includes(colorWeight)).toBe(true);
      }
    }
  });

  test('keeps product pool typography across pool views', async ({ page }) => {
    for (const label of ['商品池商品', '已入海运 / 点货', '全部商品']) {
      await page.getByRole('button', { name: label }).click();
      await expect(
        page.getByTestId('product-pool-table').or(page.getByText('暂无商品')),
      ).toBeVisible({ timeout: 30000 });

      if ((await page.getByTestId('product-pool-table').count()) === 0) continue;

      const originalName = page.locator('[data-testid^="product-original-name-"]').first();
      const shortNameInput = page.locator('[data-testid^="short-name-input-"]').first();
      if ((await originalName.count()) === 0) continue;
      await expect(originalName).toBeVisible();
      const fontSize = await originalName.evaluate((el) => window.getComputedStyle(el).fontSize);
      if (!fontSize) continue;
      await expectFontMetrics(originalName, { fontSize: '14px' });
      await expectFontMetrics(shortNameInput, { fontSize: '12px' });
    }
  });

  test('searches every product tab without clearing the search text', async ({ page }) => {
    const search = page.getByTestId('product-pool-search');
    await search.fill('E2E 测试商品二');
    await expect(page.getByText('E2E 测试商品二')).toBeVisible();
    await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('E2E 测试商品二');
    await page.getByRole('button', { name: '全部商品' }).click();
    await expect(search).toHaveValue('E2E 测试商品二');
    await expect(page.getByText('E2E 测试商品二')).toBeVisible();
    await page.getByRole('button', { name: '已入海运 / 点货' }).click();
    await expect(search).toHaveValue('E2E 测试商品二');
    await expect(page.getByText('没有找到符合条件的商品')).toBeVisible();
    await search.fill('');
    await expect(page.getByTestId('product-pool-table')).toBeVisible();
  });

  test('enables save after edit and persists without full reload', async ({ page }) => {
    const rows = page.locator('[data-testid^="product-row-"]');
    const count = await rows.count();
    test.skip(count < 2, 'Need at least 2 products for multi-row isolation test');

    const firstRow = rows.nth(0);
    const secondRow = rows.nth(1);

    const firstId = (await firstRow.getAttribute('data-testid'))!.replace('product-row-', '');
    const secondId = (await secondRow.getAttribute('data-testid'))!.replace('product-row-', '');

    const firstInput = page.getByTestId(`short-name-input-${firstId}`);
    const secondInput = page.getByTestId(`short-name-input-${secondId}`);
    const firstSave = page.getByTestId(`short-name-save-${firstId}`);
    const secondSave = page.getByTestId(`short-name-save-${secondId}`);

    const originalFirst = await firstInput.inputValue();
    const originalSecond = await secondInput.inputValue();

    await expect(firstSave).toBeDisabled();
    await firstInput.fill(`${originalFirst} E2E`);
    await expect(firstSave).toBeEnabled();
    await expect(page.getByTestId(`short-name-unsaved-${firstId}`)).toBeVisible();

    await secondInput.fill(`${originalSecond} 未保存`);
    await expect(secondSave).toBeEnabled();

    const patchPromise = page.waitForResponse(
      (res) => res.url().includes(`/api/products/${firstId}`) && res.request().method() === 'PATCH',
    );
    await firstSave.click();
    const patchRes = await patchPromise;
    expect(patchRes.ok()).toBeTruthy();
    await expect(page.getByTestId(`short-name-saved-${firstId}`)).toBeVisible();

    await expect(secondInput).toHaveValue(`${originalSecond} 未保存`);
    await expect(secondSave).toBeEnabled();

    await firstInput.fill(originalFirst);
    await firstSave.click();
    await expect(page.getByTestId(`short-name-saved-${firstId}`)).toBeVisible();
  });

  test('shows Chinese error when saving empty short name', async ({ page }) => {
    const textarea = page.locator('[data-testid^="short-name-input-"]').first();
    const saveBtn = page.locator('[data-testid^="short-name-save-"]').first();
    const original = await textarea.inputValue();

    await textarea.fill('');
    await saveBtn.click();
    await expect(page.locator('[data-testid^="short-name-error-"]').first()).toContainText('直播短名不能为空');

    await textarea.fill(original);
  });
});
