import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import * as XLSX from 'xlsx';
import { expect, test } from '@playwright/test';

const TEST_IMAGE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL1lAAAAABJRU5ErkJggg==',
  'base64',
);

type SeedProduct = {
  code: string;
  shortName: string;
  qty: number;
  cost: number;
  selling: number | null;
};

function seedShipment(products: SeedProduct[], shipmentNo = 'SP-E2E-SHIP') {
  const db = new Database(process.env.TEST_DB_PATH!);
  db.pragma('foreign_keys = ON');
  const documentId = Number(
    db
      .prepare(
        `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status)
         VALUES (?, 'files/pdfs/sp-e2e.pdf', ?, 'success')`,
      )
      .run(`sp-e2e-${Date.now()}.pdf`, `sp-e2e-${Date.now()}`).lastInsertRowid,
  );
  const orderId = Number(
    db
      .prepare(
        `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
         VALUES (?, ?, ?, 20, 1.6)`,
      )
      .run(documentId, `SP-E2E-${Date.now()}`, `SP-E2E-${Date.now()}`).lastInsertRowid,
  );
  const shipmentId = Number(
    db
      .prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES (?, '卖价 E2E')`)
      .run(shipmentNo).lastInsertRowid,
  );
  const imageDir = path.join(path.dirname(process.env.TEST_DB_PATH!), 'files', 'images');
  fs.mkdirSync(imageDir, { recursive: true });

  const seeded = products.map((p, index) => {
    const productId = Number(
      db
        .prepare(
          `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_quantity,
            current_quantity, original_unit_price_rmb, original_line_total_rmb, short_name, short_name_status,
            reference_unit_cost_myr, selling_price_myr, source_type, active)
           VALUES (?, ?, ?, ?, ?, ?, 2, 10, ?, 'completed', ?, ?, 'import', 1)`,
        )
        .run(orderId, documentId, index + 1, p.shortName, p.qty, p.qty, p.shortName, p.cost, p.selling)
        .lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO shipment_product_links (shipment_id, product_id, matched_order_id, restock_status)
       VALUES (?, ?, ?, 'none')`,
    ).run(shipmentId, productId, orderId);
    const receivingId = Number(
      db
        .prepare(
          `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity,
            product_code, status, reference_unit_cost_myr)
           VALUES (?, ?, ?, ?, ?, 'confirmed', ?)`,
        )
        .run(shipmentId, productId, p.qty, p.qty, p.code, p.cost).lastInsertRowid,
    );
    const imageName = `sp-e2e-${productId}.png`;
    fs.writeFileSync(path.join(imageDir, imageName), TEST_IMAGE);
    db.prepare(
      `INSERT INTO product_images (product_id, stored_path, original_filename, sha256, status, active)
       VALUES (?, ?, ?, ?, 'active', 1)`,
    ).run(productId, `files/images/${imageName}`, imageName, `sp-e2e-img-${productId}`);
    return { productId, receivingId, ...p };
  });

  db.close();
  return { shipmentId, shipmentNo, products: seeded };
}

async function selectShipment(page: import('@playwright/test').Page, shipmentNo: string) {
  await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });
  const shipmentTrigger = page.getByRole('combobox', { name: '海运批次' });
  await expect(shipmentTrigger).toBeVisible({ timeout: 15000 });
  await shipmentTrigger.click({ force: true });
  const listbox = page.getByTestId('jc-select-listbox');
  await expect(listbox).toBeVisible({ timeout: 10000 });
  const option = listbox.getByRole('option', { name: new RegExp(shipmentNo) });
  await expect(option).toBeVisible();
  await option.click();
  await expect(listbox).toHaveCount(0);
  await expect(shipmentTrigger).toContainText(shipmentNo);
  await expect(page.getByText('加载中...')).toHaveCount(0, { timeout: 30000 });
}

async function downloadExcel(page: import('@playwright/test').Page, fileName: string) {
  await page.getByRole('button', { name: '执行导出' }).click();
  await expect(page.getByText(/导出成功/)).toBeVisible({ timeout: 30_000 });
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('link', { name: '下载 Excel' }).click();
  const download = await downloadPromise;
  const downloadPath = path.join(path.dirname(process.env.TEST_DB_PATH!), fileName);
  await download.saveAs(downloadPath);
  return downloadPath;
}

test('partial selling prices: non-blocking warning and blank Live_Import cells', async ({ page }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });

  const fixture = seedShipment(
    [
      { code: 'A5914', shortName: '米菲兔袖珍本-随机', qty: 48, cost: 1.42, selling: null },
      { code: 'A5915', shortName: '木铅笔-黄色-3支装', qty: 30, cost: 1.63, selling: null },
      { code: 'A5916', shortName: '贴纸包', qty: 12, cost: 2.1, selling: null },
    ],
    'SP-E2E-PARTIAL',
  );

  // Fill only one product selling price (screenshot-like: 1 filled, rest missing).
  await page.goto(`/receiving?shipmentId=${fixture.shipmentId}&status=confirmed`);
  await expect(page.getByTestId(`receiving-row-${fixture.products[0].receivingId}`)).toBeVisible();
  await page.getByTestId(`selling-price-edit-${fixture.products[0].productId}`).click();
  await page.getByTestId(`selling-price-input-${fixture.products[0].productId}`).fill('3.90');
  await page.getByTestId(`selling-price-save-${fixture.products[0].productId}`).click();
  await expect(page.getByTestId(`selling-price-value-${fixture.products[0].productId}`)).toHaveText(
    'RM3.90',
  );

  await page.goto('/export');
  await selectShipment(page, fixture.shipmentNo);
  await expect(page.getByTestId('export-missing-selling-price')).toBeVisible();
  await expect(page.getByTestId('export-missing-selling-price')).toContainText(
    '还有2件商品未填写卖价，导出的卖价栏将留空。',
  );
  await expect(page.getByText('禁止正式导出')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '执行导出' })).toBeVisible();

  const downloadPath = await downloadExcel(page, 'tmp-optional-selling-partial.xlsx');
  const wb = XLSX.read(fs.readFileSync(downloadPath), { type: 'buffer' });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: null, raw: true });
  expect(rows).toHaveLength(3);
  const byCode = Object.fromEntries(rows.map((r) => [String(r['产品名字']).split(' ')[0], r]));
  expect(byCode.A5914['卖价']).toBe(3.9);
  expect(byCode.A5915['卖价']).toBeNull();
  expect(byCode.A5916['卖价']).toBeNull();
  expect(byCode.A5915['本钱价']).toBe(1.63);
  expect(sheet.D3 == null || sheet.D3.v == null || sheet.D3.v === '').toBeTruthy();
  expect(errors).toEqual([]);
});

test('all selling prices NULL still allows Formal Export with blank D cells', async ({ page }) => {
  test.setTimeout(120_000);
  const fixture = seedShipment(
    [
      { code: 'B1001', shortName: '全空一', qty: 1, cost: 1.1, selling: null },
      { code: 'B1002', shortName: '全空二', qty: 2, cost: 2.2, selling: null },
    ],
    'SP-E2E-ALL-NULL',
  );

  await page.goto('/export');
  await selectShipment(page, fixture.shipmentNo);
  await expect(page.getByTestId('export-missing-selling-price')).toContainText(
    '还有2件商品未填写卖价，导出的卖价栏将留空。',
  );
  await expect(page.getByRole('button', { name: '执行导出' })).toBeVisible();

  const downloadPath = await downloadExcel(page, 'tmp-optional-selling-all-null.xlsx');
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
    XLSX.read(fs.readFileSync(downloadPath), { type: 'buffer' }).Sheets.Live_Import,
    { defval: null, raw: true },
  );
  expect(rows).toHaveLength(2);
  expect(rows.every((r) => r['卖价'] == null)).toBe(true);
  expect(rows.every((r) => typeof r['本钱价'] === 'number')).toBe(true);
});

test('all selling prices filled shows complete state and exports numbers', async ({ page }) => {
  test.setTimeout(120_000);
  const fixture = seedShipment(
    [
      { code: 'C1001', shortName: '已填一', qty: 5, cost: 1.0, selling: 3.0 },
      { code: 'C1002', shortName: '已填二', qty: 6, cost: 1.5, selling: 0 },
    ],
    'SP-E2E-ALL-FILLED',
  );

  await page.goto('/export');
  await selectShipment(page, fixture.shipmentNo);
  await expect(page.getByTestId('export-missing-selling-price')).toHaveCount(0);
  await expect(page.getByTestId('export-selling-price-complete')).toContainText('卖价已填写完整');
  await expect(page.getByRole('button', { name: '执行导出' })).toBeVisible();

  const downloadPath = await downloadExcel(page, 'tmp-optional-selling-all-filled.xlsx');
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(
    XLSX.read(fs.readFileSync(downloadPath), { type: 'buffer' }).Sheets.Live_Import,
    { defval: null, raw: true },
  );
  expect(rows.map((r) => r['卖价'])).toEqual([3, 0]);
});

test('empty shipment still has no Formal Export button (pre-existing gate)', async ({ page }) => {
  test.setTimeout(120_000);
  const db = new Database(process.env.TEST_DB_PATH!);
  db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('SP-E2E-EMPTY', '空批次')`).run();
  db.close();

  await page.goto('/export');
  await selectShipment(page, 'SP-E2E-EMPTY');
  await expect(page.getByText('没有可导出的已确认商品')).toBeVisible();
  await expect(page.getByRole('button', { name: '执行导出' })).toHaveCount(0);
});
