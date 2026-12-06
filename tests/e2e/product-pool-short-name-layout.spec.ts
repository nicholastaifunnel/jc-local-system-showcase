import { expect, test } from '@playwright/test';

test.describe('product pool short-name layout', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/products');
    await expect(page.getByText('商品池').first()).toBeVisible({ timeout: 15000 });
    const response = page.waitForResponse(
      (res) => res.url().includes('/api/products') && res.url().includes('filter=all'),
    );
    await page.getByRole('button', { name: '全部商品' }).click();
    await response;
  });

  test('renders only the base short-name editor and aligned save button', async ({ page }) => {
    const rows = page.locator('[data-testid^="product-row-"]');
    test.skip((await rows.count()) === 0, 'Need product-pool fixtures');

    for (const width of [1920, 1600, 1440, 1366]) {
      await page.setViewportSize({ width, height: 900 });
      const firstInput = rows.nth(0).locator('[data-testid^="short-name-input-"]');
      const firstSave = rows.nth(0).locator('[data-testid^="short-name-save-"]');
      await expect(firstInput).toBeVisible();
      await expect(firstSave).toBeVisible();
      await expect(firstInput.locator('xpath=..').locator(':scope > *')).toHaveCount(2);

      const rowCount = await rows.count();
      if (rowCount < 2) continue;
      const secondInput = rows.nth(1).locator('[data-testid^="short-name-input-"]');
      const secondSave = rows.nth(1).locator('[data-testid^="short-name-save-"]');
      const [firstInputBox, secondInputBox, firstSaveBox, secondSaveBox] = await Promise.all([
        firstInput.boundingBox(),
        secondInput.boundingBox(),
        firstSave.boundingBox(),
        secondSave.boundingBox(),
      ]);
      expect(firstInputBox?.x).toBe(secondInputBox?.x);
      expect(firstInputBox?.width).toBe(secondInputBox?.width);
      expect(firstSaveBox?.x).toBe(secondSaveBox?.x);
    }
  });
});
