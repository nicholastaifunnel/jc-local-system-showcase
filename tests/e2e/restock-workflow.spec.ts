import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { expect, test } from '@playwright/test';

const TEST_IMAGE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL1lAAAAABJRU5ErkJggg==',
  'base64',
);

function seedRestockFixture() {
  const db = new Database(process.env.TEST_DB_PATH!);
  db.pragma('foreign_keys = ON');
  const initialPendingCount = (db.prepare(
    `SELECT COUNT(*) AS count FROM shipment_product_links WHERE restock_status = 'pending'`,
  ).get() as { count: number }).count;
  const document = db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status)
     VALUES ('restock-e2e.pdf', 'files/pdfs/restock-e2e.pdf', 'restock-e2e-hash', 'success')`,
  ).run();
  const documentId = Number(document.lastInsertRowid);
  const orderId = Number(db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, 'RESTOCK-E2E-ORDER', 'RESTOCK-E2E-ORDER', 120, 1.6)`,
  ).run(documentId).lastInsertRowid);
  const sourceShipmentId = Number(db.prepare(
    `INSERT INTO shipments (shipment_no, display_name, imported_at)
     VALUES ('RESTOCK-E2E-SOURCE', '补货 E2E 来源', '2000-01-01 00:00:00')`,
  ).run().lastInsertRowid);
  const targetShipmentId = Number(db.prepare(
    `INSERT INTO shipments (shipment_no, display_name, imported_at)
     VALUES ('RESTOCK-E2E-TARGET', '补货 E2E 目标', '2000-01-02 00:00:00')`,
  ).run().lastInsertRowid);
  const productIds: number[] = [];
  const receivingIds: number[] = [];
  const linkIds: number[] = [];
  for (let index = 1; index <= 12; index += 1) {
    const shortName = index === 1
      ? '补货流程商品 1 超长标题用于验证两行截断不会把数量编号和状态列推出可视区域'
      : `补货流程商品 ${index}`;
    const productId = Number(db.prepare(
      `INSERT INTO products
         (order_id, document_id, pdf_item_index, original_name, original_quantity, current_quantity,
          original_unit_price_rmb, original_line_total_rmb, short_name, short_name_status,
          reference_unit_cost_myr, source_type, active)
       VALUES (?, ?, ?, ?, 7, 7, 4, 28, ?, 'completed', 2.75, 'import', 1)`,
    ).run(orderId, documentId, index, `Restock E2E Product ${index}`, shortName).lastInsertRowid);
    productIds.push(productId);
    const status = index <= 2 ? 'none' : 'pending';
    const linkId = Number(db.prepare(
      `INSERT INTO shipment_product_links
         (shipment_id, product_id, matched_order_id, restock_status)
       VALUES (?, ?, ?, ?)`,
    ).run(sourceShipmentId, productId, orderId, status).lastInsertRowid);
    linkIds.push(linkId);
    const receivingId = Number(db.prepare(
      `INSERT INTO receiving_records
         (shipment_id, product_id, default_quantity, received_quantity, reference_unit_cost_myr, status)
       VALUES (?, ?, 7, 5, 2.75, 'draft')`,
    ).run(sourceShipmentId, productId).lastInsertRowid);
    receivingIds.push(receivingId);
  }
  const imageDir = path.join(path.dirname(process.env.TEST_DB_PATH!), 'files', 'images');
  fs.mkdirSync(imageDir, { recursive: true });
  for (const index of [0, 1]) {
    const filename = `restock-e2e-${index + 1}.png`;
    fs.writeFileSync(path.join(imageDir, filename), TEST_IMAGE);
    db.prepare(
      `INSERT INTO product_images (product_id, stored_path, original_filename, sha256, status, active)
       VALUES (?, ?, ?, ?, 'active', 1)`,
    ).run(productIds[index], `files/images/${filename}`, filename, `restock-e2e-image-${index + 1}`);
  }
  db.prepare(`INSERT INTO shipment_product_links (shipment_id, product_id) VALUES (?, ?)`)
    .run(targetShipmentId, productIds[0]);
  db.prepare(
    `INSERT INTO receiving_records
       (shipment_id, product_id, default_quantity, received_quantity, reference_unit_cost_myr, status)
     VALUES (?, ?, 7, 7, 2.75, 'draft')`,
  ).run(targetShipmentId, productIds[0]);
  const productCount = (db.prepare('SELECT COUNT(*) AS count FROM products').get() as { count: number }).count;
  db.close();
  return { sourceShipmentId, targetShipmentId, productIds, receivingIds, linkIds, productCount, initialPendingCount };
}

test('completes the isolated restock UI workflow with duplicate skip and reversible refund', async ({ page }) => {
  test.setTimeout(120_000);
  const fixture = seedRestockFixture();
  const requests: Array<{ method: string; path: string }> = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.origin === new URL(page.url() || 'http://localhost').origin || url.pathname.startsWith('/api/')) {
      requests.push({ method: request.method(), path: url.pathname });
    }
  });
  await page.setViewportSize({ width: 1366, height: 768 });

  await page.goto(`/receiving?shipmentId=${fixture.sourceShipmentId}&status=pending`);
  const firstRow = page.getByTestId(`receiving-row-${fixture.receivingIds[0]}`);
  const secondRow = page.getByTestId(`receiving-row-${fixture.receivingIds[1]}`);
  await expect(firstRow).toBeVisible();
  const receivingImageButton = firstRow.locator('[data-testid^="product-image-"] button');
  await expect(receivingImageButton).toBeVisible();
  await receivingImageButton.click();
  await expect(page.getByTestId('image-preview-modal')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('image-preview-modal')).toHaveCount(0);
  await firstRow.locator('input[type="checkbox"]').check();
  await secondRow.locator('input[type="checkbox"]').check();
  await page.getByTestId('move-to-restock').click();
  await expect(page.getByTestId('restock-move-confirmation')).toContainText('补货流程商品 1');
  await expect(page.getByTestId('restock-move-confirmation')).toContainText('数量 7');
  await page.getByTestId('restock-move-confirmation').getByRole('button', { name: '确认转入' }).click();
  await expect(firstRow).toHaveCount(0);
  await expect(secondRow).toHaveCount(0);

  await page.getByRole('link', { name: '补货' }).click();
  await expect(page).toHaveURL(/\/restock/);
  await expect(page.getByTestId(`restock-row-${fixture.linkIds[0]}`)).toBeVisible();
  await expect(page.getByTestId('restock-tab-pending')).toContainText('待处理');
  await expect(page.getByTestId('restock-table-header')).toBeVisible();
  await expect(page.getByTestId('restock-table-header')).toContainText('图片');
  await expect(page.getByTestId('restock-table-header')).toContainText('商品资料');
  await expect(page.getByTestId('restock-table-header')).toContainText('完整数量');
  await expect(page.getByTestId('restock-table-header')).toContainText('已收数量');
  await expect(page.getByTestId('restock-table-header')).toContainText('商品编号');
  await expect(page.getByTestId('restock-table-header')).toContainText('补货状态');
  await expect(page.locator('[data-testid^="restock-row-"]')).toHaveCount(fixture.initialPendingCount + 12);

  const firstRestock = page.getByTestId(`restock-row-${fixture.linkIds[0]}`);
  const secondRestock = page.getByTestId(`restock-row-${fixture.linkIds[1]}`);
  await firstRestock.scrollIntoViewIfNeeded();
  await expect(page.getByTestId(`restock-product-info-${fixture.linkIds[0]}`)).toContainText('Restock E2E Product 1');
  await expect(page.getByTestId(`restock-product-info-${fixture.linkIds[0]}`)).toContainText('RESTOCK-E2E-ORDER');
  await expect(page.getByTestId(`restock-product-info-${fixture.linkIds[0]}`)).toContainText('补货 E2E 来源');
  await expect(page.getByTestId(`restock-product-info-${fixture.linkIds[0]}`)).toContainText(`Product ID：${fixture.productIds[0]}`);
  await expect(page.getByTestId(`restock-product-info-${fixture.linkIds[0]}`)).toContainText(`Receiving ID：${fixture.receivingIds[0]}`);
  await expect(page.getByTestId(`restock-product-info-${fixture.linkIds[0]}`)).toContainText('参考成本：RM2.75');
  await expect(page.getByTestId(`restock-quantity-${fixture.linkIds[0]}`)).toHaveText('7');
  await expect(page.getByTestId(`restock-received-${fixture.linkIds[0]}`)).toHaveText('5');
  await expect(page.getByTestId(`restock-code-${fixture.linkIds[0]}`)).toContainText('—');
  await expect(page.getByTestId(`restock-status-${fixture.linkIds[0]}`)).toHaveText('待处理');
  await expect(page.getByTestId(`restock-image-cell-${fixture.linkIds[0]}`).locator('[data-testid^="product-image-"]')).toBeVisible();

  const firstRestockImageButton = firstRestock.locator('[data-testid^="product-image-"] button');
  const secondRestockImageButton = secondRestock.locator('[data-testid^="product-image-"] button');
  const previewModal = page.getByTestId('image-preview-modal');
  await expect(firstRestockImageButton).toHaveAccessibleName(/查看「.*」大图/);
  await expect(secondRestockImageButton).toHaveAccessibleName(/查看「.*」大图/);
  await expect(firstRestockImageButton.locator('img')).toBeVisible();
  await expect(secondRestockImageButton.locator('img')).toBeVisible();
  const imageRequestsBeforePreview = requests.filter((request) => request.path.startsWith('/api/product-images/')).length;
  const writesBeforePreview = requests.filter((request) => ['POST', 'PATCH', 'DELETE'].includes(request.method)).length;

  await firstRestockImageButton.click();
  await expect(previewModal).toBeVisible();
  await expect(page.getByTestId('image-preview-image')).toHaveAttribute('src', `/api/product-images/${fixture.productIds[0]}`);
  const previewLayout = await page.getByTestId('image-preview-image').evaluate((image) => {
    const rect = image.getBoundingClientRect();
    return {
      width: rect.width,
      height: rect.height,
      naturalWidth: (image as HTMLImageElement).naturalWidth,
      naturalHeight: (image as HTMLImageElement).naturalHeight,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    };
  });
  expect(previewLayout.naturalWidth).toBeGreaterThan(0);
  expect(previewLayout.naturalHeight).toBeGreaterThan(0);
  expect(previewLayout.width).toBeLessThanOrEqual(previewLayout.viewportWidth);
  expect(previewLayout.height).toBeLessThanOrEqual(previewLayout.viewportHeight);
  await expect(firstRestock.locator('input[type="checkbox"]')).not.toBeChecked();
  await page.getByTestId('image-preview-close').click();
  await expect(previewModal).toHaveCount(0);

  await firstRestockImageButton.focus();
  await page.keyboard.press('Enter');
  await expect(previewModal).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(previewModal).toHaveCount(0);

  await firstRestockImageButton.click();
  await expect(previewModal).toBeVisible();
  await previewModal.click({ position: { x: 1, y: 1 } });
  await expect(previewModal).toHaveCount(0);

  await firstRestock.locator('input[type="checkbox"]').check();
  await expect(page.getByTestId('restock-bulk-action-bar')).toContainText('已选择 1 件');
  await firstRestockImageButton.click();
  await expect(previewModal).toBeVisible();
  await expect(firstRestock.locator('input[type="checkbox"]')).toBeChecked();
  await expect(page.getByTestId('restock-bulk-action-bar')).toContainText('已选择 1 件');
  await page.getByTestId('image-preview-close').click();
  await firstRestock.locator('input[type="checkbox"]').uncheck();

  await secondRestockImageButton.click();
  await expect(previewModal).toBeVisible();
  await expect(page.getByTestId('image-preview-image')).toHaveAttribute('src', `/api/product-images/${fixture.productIds[1]}`);
  await page.keyboard.press('Escape');
  await expect(previewModal).toHaveCount(0);
  expect(requests.filter((request) => request.path.startsWith('/api/product-images/'))).toHaveLength(imageRequestsBeforePreview);
  expect(requests.filter((request) => ['POST', 'PATCH', 'DELETE'].includes(request.method))).toHaveLength(writesBeforePreview);

  const layout = await page.evaluate((ids) => {
    const header = document.querySelector<HTMLElement>('[data-testid="restock-table-header"]')!;
    const rows = ids.map((id) => document.querySelector<HTMLElement>(`[data-testid="restock-row-${id}"]`)!);
    const cellXs = (row: HTMLElement) => Array.from(row.children).map((cell) => (cell as HTMLElement).getBoundingClientRect().x);
    const title = document.querySelector<HTMLElement>(`[data-testid="restock-product-name-${ids[0]}"]`)!;
    const image = document.querySelector<HTMLElement>(`[data-testid="restock-image-cell-${ids[0]}"]`)!.firstElementChild as HTMLElement;
    return {
      headerWidth: header.getBoundingClientRect().width,
      rowWidths: rows.map((row) => row.getBoundingClientRect().width),
      rowHeights: rows.map((row) => row.getBoundingClientRect().height),
      headerXs: cellXs(header),
      rowXs: rows.map(cellXs),
      imageWidth: image.getBoundingClientRect().width,
      imageHeight: image.getBoundingClientRect().height,
      titleClamp: getComputedStyle(title).webkitLineClamp,
      gridTemplate: getComputedStyle(rows[0]).gridTemplateColumns,
    };
  }, [fixture.linkIds[0], fixture.linkIds[1], fixture.linkIds[2]]);
  expect(layout.rowWidths.every((width) => Math.abs(width - layout.headerWidth) <= 1)).toBe(true);
  expect(layout.rowHeights.every((height) => height <= 140)).toBe(true);
  expect(layout.imageWidth).toBe(96);
  expect(layout.imageHeight).toBe(96);
  // Complete product names must not be line-clamped (see a354d81 / product-name-spec-display).
  expect(layout.titleClamp === 'none' || layout.titleClamp === '').toBe(true);
  for (const rowXs of layout.rowXs) {
    expect(rowXs).toHaveLength(layout.headerXs.length);
    rowXs.forEach((x, index) => expect(Math.abs(x - layout.headerXs[index])).toBeLessThanOrEqual(1));
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  const search = page.getByTestId('restock-search');
  await firstRestockImageButton.click();
  await expect(previewModal).toBeVisible();
  await search.fill('Restock E2E Product 2');
  await expect(page.locator('[data-testid^="restock-row-"]')).toHaveCount(1);
  await expect(previewModal).toHaveCount(0);
  await secondRestockImageButton.click();
  await expect(previewModal).toBeVisible();
  await expect(page.getByTestId('image-preview-image')).toHaveAttribute('src', `/api/product-images/${fixture.productIds[1]}`);
  await page.getByTestId('image-preview-close').click();
  await page.getByRole('button', { name: '清除筛选' }).click();
  await search.fill('补货流程商品 12');
  await expect(page).toHaveURL(/q=/);
  await expect(page.locator('[data-testid^="restock-row-"]')).toHaveCount(1);
  await page.getByText('选择当前筛选结果').click();
  await expect(page.getByTestId('restock-bulk-action-bar')).toContainText('已选择 1 件');
  await page.getByTestId('restock-bulk-action-bar').getByRole('button', { name: '取消选择' }).click();
  await page.getByRole('button', { name: '清除筛选' }).click();
  await expect(page).not.toHaveURL(/q=/);
  await expect(page.locator('[data-testid^="restock-row-"]')).toHaveCount(fixture.initialPendingCount + 12);

  await firstRestockImageButton.click();
  await expect(previewModal).toBeVisible();
  await page.reload();
  await expect(previewModal).toHaveCount(0);

  const bottomRow = page.getByTestId(`restock-row-${fixture.linkIds[0]}`);
  await bottomRow.scrollIntoViewIfNeeded();
  await page.waitForTimeout(350);
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await page.reload();
  await expect(bottomRow).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);

  await firstRestock.scrollIntoViewIfNeeded();
  await firstRestock.locator('input[type="checkbox"]').check();
  await secondRestock.locator('input[type="checkbox"]').check();
  const bulkBar = page.getByTestId('restock-bulk-action-bar');
  const bulkBox = await bulkBar.boundingBox();
  expect((bulkBox?.y ?? 1000) + (bulkBox?.height ?? 0)).toBeLessThanOrEqual(768);
  await page.getByTestId('restock-open-transfer').click();
  await page.getByTestId('restock-target-shipment').getByRole('combobox').click();
  await page.getByTestId(`jc-select-option-${fixture.targetShipmentId}`).click();
  await page.getByRole('button', { name: '执行预检' }).click();
  const preflight = page.getByTestId('restock-preflight-result');
  await expect(preflight).toContainText('可带入 1 件');
  await expect(preflight).toContainText('目标已存在待点货记录');

  await page.reload();
  await expect(page.getByTestId('restock-transfer-modal')).toHaveCount(0);
  await expect(page.getByTestId('restock-bulk-action-bar')).toHaveCount(0);
  await firstRestock.locator('input[type="checkbox"]').check();
  await secondRestock.locator('input[type="checkbox"]').check();
  await page.getByTestId('restock-open-transfer').click();
  await page.getByTestId('restock-target-shipment').getByRole('combobox').click();
  await page.getByTestId(`jc-select-option-${fixture.targetShipmentId}`).click();
  await page.getByRole('button', { name: '执行预检' }).click();
  await page.getByTestId('restock-confirm-transfer').click();
  await expect(secondRestock).toHaveCount(0);
  await expect(firstRestock).toBeVisible();

  await firstRestock.locator('input[type="checkbox"]').check();
  await bulkBar.getByRole('button', { name: '退款完成' }).click();
  await expect(firstRestock).toHaveCount(0);
  await page.getByTestId('restock-tab-refunded').click();
  await expect(page).toHaveURL(/status=refunded/);
  const refundedRow = page.getByTestId(`restock-row-${fixture.linkIds[0]}`);
  await expect(refundedRow).toBeVisible();
  await expect(page.getByTestId('restock-table-header')).toBeVisible();
  await expect(page.getByTestId(`restock-status-${fixture.linkIds[0]}`)).toHaveText('已退款');
  expect(await refundedRow.evaluate((row) => getComputedStyle(row).gridTemplateColumns)).toBe(layout.gridTemplate);
  expect(await refundedRow.locator(':scope > *').count()).toBe(layout.headerXs.length);
  await refundedRow.locator('[data-testid^="product-image-"] button').click();
  await expect(previewModal).toBeVisible();
  await page.getByTestId('restock-tab-pending').evaluate((button) => (button as HTMLButtonElement).click());
  await expect(previewModal).toHaveCount(0);
  await page.getByTestId('restock-tab-refunded').click();
  await expect(refundedRow).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/status=refunded/);
  await expect(refundedRow).toBeVisible();
  await expect(page.getByTestId('restock-bulk-action-bar')).toHaveCount(0);
  await refundedRow.locator('input[type="checkbox"]').check();
  await page.getByTestId('restock-bulk-action-bar').getByRole('button', { name: '取消退款' }).click();
  await expect(refundedRow).toHaveCount(0);
  await page.getByTestId('restock-tab-pending').click();
  await expect(firstRestock).toBeVisible();
  await firstRestock.locator('[data-testid^="product-image-"] button').click();
  await expect(previewModal).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(previewModal).toHaveCount(0);

  await page.goto(`/receiving?shipmentId=${fixture.targetShipmentId}&status=pending`);
  await expect(page.getByText('补货流程商品 2')).toBeVisible();
  await expect(page.getByTestId('receiving-table')).toContainText('7');
  await expect(page.getByTestId('receiving-table')).toContainText('RM2.75');

  const db = new Database(process.env.TEST_DB_PATH!, { readonly: true });
  expect(db.prepare('SELECT COUNT(*) AS count FROM products').get()).toEqual({ count: fixture.productCount });
  expect(db.prepare(
    `SELECT default_quantity, received_quantity, reference_unit_cost_myr, product_code, status, confirmed_at
     FROM receiving_records WHERE shipment_id = ? AND product_id = ?`,
  ).get(fixture.targetShipmentId, fixture.productIds[1])).toEqual({
    default_quantity: 7, received_quantity: 7, reference_unit_cost_myr: 2.75,
    product_code: null, status: 'draft', confirmed_at: null,
  });
  expect(db.prepare(
    `SELECT restock_status, restock_target_shipment_id FROM shipment_product_links WHERE id = ?`,
  ).get(fixture.linkIds[1])).toEqual({
    restock_status: 'transferred', restock_target_shipment_id: fixture.targetShipmentId,
  });
  expect(db.prepare('SELECT restock_status FROM shipment_product_links WHERE id = ?').get(fixture.linkIds[0]))
    .toEqual({ restock_status: 'pending' });
  db.close();

  expect(requests.some((request) => request.path === '/api/export/run')).toBe(false);
  expect(requests.some((request) => request.path.includes('match') || request.path.includes('repair'))).toBe(false);
  expect(requests.filter((request) => request.method === 'DELETE')).toHaveLength(0);
});
