import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { HotsnetAdapter } from '../src/adapters/hotsnet-adapter.mjs';
import { SELECTORS } from '../src/constants.mjs';

const testDirectory = path.dirname(fileURLToPath(import.meta.url));

test('本地 fixture 验证精确匹配、行内编辑 selector 与 Dry Run 无写入', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(
      await readFile(path.join(testDirectory, 'fixtures', 'hotsnet-mock.html'), 'utf8'),
    );
    await page.locator(SELECTORS.searchInput).fill('A6103');
    await page.getByRole('button', { name: '查詢', exact: true }).click();

    const adapter = new HotsnetAdapter(page);
    const security = await adapter.detectSecurityState();
    assert.equal(security.isLoginPage, false);
    assert.equal(security.hasCaptcha, false);
    const result = await adapter.inspectCurrentSearchResults('A6103');
    assert.equal(result.matched, true);
    assert.equal(await result.row.locator(SELECTORS.editButton).count(), 1);
    await result.row.locator(SELECTORS.editButton).click();
    assert.equal(await adapter.assertEditProductCode('A6103'), 'A6103');
    assert.equal(await page.locator('input[type="file"]').count(), 2);
    assert.equal(await page.locator(SELECTORS.mainImageInput).count(), 1);
    await adapter.assertMainImageInput();
    assert.equal(await page.evaluate(() => window.saveClickCount), 0);
  } finally {
    await browser.close();
  }
});
