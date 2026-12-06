import crypto from 'crypto';
import Database from 'better-sqlite3';
import ExcelJS from 'exceljs';
import fs from 'fs';
import * as XLSX from 'xlsx';
import { expect, test } from '@playwright/test';

function hashRows(db: Database.Database, sql: string) {
  return crypto.createHash('sha256').update(JSON.stringify(db.prepare(sql).all())).digest('hex');
}

function seedOrderProductExcelFixture() {
  const db = new Database(process.env.TEST_DB_PATH!);
  const suffix = `e2e-${Date.now()}`;
  const docId = Number(db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, imported_at, parse_status)
     VALUES (?, 'files/pdfs/order-product-e2e.pdf', ?, '2026-07-10 12:00:00', 'success')`,
  ).run(`${suffix}.pdf`, suffix).lastInsertRowid);
  const insertOrder = db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, ordered_at, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, ?, ?, ?, 20, 1.6)`,
  );
  const orderA = Number(insertOrder.run(docId, '00000000000000000011', `${suffix}-a`, '2026-07-10').lastInsertRowid);
  const orderB = Number(insertOrder.run(docId, '00000000000000000012', `${suffix}-b`, '2026-07-10 08:15:00').lastInsertRowid);
  const oldOrder = Number(insertOrder.run(docId, '00000000000000000013', `${suffix}-old`, '2026-07-09').lastInsertRowid);
  const insertProduct = db.prepare(
    `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_quantity, current_quantity,
      short_name, short_name_status, reference_unit_cost_myr, source_type, active)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'completed', ?, 'import', 1)`,
  );
  const a1 = Number(insertProduct.run(orderA, docId, 1, 'E2E 原始商品甲', 20, 20, 'E2E短名甲', 1.72).lastInsertRowid);
  insertProduct.run(orderA, docId, 2, 'E2E 原始商品乙', 5, 5, 'E2E短名乙', 2.5);
  insertProduct.run(orderB, docId, 1, 'E2E 原始商品丙', 7, 7, 'E2E短名丙', 3.25);
  insertProduct.run(orderB, docId, 2, 'E2E 原始商品丁', 9, 9, 'E2E短名丁', 4.5);
  insertProduct.run(oldOrder, docId, 1, '不应显示旧订单商品', 9, 9, '旧短名', 9.9);
  db.prepare(
    `INSERT INTO product_source_logistics
       (product_id, source_document_id, order_id, product_sequence, logistics_section_index, waybill_raw, waybill_normalized, logistics_number_raw, logistics_number_normalized)
     VALUES (?, ?, ?, 1, 1, 'E2E-TRACK-A', 'E2ETRACKA', 'E2E-TRACK-B', 'E2ETRACKB')`,
  ).run(a1, docId, orderA);
  db.prepare(`INSERT INTO order_identifiers (order_id, type, original_value, normalized_value) VALUES (?, 'tracking_no', 'ORDER-A-TRACK', 'ORDERATRACK'), (?, 'tracking_no', '000123', '000123')`).run(orderA, orderB);
  const before = {
    orders: hashRows(db, 'SELECT * FROM orders ORDER BY id'),
    products: hashRows(db, 'SELECT * FROM products ORDER BY id'),
    receiving: hashRows(db, 'SELECT * FROM receiving_records ORDER BY id'),
    exportRuns: hashRows(db, 'SELECT * FROM export_runs ORDER BY id'),
    exportItems: hashRows(db, 'SELECT * FROM export_items ORDER BY id'),
  };
  db.close();
  return { orderA, orderB, oldOrder, before };
}

test('exports only selected orders as product Excel without changing PDF export state', async ({ page }) => {
  test.setTimeout(120_000);
  const fixture = seedOrderProductExcelFixture();
  const requests: Array<{ method: string; path: string }> = [];
  const consoleErrors: string[] = [];
  page.on('request', (request) => requests.push({ method: request.method(), path: new URL(request.url()).pathname }));
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto('/export');
  await expect(page.getByTestId('export-mode-pdf')).toBeVisible();
  await page.getByTestId('export-mode-product-excel').click();
  await expect(page).toHaveURL(/mode=product-excel/);
  await expect(page.getByText('请选择下单日期以查看订单')).toBeVisible();
  await expect(page.getByTestId('product-excel-order-table')).toHaveCount(0);
  expect(requests.filter((request) => request.path === '/api/export/order-products/orders')).toHaveLength(0);

  const date = page.getByTestId('product-excel-order-date');
  await date.fill('2026-07-10');
  await page.getByTestId('product-excel-query').click();
  await expect(page).toHaveURL(/orderDate=2026-07-10/);
  await expect(page.getByTestId(`product-excel-order-${fixture.orderA}`)).toBeVisible();
  await expect(page.getByTestId(`product-excel-order-${fixture.orderB}`)).toBeVisible();
  await expect(page.getByRole('columnheader', { name: '下单日期／时间' })).toBeVisible();
  await expect(page.getByTestId(`product-excel-order-time-${fixture.orderB}`)).toHaveText('08:15:00');
  await expect(page.getByTestId(`product-excel-order-time-${fixture.orderA}`)).toHaveText('时间缺失');
  const displayedOrderRows = page.locator('tbody tr[data-testid^="product-excel-order-"]');
  await expect(displayedOrderRows.nth(0)).toContainText('00000000000000000012');
  await expect(displayedOrderRows.nth(1)).toContainText('00000000000000000011');
  await expect(page.getByTestId(`product-excel-order-${fixture.oldOrder}`)).toHaveCount(0);
  await expect(page.getByTestId(`product-excel-order-${fixture.orderA}`).locator('input[type="checkbox"]')).toBeVisible();

  await page.getByTestId(`product-excel-order-${fixture.orderA}`).locator('input[type="checkbox"]').check();
  await expect(page.getByTestId('product-excel-bulk-action-bar')).toContainText('已选择 1 个订单');
  await page.getByRole('button', { name: '取消选择' }).click();
  await expect(page.getByTestId('product-excel-bulk-action-bar')).toHaveCount(0);
  const visibleOrderCount = await page.locator('tbody tr[data-testid^="product-excel-order-"]').count();
  await page.getByTestId('product-excel-select-visible').check();
  await expect(page.getByTestId('product-excel-bulk-action-bar')).toContainText(`已选择 ${visibleOrderCount} 个订单`);

  await date.fill('2026-07-09');
  await expect(page.getByTestId('product-excel-bulk-action-bar')).toHaveCount(0);
  await date.fill('2026-07-10');
  await page.getByTestId('product-excel-query').click();
  await page.getByTestId(`product-excel-order-${fixture.orderA}`).locator('input[type="checkbox"]').check();
  await expect(page.getByTestId('product-excel-bulk-action-bar')).toContainText('已选择 1 个订单');
  await page.reload();
  await expect(page).toHaveURL(/mode=product-excel/);
  await expect(page).toHaveURL(/orderDate=2026-07-10/);
  await expect(page.getByTestId(`product-excel-order-${fixture.orderA}`)).toBeVisible();
  await expect(page.getByTestId('product-excel-bulk-action-bar')).toHaveCount(0);

  await page.getByTestId(`product-excel-order-${fixture.orderA}`).locator('input[type="checkbox"]').check();
  await page.getByTestId(`product-excel-order-${fixture.orderB}`).locator('input[type="checkbox"]').check();
  const downloadPromise = page.waitForEvent('download');
  await page.getByTestId('product-excel-download').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.xlsx$/);
  const path = await download.path();
  expect(path).not.toBeNull();
  const workbook = XLSX.readFile(path!);
  expect(workbook.SheetNames).toEqual(['产品资料']);
  expect(XLSX.utils.sheet_to_json(workbook.Sheets['产品资料'], { header: 1, raw: true, defval: '' })).toEqual([
    ['下单日期', '订单单号', '包裹 Tracking', '直播短名', '数量', '本钱/件（RM）', '卖价/件（RM）'],
    ['2026-07-10', '00000000000000000012', '000123', 'E2E短名丙', 7, 3.25, ''],
    ['', '', '', 'E2E短名丁', 9, 4.5, ''],
    ['', '00000000000000000011', 'E2E-TRACK-A', 'E2E短名甲', 20, 1.72, ''],
    ['', '', 'E2E-TRACK-B', 'E2E短名乙', 5, 2.5, ''],
    ['', '', 'ORDER-A-TRACK', '', '', '', ''],
  ]);
  const excelJsWorkbook = new ExcelJS.Workbook();
  await (excelJsWorkbook.xlsx.load as (input: unknown) => Promise<unknown>)(fs.readFileSync(path!));
  const excelJsSheet = excelJsWorkbook.getWorksheet('产品资料')!;
  expect(excelJsSheet.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
  expect(excelJsSheet.autoFilter).toBeUndefined();
  expect(excelJsSheet.model.merges).toEqual([]);
  for (let row = 2; row <= 6; row += 1) {
    expect(excelJsSheet.getRow(row).height).toBe(24);
    expect(excelJsSheet.getRow(row).hidden).toBe(false);
    expect(excelJsSheet.getRow(row).outlineLevel).toBe(0);
    for (let column = 1; column <= 7; column += 1) {
      const border = excelJsSheet.getCell(row, column).border;
      expect(border.top).toMatchObject({ style: 'thin' });
      expect(border.left).toMatchObject({ style: 'thin' });
      expect(border.right).toMatchObject({ style: 'thin' });
      expect(border.bottom).toMatchObject({ style: row === 3 || row === 6 ? 'medium' : 'thin' });
    }
  }
  expect(excelJsSheet.getCell('C2').alignment).toMatchObject({ vertical: 'middle', horizontal: 'left' });
  expect(excelJsSheet.getCell('C2').alignment.wrapText).not.toBe(true);
  expect(excelJsSheet.getCell('D2').alignment).toMatchObject({ vertical: 'middle', horizontal: 'left' });
  expect(excelJsSheet.getCell('D2').alignment.wrapText).not.toBe(true);
  await expect(page.getByTestId('product-excel-bulk-action-bar')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('columnheader', { name: '下单日期／时间' })).toBeVisible();
  await expect(page.getByRole('table').filter({ hasText: '00000000000000000012' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.getByTestId('export-mode-pdf').click();
  await expect(page.getByTestId('export-shipment-select')).toBeVisible();
  expect(requests.some((request) => request.path === '/api/export/run')).toBe(false);
  expect(requests.filter((request) => ['POST', 'PATCH', 'DELETE'].includes(request.method) && request.path !== '/api/export/order-products/excel')).toHaveLength(0);
  expect(consoleErrors).toEqual([]);

  const db = new Database(process.env.TEST_DB_PATH!, { readonly: true });
  const after = {
    orders: hashRows(db, 'SELECT * FROM orders ORDER BY id'),
    products: hashRows(db, 'SELECT * FROM products ORDER BY id'),
    receiving: hashRows(db, 'SELECT * FROM receiving_records ORDER BY id'),
    exportRuns: hashRows(db, 'SELECT * FROM export_runs ORDER BY id'),
    exportItems: hashRows(db, 'SELECT * FROM export_items ORDER BY id'),
  };
  db.close();
  expect(after).toEqual(fixture.before);
});
