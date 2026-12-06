import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { expect, test } from '@playwright/test';
import { writeTokens } from '@/lib/google-sheets/token-store';
import { writeLocalSettings } from '@/lib/google-sheets/config';
import { buildMalaysiaRecentSevenDayRange } from '@/lib/order-chronology';

const SPREADSHEET_ID = '1FakeSpreadsheetIdForJcLocalSystemE2E0001';
let dateGroupFixtureDocumentId: number | null = null;

test.afterEach(() => {
  if (dateGroupFixtureDocumentId === null) return;
  const db = new Database(process.env.TEST_DB_PATH!);
  try {
    db.pragma('foreign_keys = ON');
    // Original purchase rows remain export-eligible even when inactive.
    // Remove only this test's own document and its cascading fixture rows.
    db.prepare('DELETE FROM source_documents WHERE id=?').run(dateGroupFixtureDocumentId);
  } finally {
    db.close();
    dateGroupFixtureDocumentId = null;
  }
});

function seedOrders() {
  const db = new Database(process.env.TEST_DB_PATH!);
  const suffix = `gs-${Date.now()}`;
  const docId = Number(db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, imported_at, parse_status)
     VALUES (?, 'files/pdfs/gs.pdf', ?, '2026-07-10 12:00:00', 'success')`,
  ).run(`${suffix}.pdf`, suffix).lastInsertRowid);
  const insertOrder = db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, ordered_at, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, ?, ?, ?, 20, 1.6)`,
  );
  const orderA = Number(insertOrder.run(docId, '90000000000000000001', `${suffix}-a`, '2026-08-15 15:30:10').lastInsertRowid);
  const orderB = Number(insertOrder.run(docId, '90000000000000000002', `${suffix}-b`, '2026-08-15 08:15:00').lastInsertRowid);
  const orderC = Number(insertOrder.run(docId, '90000000000000000003', `${suffix}-c`, '2026-08-15').lastInsertRowid);
  const insertProduct = db.prepare(
    `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_quantity, current_quantity,
      short_name, short_name_status, reference_unit_cost_myr, selling_price_myr, source_type, active)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, 'import', 1)`,
  );
  insertProduct.run(orderA, docId, 1, 'GS商品甲', 2, 2, 'GS短名甲', 1.5, null);
  insertProduct.run(orderB, docId, 1, 'GS商品乙', 3, 3, 'GS短名乙', 2.5, 0);
  insertProduct.run(orderC, docId, 1, 'GS商品丙', 1, 1, 'GS短名丙', 3.5, null);
  const productARow = db.prepare('SELECT id FROM products WHERE order_id = ?').get(orderA) as { id: number };
  db.prepare(
    `INSERT INTO product_source_logistics
       (product_id, source_document_id, order_id, product_sequence, logistics_section_index,
        waybill_raw, waybill_normalized, logistics_number_raw, logistics_number_normalized)
     VALUES (?, ?, ?, 1, 1, '79019099653741', '79019099653741', 'LP00828821117808', 'LP00828821117808')`,
  ).run(productARow.id, docId, orderA);
  db.prepare(
    `INSERT INTO order_identifiers (order_id, type, original_value, normalized_value)
     VALUES (?, 'tracking_no', '000999', '000999'), (?, 'tracking_no', 'GS-TRACK-C', 'GSTRACKC'),
            (?, 'logistics_order_no', 'LP00828857158216', 'LP00828857158216')`,
  ).run(orderB, orderC, orderB);
  db.close();
  return {
    orderA,
    orderB,
    orderC,
    orderNoA: '90000000000000000001',
    orderNoB: '90000000000000000002',
    orderNoC: '90000000000000000003',
    waybillA: '79019099653741',
    logisticsA: 'LP00828821117808',
  };
}

function connectSheets() {
  fs.mkdirSync(process.env.GOOGLE_SHEETS_APP_DATA_DIR!, { recursive: true });
  writeTokens({
    accessToken: 'e2e-access',
    refreshToken: 'e2e-refresh',
    expiryDate: Date.now() + 3600_000,
    scope: 'sheets',
    tokenType: 'Bearer',
    email: 'e2e@example.com',
  });
  writeLocalSettings({
    spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/edit`,
    spreadsheetId: SPREADSHEET_ID,
    spreadsheetTitle: 'E2E Sheet',
    connectedEmail: 'e2e@example.com',
    updatedAt: new Date().toISOString(),
  });
}

test('google sheets product data UI: settings, preview, loading guard, excel still available', async ({ page }) => {
  test.setTimeout(120_000);
  const fixture = seedOrders();
  fs.mkdirSync(process.env.GOOGLE_SHEETS_APP_DATA_DIR!, { recursive: true });

  await page.goto('/export?mode=product-excel');
  await expect(page.getByTestId('google-sheets-settings')).toBeVisible();
  await expect(page.getByTestId('google-sheets-connection-state')).toContainText('未连接');

  await page.getByTestId('product-excel-order-date').fill('2026-08-15');
  await page.getByTestId('product-excel-query').click();
  await expect(page.getByTestId(`product-excel-order-${fixture.orderA}`)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId(`product-excel-order-${fixture.orderB}`)).toBeVisible({ timeout: 15_000 });
  await page.getByTestId(`product-excel-order-${fixture.orderA}`).locator('input[type="checkbox"]').check();
  await expect(page.getByTestId('product-excel-download')).toBeVisible();
  await expect(page.getByTestId('google-sheets-upload')).toBeDisabled();

  connectSheets();
  await page.request.post('/api/google-sheets/fake-test', { data: { action: 'resetAdapter' } });

  await page.reload();
  await expect(page.getByTestId('google-sheets-connection-state')).toContainText('已连接');
  await expect(page.getByTestId('google-sheets-title')).toContainText('E2E Sheet');

  await page.getByTestId('product-excel-order-date').fill('2026-08-15');
  await page.getByTestId('product-excel-query').click();
  await expect(page.getByTestId(`product-excel-order-${fixture.orderA}`)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId(`product-excel-order-${fixture.orderB}`)).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('product-excel-select-visible').check();
  await expect(page.getByTestId('product-excel-bulk-action-bar')).toContainText('已选择 3 个订单');
  await expect(page.getByTestId('product-excel-download')).toBeVisible();
  await expect(page.getByTestId('google-sheets-upload')).toBeEnabled();

  // Test-only setup creates managed tabs; the real connection test must never create or reorder them.
  await page.request.post('/api/google-sheets/fake-test', {
    data: { action: 'initializeManagedTabs' },
  });
  const testConn = await page.request.post('/api/google-sheets/test-connection');
  expect(testConn.ok()).toBeTruthy();

  const beforePreview = await page.request.get('/api/google-sheets/fake-test');
  const beforePreviewJson = await beforePreview.json() as { writeCount: number };
  const writesBeforePreview = beforePreviewJson.writeCount ?? 0;

  await page.getByTestId('google-sheets-upload').click();
  await expect(page.getByTestId('google-sheets-preview-modal')).toBeVisible();
  await expect(page.getByTestId('google-sheets-preview-summary')).toContainText('选中订单：3');
  await expect(page.getByTestId('google-sheets-preview-summary')).toContainText('新订单：3');
  await expect(page.getByTestId('google-sheets-preview-summary')).toContainText('已存在跳过：0');
  await expect(page.getByTestId('google-sheets-preview-summary')).toContainText('目标表缺失，准备补回：0');
  await expect(page.getByTestId('google-sheets-preview-summary')).toContainText('资料改变：0');
  await expect(page.getByTestId('google-sheets-preview-summary')).toContainText('目标分页：JC产品资料');
  await expect(page.getByTestId('google-sheets-changed-list')).toHaveCount(0);
  const previewOrder = page.getByTestId('google-sheets-preview-order');
  await expect(previewOrder).toContainText('08:15:00');
  await expect(previewOrder).toContainText('15:30:10');
  await expect(previewOrder).toContainText('时间缺失');
  const previewOrderItems = previewOrder.locator('li');
  await expect(previewOrderItems.nth(0)).toContainText(fixture.orderNoB);
  await expect(previewOrderItems.nth(1)).toContainText(fixture.orderNoA);
  await expect(previewOrderItems.nth(2)).toContainText(fixture.orderNoC);

  const afterPreview = await page.request.get('/api/google-sheets/fake-test');
  const afterPreviewJson = await afterPreview.json() as { writeCount: number };
  expect(afterPreviewJson.writeCount).toBe(writesBeforePreview);

  const confirm = page.getByTestId('google-sheets-confirm-sync');
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(page.getByTestId('google-sheets-sync-result')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('google-sheets-sync-result')).toContainText('新增成功：3 个订单');
  await expect(confirm).toHaveCount(0);
  await expect(page.getByTestId('google-sheets-sync-result')).not.toContainText('已恢复相同请求');

  const afterFirstSync = await (await page.request.get('/api/google-sheets/fake-test')).json() as {
    orderNos: string[];
  };
  // Extend fake-test to return tracking cells if needed — use orderNos for presence; LP check via dedicated action.
  const sheetProbe = await page.request.post('/api/google-sheets/fake-test', {
    data: { action: 'listTrackingCells' },
  });
  const sheetProbeJson = await sheetProbe.json() as { trackings?: string[]; error?: string };
  expect(sheetProbeJson.error).toBeFalsy();
  expect(sheetProbeJson.trackings).toContain(fixture.waybillA);
  expect(sheetProbeJson.trackings?.some((value) => value.toUpperCase().startsWith('LP'))).toBe(false);
  expect(afterFirstSync.orderNos).toContain(fixture.orderNoA);

  // Close and re-preview after deleting all visible rows — must not reuse first-round result.
  await page.getByTestId('google-sheets-preview-modal').getByRole('button', { name: '关闭' }).click();
  for (const orderNo of [fixture.orderNoA, fixture.orderNoB, fixture.orderNoC]) {
    await page.request.post('/api/google-sheets/fake-test', {
      data: { action: 'deleteVisibleOrder', orderNo },
    });
  }
  await page.getByTestId('product-excel-select-visible').check();
  await page.getByTestId('google-sheets-upload').click();
  await expect(page.getByTestId('google-sheets-preview-summary')).toContainText('目标表缺失，准备补回：3');
  await expect(page.getByTestId('google-sheets-preview-summary')).toContainText('已存在跳过：0');
  await page.getByTestId('google-sheets-confirm-sync').click();
  await expect(page.getByTestId('google-sheets-sync-result')).toContainText('缺失资料补回成功：3');
  await expect(page.getByTestId('google-sheets-sync-result')).not.toContainText('已恢复相同请求');
  await expect(page.getByTestId('google-sheets-sync-result')).not.toContainText('新增成功：3 个订单');

  // Refresh must not auto-upload.
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/api/google-sheets/sync')) {
      requests.push(request.url());
    }
  });
  await page.reload();
  await expect(page.getByTestId('google-sheets-settings')).toBeVisible();
  expect(requests).toHaveLength(0);
  await expect(page.getByTestId('product-excel-download')).toHaveCount(0);

  // Reopen page / query date: still no sync write.
  const writesAfterReload = (await (await page.request.get('/api/google-sheets/fake-test')).json() as { writeCount: number }).writeCount;
  await page.getByTestId('product-excel-order-date').fill('2026-08-15');
  await page.getByTestId('product-excel-query').click();
  await expect(page.getByTestId(`product-excel-order-${fixture.orderB}`)).toBeVisible({ timeout: 15_000 });
  const writesAfterQuery = (await (await page.request.get('/api/google-sheets/fake-test')).json() as { writeCount: number }).writeCount;
  expect(writesAfterQuery).toBe(writesAfterReload);

  // Delete B from visible sheet (fake), keep log — preview must show 目标表缺失.
  await page.request.post('/api/google-sheets/fake-test', {
    data: { action: 'deleteVisibleOrder', orderNo: fixture.orderNoB },
  });
  await page.getByTestId(`product-excel-order-${fixture.orderB}`).locator('input[type="checkbox"]').check();
  await page.getByTestId('google-sheets-upload').click();
  await expect(page.getByTestId('google-sheets-preview-summary')).toContainText('目标表缺失，准备补回：1');
  await expect(page.getByTestId('google-sheets-preview-summary')).toContainText('已存在跳过：0');
  await page.getByTestId('google-sheets-confirm-sync').click();
  await expect(page.getByTestId('google-sheets-sync-result')).toContainText('缺失资料补回成功：1');

  const afterRestore = await (await page.request.get('/api/google-sheets/fake-test')).json() as {
    orderNos: string[]; clearRanges: string[];
  };
  expect(afterRestore.orderNos).toContain(fixture.orderNoB);
  expect(afterRestore.clearRanges.some((range) => range.includes('JC产品资料') && /A:G$/.test(range))).toBe(false);

  // Delete B again; sync only C — B must stay deleted.
  await page.request.post('/api/google-sheets/fake-test', {
    data: { action: 'deleteVisibleOrder', orderNo: fixture.orderNoB },
  });
  await page.getByTestId('google-sheets-preview-modal').getByRole('button', { name: '关闭' }).click();
  await page.getByTestId(`product-excel-order-${fixture.orderB}`).locator('input[type="checkbox"]').uncheck();
  await page.getByTestId(`product-excel-order-${fixture.orderC}`).locator('input[type="checkbox"]').check();
  await page.getByTestId('google-sheets-upload').click();
  await expect(page.getByTestId('google-sheets-preview-summary')).toContainText('已存在跳过：1');
  await page.getByTestId('google-sheets-confirm-sync').click();
  await expect(page.getByTestId('google-sheets-sync-result')).toContainText('已存在跳过：1');
  const afterSkip = await (await page.request.get('/api/google-sheets/fake-test')).json() as {
    orderNos: string[];
  };
  expect(afterSkip.orderNos).not.toContain(fixture.orderNoB);
  expect(afterSkip.orderNos).toContain(fixture.orderNoC);

  // Visible present, log cleared → log repair only.
  await page.request.post('/api/google-sheets/fake-test', { data: { action: 'clearSyncLog' } });
  await page.getByTestId('google-sheets-preview-modal').getByRole('button', { name: '关闭' }).click();
  await page.getByTestId(`product-excel-order-${fixture.orderC}`).locator('input[type="checkbox"]').uncheck();
  await page.getByTestId(`product-excel-order-${fixture.orderA}`).locator('input[type="checkbox"]').check();
  await page.getByTestId('google-sheets-upload').click();
  await expect(page.getByTestId('google-sheets-preview-summary')).toContainText('同步记录待修复：1');
  await page.getByTestId('google-sheets-confirm-sync').click();
  await expect(page.getByTestId('google-sheets-sync-result')).toContainText('同步记录已修复：1');
});

test('google sheets date groups preserved across LP updates on different dates', async ({ page }) => {
  test.setTimeout(120_000);
  const db = new Database(process.env.TEST_DB_PATH!);
  const suffix = `gs-date-${Date.now()}`;
  const docId = Number(db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, imported_at, parse_status)
     VALUES (?, 'files/pdfs/gs-date.pdf', ?, '2026-07-10 12:00:00', 'success')`,
  ).run(`${suffix}.pdf`, suffix).lastInsertRowid);
  dateGroupFixtureDocumentId = docId;
  const insertOrder = db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, ordered_at, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, ?, ?, ?, 20, 1.6)`,
  );
  const order16 = Number(insertOrder.run(docId, '91000000000000000016', `${suffix}-16`, '2026-09-16').lastInsertRowid);
  const order17 = Number(insertOrder.run(docId, '91000000000000000017', `${suffix}-17`, '2026-09-17').lastInsertRowid);
  const order18 = Number(insertOrder.run(docId, '91000000000000000018', `${suffix}-18`, '2026-09-18').lastInsertRowid);
  const insertProduct = db.prepare(
    `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_quantity, current_quantity,
      short_name, short_name_status, reference_unit_cost_myr, selling_price_myr, source_type, active)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, 'import', 1)`,
  );
  insertProduct.run(order16, docId, 1, '日期组16', 1, 1, '短名16', 1.5, null);
  insertProduct.run(order17, docId, 1, '日期组17', 1, 1, '短名17', 2.5, null);
  insertProduct.run(order18, docId, 1, '日期组18', 1, 1, '短名18', 3.5, null);
  const p16 = (db.prepare('SELECT id FROM products WHERE order_id = ?').get(order16) as { id: number }).id;
  const p17 = (db.prepare('SELECT id FROM products WHERE order_id = ?').get(order17) as { id: number }).id;
  db.prepare(
    `INSERT INTO product_source_logistics
       (product_id, source_document_id, order_id, product_sequence, logistics_section_index,
        waybill_raw, waybill_normalized, logistics_number_raw, logistics_number_normalized)
     VALUES (?, ?, ?, 1, 1, '79019099653741', '79019099653741', 'LP00828821117808', 'LP00828821117808')`,
  ).run(p16, docId, order16);
  db.prepare(
    `INSERT INTO product_source_logistics
       (product_id, source_document_id, order_id, product_sequence, logistics_section_index,
        waybill_raw, waybill_normalized, logistics_number_raw, logistics_number_normalized)
     VALUES (?, ?, ?, 1, 1, '435272080276621', '435272080276621', 'LP00828857158216', 'LP00828857158216')`,
  ).run(p17, docId, order17);
  db.close();

  fs.mkdirSync(process.env.GOOGLE_SHEETS_APP_DATA_DIR!, { recursive: true });
  connectSheets();
  await page.request.post('/api/google-sheets/fake-test', { data: { action: 'resetAdapter' } });
  await page.goto('/export?mode=product-excel');
  await expect(page.getByTestId('google-sheets-connection-state')).toContainText('已连接');
  await page.request.post('/api/google-sheets/fake-test', {
    data: { action: 'initializeManagedTabs' },
  });
  await page.request.post('/api/google-sheets/test-connection');

  async function uploadDate(orderDate: string, orderId: number) {
    await page.getByTestId('product-excel-order-date').fill(orderDate);
    await page.getByTestId('product-excel-query').click();
    await expect(page.getByTestId(`product-excel-order-${orderId}`)).toBeVisible({ timeout: 15_000 });
    await page.getByTestId(`product-excel-order-${orderId}`).locator('input[type="checkbox"]').check();
    await page.getByTestId('google-sheets-upload').click();
    await expect(page.getByTestId('google-sheets-preview-modal')).toBeVisible();
    await page.getByTestId('google-sheets-confirm-sync').click();
    await expect(page.getByTestId('google-sheets-sync-result')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('google-sheets-preview-modal').getByRole('button', { name: '关闭' }).click();
  }

  await uploadDate('2026-09-16', order16);
  await uploadDate('2026-09-17', order17);
  await uploadDate('2026-09-18', order18);

  await page.request.post('/api/google-sheets/fake-test', {
    data: { action: 'injectLogisticsTracking', orderNo: '91000000000000000016', logisticsNumber: 'LP00828821117808' },
  });
  await page.request.post('/api/google-sheets/fake-test', {
    data: { action: 'injectLogisticsTracking', orderNo: '91000000000000000017', logisticsNumber: 'LP00828857158216' },
  });

  await page.getByTestId('product-excel-order-date').fill('2026-09-16');
  await page.getByTestId('product-excel-query').click();
  await expect(page.getByTestId(`product-excel-order-${order16}`)).toBeVisible({ timeout: 15_000 });
  await page.getByTestId(`product-excel-order-${order16}`).locator('input[type="checkbox"]').check();
  await page.getByTestId('google-sheets-upload').click();
  await expect(page.getByTestId('google-sheets-preview-summary')).toContainText('资料改变');
  await page.getByTestId('google-sheets-changed-list').locator('input[type="checkbox"]').check();
  await page.getByTestId('google-sheets-confirm-sync').click();
  await expect(page.getByTestId('google-sheets-sync-result')).toContainText('更新成功');
  await page.getByTestId('google-sheets-preview-modal').getByRole('button', { name: '关闭' }).click();

  await page.getByTestId('product-excel-order-date').fill('2026-09-17');
  await page.getByTestId('product-excel-query').click();
  await expect(page.getByTestId(`product-excel-order-${order17}`)).toBeVisible({ timeout: 15_000 });
  await page.getByTestId(`product-excel-order-${order17}`).locator('input[type="checkbox"]').check();
  await page.getByTestId('google-sheets-upload').click();
  await expect(page.getByTestId('google-sheets-preview-summary')).toContainText('资料改变');
  await page.getByTestId('google-sheets-changed-list').locator('input[type="checkbox"]').check();
  await page.getByTestId('google-sheets-confirm-sync').click();
  await expect(page.getByTestId('google-sheets-sync-result')).toContainText('更新成功');

  const blocksResp = await page.request.post('/api/google-sheets/fake-test', { data: { action: 'listOrderBlocks' } });
  const blocksJson = await blocksResp.json() as {
    blocks?: Array<{ orderNo: string; orderDate: string }>;
  };
  const byNo = new Map((blocksJson.blocks ?? []).map((block) => [block.orderNo, block.orderDate]));
  expect(byNo.get('91000000000000000016')).toBe('2026-09-16');
  expect(byNo.get('91000000000000000017')).toBe('2026-09-17');
  expect(byNo.get('91000000000000000018')).toBe('2026-09-18');
  expect((blocksJson.blocks ?? []).filter((block) => block.orderNo === '91000000000000000016')).toHaveLength(1);
  expect((blocksJson.blocks ?? []).filter((block) => block.orderNo === '91000000000000000017')).toHaveLength(1);

  const trackings = await (await page.request.post('/api/google-sheets/fake-test', {
    data: { action: 'listTrackingCells' },
  })).json() as { trackings?: string[] };
  expect(trackings.trackings).toContain('79019099653741');
  expect(trackings.trackings).toContain('435272080276621');
  expect(trackings.trackings?.some((value) => value.toUpperCase().startsWith('LP'))).toBe(false);
});

test('service account setup is backend-only, testable and usable at 390x844', async ({ page }) => {
  test.setTimeout(120_000);
  const appDataDir = process.env.GOOGLE_SHEETS_APP_DATA_DIR!;
  const secretsDir = process.env.GOOGLE_SHEETS_SECRETS_DIR!;
  for (const file of [
    path.join(appDataDir, 'service-account-status.json'),
    path.join(appDataDir, 'oauth-tokens.json'),
    path.join(appDataDir, 'settings.json'),
    path.join(secretsDir, 'google-sheets-service-account.json'),
  ]) {
    fs.rmSync(file, { force: true });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/export?mode=product-excel');
  await expect(page.getByTestId('google-sheets-import-service-account')).toContainText('导入服务账号凭证');
  await expect(page.getByTestId('google-sheets-credential-state')).toContainText('未导入');

  const fakeCredential = {
    type: 'service_account',
    project_id: 'e2e-service-account',
    private_key_id: 'e2e-fixture-key',
    private_key: [
      '-----BEGIN PRIVATE KEY-----',
      'E2E_FIXTURE_NOT_A_REAL_PRIVATE_KEY',
      '-----END PRIVATE KEY-----',
    ].join('\n'),
    client_email: 'jc-e2e@e2e-service-account.iam.gserviceaccount.com',
    token_uri: 'https://oauth2.googleapis.com/token',
  };
  await page.getByTestId('google-sheets-service-account-file').setInputFiles({
    name: 'service-account.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(fakeCredential)),
  });
  await expect(page.getByTestId('google-sheets-credential-state')).toContainText('已导入');
  await expect(page.getByTestId('google-sheets-service-account-email'))
    .toContainText('jc-e2e@e2e-service-account.iam.gserviceaccount.com');
  await expect(page.locator('body')).not.toContainText('E2E_FIXTURE_NOT_A_REAL_PRIVATE_KEY');

  await page.getByTestId('google-sheets-url-input').fill(
    `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/edit`,
  );
  await page.getByTestId('google-sheets-save-link').click();
  await page.request.post('/api/google-sheets/fake-test', { data: { action: 'resetAdapter' } });
  await page.request.post('/api/google-sheets/fake-test', {
    data: { action: 'initializeManagedTabs' },
  });
  await page.getByTestId('google-sheets-test').click();
  await expect(page.getByTestId('google-sheets-auth-mode')).toContainText('服务账号');
  await expect(page.getByTestId('google-sheets-credential-state')).toContainText('已验证');
  await expect(page.getByTestId('google-sheets-connection-detail')).toContainText('已连接');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('recent seven-day PDF data uses server eligibility, preserves current selection, and skips Sheet ids on rerun', async ({ page }) => {
  test.setTimeout(120_000);
  const appDataDir = process.env.GOOGLE_SHEETS_APP_DATA_DIR!;
  const secretsDir = process.env.GOOGLE_SHEETS_SECRETS_DIR!;
  for (const file of [
    path.join(appDataDir, 'service-account-status.json'),
    path.join(appDataDir, 'oauth-tokens.json'),
    path.join(appDataDir, 'settings.json'),
    path.join(secretsDir, 'google-sheets-service-account.json'),
  ]) {
    fs.rmSync(file, { force: true });
  }
  connectSheets();
  await page.request.post('/api/google-sheets/fake-test', { data: { action: 'resetAdapter' } });
  const range = buildMalaysiaRecentSevenDayRange(new Date());
  const db = new Database(process.env.TEST_DB_PATH!);
  const suffix = `recent-e2e-${Date.now()}`;
  const docId = Number(db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, imported_at, parse_status)
     VALUES (?, 'files/pdfs/recent-e2e.pdf', ?, datetime('now'), 'success')`,
  ).run(`${suffix}.pdf`, suffix).lastInsertRowid);
  const insertOrder = db.prepare(
    `INSERT INTO orders
       (document_id, order_no_original, order_no_normalized, ordered_at, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, ?, ?, ?, 20, 1.6)`,
  );
  const recentEarly = Number(insertOrder.run(
    docId,
    '93000000000000000001',
    `${suffix}-early`,
    `${range.start} 08:15:00`,
  ).lastInsertRowid);
  const recentLate = Number(insertOrder.run(
    docId,
    '93000000000000000002',
    `${suffix}-late`,
    `${range.endInclusive} 15:30:10`,
  ).lastInsertRowid);
  const recentSameDayLater = Number(insertOrder.run(
    docId,
    '93000000000000000004',
    `${suffix}-same-day-later`,
    `${range.endInclusive} 18:45:00`,
  ).lastInsertRowid);
  const manualDateOrder = Number(insertOrder.run(
    docId,
    '93000000000000000003',
    `${suffix}-manual`,
    '2026-08-15 10:00:00',
  ).lastInsertRowid);
  const insertProduct = db.prepare(
    `INSERT INTO products
       (order_id, document_id, pdf_item_index, original_name, original_quantity, current_quantity,
        short_name, short_name_status, reference_unit_cost_myr, selling_price_myr, source_type, active)
     VALUES (?, ?, ?, ?, 1, 1, ?, 'completed', 1.5, NULL, 'import', 1)`,
  );
  insertProduct.run(recentEarly, docId, 1, '最近商品早', '最近短名早');
  insertProduct.run(recentLate, docId, 1, '最近商品晚', '最近短名晚');
  insertProduct.run(recentSameDayLater, docId, 1, '最近同日商品晚', '最近同日短名晚');
  insertProduct.run(manualDateOrder, docId, 1, '当前查询商品', '当前查询短名');
  db.close();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/export?mode=product-excel');
  await page.request.post('/api/google-sheets/fake-test', {
    data: { action: 'initializeManagedTabs' },
  });
  const connection = await page.request.post('/api/google-sheets/test-connection');
  expect(connection.ok()).toBeTruthy();
  await page.reload();

  await page.getByTestId('product-excel-order-date').fill('2026-08-15');
  await page.getByTestId('product-excel-query').click();
  const firstVisible = page.locator('tbody tr[data-testid^="product-excel-order-"]').first();
  await expect(firstVisible).toBeVisible();
  await firstVisible.locator('input[type="checkbox"]').check();
  await expect(page.getByTestId('product-excel-bulk-action-bar')).toContainText('已选择 1 个订单');

  await page.getByTestId('google-sheets-recent-seven-days').click();
  await expect(page.getByTestId('google-sheets-recent-modal')).toBeVisible();
  await expect(page.getByTestId('google-sheets-recent-summary'))
    .toContainText(`Malaysia 日期范围：${range.start} 至 ${range.endInclusive}`);
  await expect(page.getByTestId('google-sheets-recent-summary')).toContainText('准备新增订单：3');
  await expect(page.getByTestId('google-sheets-recent-summary')).toContainText('本次涉及日期：2');
  await expect(page.getByTestId('google-sheets-recent-summary')).toContainText('本次会写入日期标签：2');
  await expect(page.getByTestId('google-sheets-recent-summary')).toContainText('本次会写入日期分隔空白行：1');
  await expect(page.getByTestId('google-sheets-recent-summary')).toContainText('本次总插入行数：4');
  await expect(page.getByTestId('google-sheets-recent-summary')).toContainText('下单时间旧到新');
  await expect(page.getByTestId('product-excel-order-date')).toHaveValue('2026-08-15');
  await expect(firstVisible.locator('input[type="checkbox"]')).toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  const before = await (await page.request.get('/api/google-sheets/fake-test')).json() as {
    appendCount: number;
    batchUpdateCount: number;
    blankRowCount: number;
  };
  await page.getByTestId('google-sheets-recent-confirm').click();
  await expect(page.getByTestId('google-sheets-recent-result')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('google-sheets-recent-result')).toContainText('本次成功新增订单：3');
  await expect(page.getByTestId('google-sheets-recent-result')).toContainText('失败或未确认订单：0');
  const after = await (await page.request.get('/api/google-sheets/fake-test')).json() as {
    appendCount: number;
    batchUpdateCount: number;
    orderNos: string[];
    dateByOrderNo: Record<string, string>;
    blankRowCount: number;
  };
  expect(after.batchUpdateCount - before.batchUpdateCount).toBe(3);
  expect(after.appendCount - before.appendCount).toBe(0);
  expect(after.orderNos.slice(-3)).toEqual([
    '93000000000000000001',
    '93000000000000000002',
    '93000000000000000004',
  ]);
  expect(after.dateByOrderNo['93000000000000000001']).toBe(range.start);
  expect(after.dateByOrderNo['93000000000000000002']).toBe(range.endInclusive);
  expect(after.dateByOrderNo['93000000000000000004']).toBe('');
  expect(after.blankRowCount - before.blankRowCount).toBe(1);

  await page.getByTestId('google-sheets-recent-modal').getByRole('button', { name: '关闭' }).click();
  await page.getByTestId('google-sheets-recent-seven-days').click();
  await expect(page.getByTestId('google-sheets-recent-summary')).toContainText('Google Sheet 已存在，整单跳过：3');
  await expect(page.getByTestId('google-sheets-recent-summary')).toContainText('准备新增订单：0');
  await expect(page.getByText('最近 7 天符合条件的订单均已存在于 Google Sheet，无需上传。')).toBeVisible();
  await expect(page.getByTestId('google-sheets-recent-confirm')).toHaveCount(0);
  await expect(page.getByTestId('product-excel-order-date')).toHaveValue('2026-08-15');
  await expect(firstVisible.locator('input[type="checkbox"]')).toBeChecked();
});
