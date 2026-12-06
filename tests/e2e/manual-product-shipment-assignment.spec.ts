import Database from 'better-sqlite3';
import { expect, test, type Page } from '@playwright/test';

const ownedFixtures: Array<{ documentId: number; shipmentIds: number[] }> = [];

test.afterEach(() => {
  withDb(db => db.transaction(() => {
    for (const fixture of ownedFixtures) {
      // Clean only this test's synthetic rows; shared suite fixtures stay intact.
      for (const shipmentId of fixture.shipmentIds) {
        db.prepare('DELETE FROM export_runs WHERE shipment_id=?').run(shipmentId);
        db.prepare('DELETE FROM shipments WHERE id=?').run(shipmentId);
      }
      db.prepare(`DELETE FROM lightweight_audit_logs WHERE entity_type='product'
        AND entity_id IN (SELECT id FROM products WHERE document_id=?)`).run(fixture.documentId);
      db.prepare('DELETE FROM source_documents WHERE id=?').run(fixture.documentId);
    }
  })());
  ownedFixtures.length = 0;
});

function withDb<T>(work: (db: Database.Database) => T): T {
  if (!process.env.TEST_DB_PATH || !process.env.TEST_STORAGE_PATH) throw new Error('Isolated E2E paths required');
  const db = new Database(process.env.TEST_DB_PATH);
  try { db.pragma('foreign_keys = ON'); return work(db); } finally { db.close(); }
}

function seed() {
  return withDb(db => {
    const token = crypto.randomUUID();
    const documentId = Number(db.prepare(`INSERT INTO source_documents (original_filename,stored_path,sha256,parse_status)
      VALUES ('manual-assignment-fixture.pdf','fixture',?,'success')`).run(token).lastInsertRowid);
    const orderId = Number(db.prepare(`INSERT INTO orders (document_id,order_no_original,order_no_normalized)
      VALUES (?, ?, ?)`).run(documentId, `E2E-${token}`, `E2E-${token}`).lastInsertRowid);
    const names = ['A', 'B', 'C'].map(letter => `直接加入-${documentId}-${letter}`);
    const productIds = names.map((name, i) => Number(db.prepare(`INSERT INTO products
      (order_id,document_id,pdf_item_index,original_name,short_name,short_name_status,original_quantity,current_quantity,reference_unit_cost_myr,source_type)
      VALUES (?, ?, ?, ?, ?, 'completed', 10, 10, 1.72, 'import')`).run(orderId, documentId, i + 1, name, name).lastInsertRowid));
    const shipmentIds = ['目标', '另一批', '已完成'].map((name, i) => Number(db.prepare(`INSERT INTO shipments
      (shipment_no,display_name,workflow_status,imported_at) VALUES (?, ?, ?, ?)`)
      .run(`DIRECT-${documentId}-${i}`, name, i === 2 ? 'completed' : 'in_progress', `2026-09-${10 + i}`).lastInsertRowid));
    ownedFixtures.push({ documentId, shipmentIds });
    return { documentId, orderId, productId: productIds[0], productIds, names, shipmentIds, shipmentId: shipmentIds[0],
      shipmentLabel: `DIRECT-${documentId}-0 | 目标` };
  });
}

async function openDetail(page: Page, f: ReturnType<typeof seed>) {
  await page.goto(`/products?tab=all&q=${encodeURIComponent(f.names[0])}`);
  await page.getByTestId(`product-row-${f.productId}`).getByRole('button', { name: '查看详情' }).click();
  await expect(page.getByRole('heading', { name: '商品详情', exact: true })).toBeVisible();
  await expect(page.getByTestId('manual-shipment-assignment')).toBeVisible();
}

async function choose(page: Page, f: ReturnType<typeof seed>) {
  await page.getByTestId('manual-shipment-selector').getByRole('combobox').click();
  await page.getByRole('option', { name: f.shipmentLabel, exact: true }).click();
  await page.getByTestId('manual-shipment-add').click();
  await expect(page.getByTestId('shipment-assignment-confirmation')).toBeVisible();
}

function immutableState(f: ReturnType<typeof seed>) {
  return withDb(db => ({
    products: db.prepare('SELECT * FROM products WHERE order_id=? ORDER BY id').all(f.orderId),
    logistics: db.prepare('SELECT * FROM product_source_logistics WHERE product_id IN (?, ?, ?) ORDER BY id').all(...f.productIds),
    identifiers: db.prepare('SELECT * FROM order_identifiers WHERE order_id=? ORDER BY id').all(f.orderId),
    tracking: db.prepare('SELECT * FROM shipment_tracking_items WHERE shipment_id IN (?, ?, ?) ORDER BY id').all(...f.shipmentIds),
  }));
}

test('product-only assign and safe remove require confirmation, suppress duplicate submits and keep detail open', async ({ page, request }) => {
  const f = seed(); const original = immutableState(f);
  await openDetail(page, f);
  await expect(page.getByText('无（PDF 未提供物流资料）', { exact: true })).toBeVisible();
  await expect(page.getByTestId('manual-shipment-add')).toBeDisabled();
  const selector = page.getByTestId('manual-shipment-selector').getByRole('combobox');
  expect((await selector.boundingBox())!.width).toBeGreaterThan(300);
  await selector.click();
  await expect(page.getByRole('option', { name: `DIRECT-${f.documentId}-2 | 已完成`, exact: true })).toHaveCount(0);
  await page.getByRole('option', { name: f.shipmentLabel, exact: true }).click();
  await page.getByTestId('manual-shipment-add').click();
  const confirmation = page.getByTestId('shipment-assignment-confirmation');
  await expect(confirmation).toContainText(f.names[0]); await expect(confirmation).toContainText('数量：10');
  await expect(confirmation).toContainText(f.shipmentLabel);
  let writes = 0;
  let release: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/products/${f.productId}/shipment-assignment`, async route => {
    if (route.request().method() === 'POST') { writes++; await held; }
    await route.continue();
  });
  await page.getByTestId('shipment-assignment-cancel').click();
  expect(writes).toBe(0); await expect(confirmation).toHaveCount(0);
  await page.getByTestId('manual-shipment-add').click();
  await page.keyboard.press('Escape');
  await expect(confirmation).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '商品详情', exact: true })).toBeVisible();
  await page.getByTestId('manual-shipment-add').click();
  await page.getByTestId('shipment-assignment-confirm').click();
  await expect(page.getByTestId('shipment-assignment-confirm')).toBeDisabled();
  await expect(page.getByTestId('shipment-assignment-cancel')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(confirmation).toBeVisible();
  await expect.poll(() => writes).toBe(1); release();
  await expect(confirmation).toHaveCount(0);
  const relation = page.getByTestId(`product-shipment-relation-${f.shipmentId}`);
  await expect(relation).toContainText('人工加入');
  await expect(page.getByRole('heading', { name: '商品详情', exact: true })).toBeVisible();
  await expect(page.getByTestId('manual-shipment-selector')).toHaveCount(0);
  expect(writes).toBe(1);
  const detail = await (await request.get(`/api/products/${f.productId}`)).json();
  expect(detail.shipments).toHaveLength(1);
  const receiving = await (await request.get(`/api/receiving?shipmentId=${f.shipmentId}`)).json();
  expect(receiving.items.map((item: { productId: number }) => item.productId)).toEqual([f.productId]);
  expect(receiving.items[0]).toMatchObject({ status: 'draft', defaultQuantity: 10, receivedQuantity: 10, referenceUnitCostMyr: 1.72 });
  for (const sibling of f.productIds.slice(1)) expect((await (await request.get(`/api/products/${sibling}`)).json()).shipments).toEqual([]);
  expect(immutableState(f)).toEqual(original);
  await page.getByTestId(`manual-shipment-remove-${f.shipmentId}`).click();
  await expect(confirmation).toContainText('确认移出');
  await page.getByTestId('shipment-assignment-cancel').click();
  await expect(relation).toBeVisible();
  await page.getByTestId(`manual-shipment-remove-${f.shipmentId}`).click();
  await page.getByTestId('shipment-assignment-confirm').click();
  await expect(relation).toHaveCount(0);
  await expect(page.getByTestId('manual-shipment-selector').getByRole('combobox')).toBeEnabled();
  await expect(page.getByText('尚未进入海运批次', { exact: true })).toBeVisible();
  expect(immutableState(f)).toEqual(original);
});

test('stale selection receives friendly conflict and reloads the actual second-batch relation', async ({ page, request }) => {
  const f = seed(); await openDetail(page, f); await choose(page, f);
  const other = await request.post(`/api/products/${f.productId}/shipment-assignment`, { data: { shipmentId: f.shipmentIds[1] } });
  expect(other.ok()).toBe(true);
  await page.getByTestId('shipment-assignment-confirm').click();
  await expect(page.getByTestId('shipment-assignment-error')).toContainText('请先拆分商品');
  await expect(page.getByTestId(`product-shipment-relation-${f.shipmentIds[1]}`)).toBeVisible();
  await expect(page.getByRole('heading', { name: '商品详情', exact: true })).toBeVisible();
  await expect(page.getByTestId('manual-shipment-selector')).toHaveCount(0);
});

test('same-target retry reports already linked and keeps the original PDF logistics separate', async ({ page, request }) => {
  const f = seed();
  withDb(db => db.prepare(`INSERT INTO product_source_logistics
    (product_id,source_document_id,order_id,product_sequence,logistics_section_index,carrier,waybill_raw,waybill_normalized)
    VALUES (?,?,?,1,1,'测试物流','PDF-ORIGINAL','PDFORIGINAL')`).run(f.productId, f.documentId, f.orderId));
  const original = immutableState(f);
  await openDetail(page, f); await expect(page.getByText('PDF-ORIGINAL', { exact: false })).toBeVisible();
  await choose(page, f);
  expect((await request.post(`/api/products/${f.productId}/shipment-assignment`, { data: { shipmentId: f.shipmentId } })).ok()).toBe(true);
  await page.getByTestId('shipment-assignment-confirm').click();
  await expect(page.getByText('该商品已在此海运批次中。', { exact: true })).toBeVisible();
  await expect(page.getByTestId(`product-shipment-relation-${f.shipmentId}`)).toContainText('人工加入');
  await expect(page.getByText('PDF-ORIGINAL', { exact: false })).toBeVisible();
  expect(immutableState(f)).toEqual(original);
});

test('target completed after selection is blocked, then completed relationship is clearly protected', async ({ page, request }) => {
  const f = seed(); await openDetail(page, f); await choose(page, f);
  withDb(db => db.prepare("UPDATE shipments SET workflow_status='completed' WHERE id=?").run(f.shipmentId));
  await page.getByTestId('shipment-assignment-confirm').click();
  await expect(page.getByTestId('shipment-assignment-error')).toContainText('海运批次已完成');
  expect((await (await request.get(`/api/products/${f.productId}`)).json()).shipments).toEqual([]);
  expect((await request.post(`/api/products/${f.productId}/shipment-assignment`, { data: { shipmentId: f.shipmentIds[1] } })).ok()).toBe(true);
  withDb(db => db.prepare("UPDATE shipments SET workflow_status='completed' WHERE id=?").run(f.shipmentIds[1]));
  await openDetail(page, f);
  await expect(page.getByTestId('manual-shipment-blocked')).toContainText('已完成');
  await expect(page.getByTestId(`product-shipment-relation-${f.shipmentIds[1]}`)).toContainText('已完成');
  await expect(page.getByTestId(`manual-shipment-remove-${f.shipmentIds[1]}`)).toBeDisabled();
});

for (const state of ['confirmed', 'restock', 'exported'] as const) {
  test(`manual removal is disabled with a reason after ${state}`, async ({ page, request }) => {
    const f = seed(); expect((await request.post(`/api/products/${f.productId}/shipment-assignment`, { data: { shipmentId: f.shipmentId } })).ok()).toBe(true);
    withDb(db => {
      if (state === 'confirmed') db.prepare("UPDATE receiving_records SET status='confirmed', product_code='TEST' WHERE product_id=?").run(f.productId);
      if (state === 'restock') db.prepare("UPDATE shipment_product_links SET restock_status='pending' WHERE product_id=?").run(f.productId);
      if (state === 'exported') {
        const runId = Number(db.prepare('INSERT INTO export_runs (shipment_id) VALUES (?)').run(f.shipmentId).lastInsertRowid);
        db.prepare("INSERT INTO export_items (export_run_id,product_id,product_code,short_name,quantity) VALUES (?,?,'TEST','fixture',10)").run(runId, f.productId);
      }
    });
    await openDetail(page, f);
    await expect(page.getByTestId(`manual-shipment-remove-${f.shipmentId}`)).toBeDisabled();
    await expect(page.getByTestId(`product-shipment-relation-${f.shipmentId}`)).toContainText(state === 'restock' ? '补货' : state === 'exported' ? '历史导出' : '点货确认');
  });
}

test('legacy multiple links show all targets with no manual-remove controls', async ({ page }) => {
  const f = seed();
  withDb(db => {
    for (const shipmentId of f.shipmentIds.slice(0, 2)) {
      db.prepare('INSERT INTO shipment_product_links (shipment_id,product_id) VALUES (?,?)').run(shipmentId, f.productId);
      db.prepare('INSERT INTO receiving_records (shipment_id,product_id,default_quantity,received_quantity) VALUES (?,?,10,10)').run(shipmentId, f.productId);
    }
  });
  await openDetail(page, f);
  await expect(page.getByTestId('manual-shipment-blocked')).toContainText('多个海运批次');
  for (const shipmentId of f.shipmentIds.slice(0, 2)) await expect(page.getByTestId(`product-shipment-relation-${shipmentId}`)).toBeVisible();
  await expect(page.locator('[data-testid^="manual-shipment-remove-"]')).toHaveCount(0);
});

test('real evidence preserves relation and original logistics when manual provenance is removed', async ({ page, request }) => {
  const f = seed();
  expect((await request.post(`/api/products/${f.productId}/shipment-assignment`, { data: { shipmentId: f.shipmentId } })).ok()).toBe(true);
  withDb(db => {
    db.prepare("INSERT INTO order_identifiers (order_id,type,original_value,normalized_value) VALUES (?,'tracking_no','REAL-E2E','REALE2E')").run(f.orderId);
    db.prepare("INSERT INTO shipment_tracking_items (shipment_id,tracking_original,tracking_normalized) VALUES (?,'REAL-E2E','REALE2E')").run(f.shipmentId);
  });
  const original = immutableState(f);
  await openDetail(page, f);
  await page.getByTestId(`manual-shipment-remove-${f.shipmentId}`).click();
  await expect(page.getByTestId('shipment-assignment-confirmation')).toContainText('海运关联和点货记录会保留');
  await page.getByTestId('shipment-assignment-confirm').click();
  await expect(page.getByTestId(`product-shipment-relation-${f.shipmentId}`)).toContainText('物流自动匹配');
  await expect(page.getByTestId(`manual-shipment-remove-${f.shipmentId}`)).toHaveCount(0);
  expect(immutableState(f)).toEqual(original);
  for (const sibling of f.productIds.slice(1)) expect((await (await request.get(`/api/products/${sibling}`)).json()).shipments).toEqual([]);
});

test('options failure is retryable and network failure keeps confirmation without a silent write', async ({ page, request }) => {
  const f = seed(); let optionsFail = true;
  await page.route(`**/api/products/${f.productId}/shipment-assignment`, route => {
    if (route.request().method() === 'GET' && optionsFail) return route.fulfill({ status: 500, json: { error: '暂时无法加载批次' } });
    if (route.request().method() === 'POST') return route.abort('connectionfailed');
    return route.continue();
  });
  await openDetail(page, f);
  await expect(page.getByTestId('manual-shipment-assignment')).toContainText('暂时无法加载批次');
  await expect(page.getByTestId('manual-shipment-add')).toBeDisabled();
  optionsFail = false; await page.getByTestId('manual-shipment-assignment').getByRole('button', { name: '重试' }).click();
  await choose(page, f); await page.getByTestId('shipment-assignment-confirm').click();
  await expect(page.getByTestId('shipment-assignment-confirmation')).toContainText('网络连接失败');
  await expect(page.getByTestId('shipment-assignment-confirm')).toBeEnabled();
  expect((await (await request.get(`/api/products/${f.productId}`)).json()).shipments).toEqual([]);
});

test('empty in-progress options clearly disable assignment', async ({ page }) => {
  const f = seed();
  await page.route(`**/api/products/${f.productId}/shipment-assignment`, route => route.fulfill({
    json: { productId: f.productId, canAssign: true, assignBlockReason: null, shipments: [], items: [] },
  }));
  await openDetail(page, f);
  await expect(page.getByTestId('manual-shipment-assignment')).toContainText('暂无进行中的海运批次');
  await expect(page.getByTestId('manual-shipment-add')).toBeDisabled();
});
