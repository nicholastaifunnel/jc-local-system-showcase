import fs from 'fs';
import path from 'path';
import { expect, test } from '@playwright/test';

const widths = [1920, 1600, 1440, 1366];

test.describe('manual whole-order pull lookup modal', () => {
  test('keeps the modal stable and renders exact membership counts at supported widths', async ({ page }) => {
    await page.route('**/api/shipments/manual-order-pull/options', (route) => route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ items: [{ id: 91, shipmentNo: 'SHIP-DEMO', displayName: '验收批次', unmatchedCount: 1 }] }),
    }));
    await page.route('**/api/shipments/91/unmatched-trackings', (route) => route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ items: [{ id: 92, tracking: 'ACTUAL-DEMO', normalizedTracking: 'ACTUAL-DEMO', itemName: '' }] }),
    }));
    await page.route('**/api/orders/by-pdf-tracking**', (route) => route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        normalizedTracking: 'PDF-DEMO',
        orders: [
          { id: 101, orderNo: 'ORDER-ONE', productCount: 1, totalActiveProductCount: 1, existingInShipmentCount: 1, missingCount: 0, quantityTotal: 10, sourceFilename: 'source.pdf', status: 'all_present', selectable: false },
          { id: 102, orderNo: 'ORDER-FIVE', productCount: 5, totalActiveProductCount: 5, existingInShipmentCount: 0, missingCount: 5, quantityTotal: 50, sourceFilename: 'source.pdf', status: 'available', selectable: true },
        ],
      }),
    }));

    fs.mkdirSync(path.join(process.cwd(), 'output', 'playwright'), { recursive: true });
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/shipments');
      await expect(page.getByRole('combobox', { name: '整单拉入海运批次' })).toBeVisible({ timeout: 15000 });
      await page.getByRole('combobox', { name: '整单拉入海运批次' }).click({ force: true });
      await page.getByRole('option', { name: 'SHIP-DEMO｜验收批次 · 未匹配 1' }).click({ force: true });
      await page.getByRole('combobox', { name: '实际 Tracking', exact: true }).click({ force: true });
      await page.getByRole('option', { name: 'ACTUAL-DEMO' }).click({ force: true });
      await page.getByPlaceholder('输入或粘贴 PDF 中的运输单号').fill('PDF-DEMO');
      await page.getByRole('button', { name: '查找 PDF', exact: true }).click();

      const modal = page.getByRole('heading', { name: '选择要拉入的 PDF' }).locator('..');
      await expect(modal).toBeVisible();
      await expect(page.getByText('已全部进入当前海运批次')).toBeVisible();
      await expect(page.getByText('可整份拉入')).toBeVisible();
      const checkboxes = modal.getByRole('checkbox');
      await expect(checkboxes).toHaveCount(2);
      await expect(checkboxes.nth(0)).toBeDisabled();
      await expect(checkboxes.nth(1)).toBeEnabled();
      const bounds = await modal.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      await page.screenshot({ path: path.join('output', 'playwright', `pdf-tracking-modal-${width}.png`), fullPage: true });
    }
  });
});
