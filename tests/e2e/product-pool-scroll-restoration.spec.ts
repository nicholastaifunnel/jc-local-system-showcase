import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { expect, test, type Page } from '@playwright/test';

const TEST_IMAGE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL1lAAAAABJRU5ErkJggg==',
  'base64',
);

function seedLongProductPool(count = 80) {
  const db = new Database(process.env.TEST_DB_PATH!);
  db.pragma('foreign_keys = ON');
  const stamp = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const documentId = Number(
    db
      .prepare(
        `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status)
         VALUES (?, ?, ?, 'success')`,
      )
      .run(`pool-scroll-${stamp}.pdf`, `files/pdfs/pool-scroll-${stamp}.pdf`, `pool-scroll-${stamp}`)
      .lastInsertRowid,
  );
  const orderId = Number(
    db
      .prepare(
        `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
         VALUES (?, ?, ?, 100, 1.6)`,
      )
      .run(documentId, `POOL-SCROLL-${stamp}`, `POOL-SCROLL-${stamp}`).lastInsertRowid,
  );
  const imageDir = path.join(path.dirname(process.env.TEST_DB_PATH!), 'files', 'images');
  fs.mkdirSync(imageDir, { recursive: true });

  const productIds: number[] = [];
  for (let index = 1; index <= count; index += 1) {
    const productId = Number(
      db
        .prepare(
          `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_quantity,
            current_quantity, original_unit_price_rmb, original_line_total_rmb, short_name, short_name_status,
            reference_unit_cost_myr, selling_price_myr, source_type, active)
           VALUES (?, ?, ?, ?, 5, 5, 2, 10, ?, 'completed', 1.25, NULL, 'import', 1)`,
        )
        .run(orderId, documentId, index, `滚动商品 ${index}`, `滚动短名 ${index}`).lastInsertRowid,
    );
    productIds.push(productId);
    if (index % 10 === 0) {
      const imageName = `pool-scroll-${productId}.png`;
      fs.writeFileSync(path.join(imageDir, imageName), TEST_IMAGE);
      db.prepare(
        `INSERT INTO product_images (product_id, stored_path, original_filename, sha256, status, active)
         VALUES (?, ?, ?, ?, 'active', 1)`,
      ).run(productId, `files/images/${imageName}`, imageName, `pool-scroll-img-${productId}`);
    }
  }
  db.close();
  return { productIds, midId: productIds[Math.floor(count / 2)] };
}

async function scrollProductIntoComfortableView(page: Page, productId: number) {
  const row = page.getByTestId(`product-row-${productId}`);
  await expect(row).toBeVisible({ timeout: 30000 });
  await row.evaluate((el) => {
    el.scrollIntoView({ block: 'center' });
  });
  // Correct away from scrollIntoView centering toward a mid-viewport offset, then record.
  await page.evaluate(() => {
    window.scrollBy(0, -80);
  });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
  return page.evaluate((id) => {
    const el = document.querySelector<HTMLElement>(`[data-list-anchor="product:${id}"]`);
    if (!el) throw new Error('missing product row');
    return {
      top: el.getBoundingClientRect().top,
      scrollTop: window.scrollY,
    };
  }, productId);
}

test.describe('product pool scroll restoration', () => {
  test('quantity update keeps product visual offset', async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    const fixture = seedLongProductPool(90);
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto('/products?tab=all');
    await expect(page.getByTestId('product-pool-table')).toBeVisible({ timeout: 30000 });

    const before = await scrollProductIntoComfortableView(page, fixture.midId);
    await page.getByTestId(`product-row-${fixture.midId}`).getByRole('button', { name: '修改' }).click();
    const qtyInput = page.locator('.jc-modal-panel input').first();
    await expect(qtyInput).toBeVisible();
    await qtyInput.fill('17');
    await page.locator('.jc-modal-panel').getByRole('button', { name: '保存' }).click();
    await expect(page.getByTestId(`product-row-${fixture.midId}`)).toContainText('17');
    await expect.poll(async () => {
      return page.evaluate((id) => {
        const el = document.querySelector<HTMLElement>(`[data-list-anchor="product:${id}"]`);
        return el ? el.getBoundingClientRect().top : null;
      }, fixture.midId);
    }).not.toBeNull();

    const afterTop = await page.evaluate((id) => {
      const el = document.querySelector<HTMLElement>(`[data-list-anchor="product:${id}"]`);
      return el!.getBoundingClientRect().top;
    }, fixture.midId);
    expect(Math.abs(afterTop - before.top)).toBeLessThanOrEqual(16);
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
    expect(errors).toEqual([]);
  });

  test('selling price and short name updates keep position', async ({ page }) => {
    test.setTimeout(120_000);
    const fixture = seedLongProductPool(70);
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto('/products?tab=all');
    await expect(page.getByTestId('product-pool-table')).toBeVisible({ timeout: 30000 });

    const targetId = fixture.productIds[40];
    const before = await scrollProductIntoComfortableView(page, targetId);

    await page.getByTestId(`selling-price-edit-${targetId}`).click();
    await page.getByTestId(`selling-price-input-${targetId}`).fill('4.50');
    await page.getByTestId(`selling-price-save-${targetId}`).click();
    await expect(page.getByTestId(`selling-price-value-${targetId}`)).toHaveText('RM4.50');

    const afterSell = await page.evaluate((id) => {
      const el = document.querySelector<HTMLElement>(`[data-list-anchor="product:${id}"]`);
      return el!.getBoundingClientRect().top;
    }, targetId);
    expect(Math.abs(afterSell - before.top)).toBeLessThanOrEqual(16);

    await page.getByTestId(`short-name-input-${targetId}`).fill('位置保持短名');
    await page.getByTestId(`short-name-save-${targetId}`).click();
    await expect(page.getByTestId(`short-name-saved-${targetId}`)).toBeVisible();
    const afterShort = await page.evaluate((id) => {
      const el = document.querySelector<HTMLElement>(`[data-list-anchor="product:${id}"]`);
      return el!.getBoundingClientRect().top;
    }, targetId);
    expect(Math.abs(afterShort - before.top)).toBeLessThanOrEqual(16);
  });

  test('hard refresh restores product region and clears selection', async ({ page }) => {
    test.setTimeout(120_000);
    const fixture = seedLongProductPool(80);
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto('/products?tab=all');
    await expect(page.getByTestId('product-pool-table')).toBeVisible({ timeout: 30000 });

    const targetId = fixture.productIds[45];
    await scrollProductIntoComfortableView(page, targetId);
    await page.getByTestId(`product-select-${targetId}`).check();
    await expect(page.getByTestId('product-bulk-action-bar')).toBeVisible();

    await expect.poll(() =>
      page.evaluate(() => {
        const raw = sessionStorage.getItem('jc:list-context:v1:/products');
        return raw ? (JSON.parse(raw) as { scrollTop: number }).scrollTop : 0;
      }),
    ).toBeGreaterThan(200);

    await page.reload();
    await expect(page.getByTestId('product-pool-table')).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId('product-bulk-action-bar')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(150);
    await expect(page.getByTestId(`product-row-${targetId}`)).toBeVisible();
  });
});
