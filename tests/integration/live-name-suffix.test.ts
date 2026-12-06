import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, runMigrations } from '@/lib/db';
import { resetTestDatabase } from '../helpers/db-reset';
import { PATCH } from '@/app/api/products/[id]/live-name-suffix/route';
import { PATCH as patchProduct } from '@/app/api/products/[id]/route';
import { getExportPreview, buildLiveRow } from '@/lib/export';

function seed(workflowStatus: 'in_progress' | 'completed' = 'in_progress') {
  const db = getDb();
  db.prepare(`INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status, order_count, total_rmb)
    VALUES ('suffix.pdf', 'files/pdfs/suffix.pdf', ?, 'success', 1, 10)`).run(`suffix-${Date.now()}-${Math.random()}`);
  const docId = (db.prepare(`SELECT id FROM source_documents ORDER BY id DESC LIMIT 1`).get() as { id: number }).id;
  db.prepare(`INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
    VALUES (?, '6000000000000000001', '6000000000000000001', 10, 1.6)`).run(docId);
  const orderId = (db.prepare(`SELECT id FROM orders WHERE document_id = ?`).get(docId) as { id: number }).id;
  const productId = Number(db.prepare(`INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_quantity,
    original_unit_price_rmb, original_line_total_rmb, short_name, short_name_status, short_name_revision, current_quantity, active)
    VALUES (?, ?, 1, '原始卷卷贴', 5, 1, 5, '星星人｜卷卷贴', 'completed', 7, 5, 1)`).run(orderId, docId).lastInsertRowid);
  const shipmentId = Number(db.prepare(`INSERT INTO shipments (shipment_no, display_name, workflow_status)
    VALUES (?, '后缀测试', ?)`).run(`SUFFIX-${Date.now()}-${Math.random()}`, workflowStatus).lastInsertRowid);
  db.prepare(`INSERT INTO shipment_product_links (shipment_id, product_id) VALUES (?, ?)`).run(shipmentId, productId);
  db.prepare(`INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, product_code, status)
    VALUES (?, ?, 5, 5, '8888', 'confirmed')`).run(shipmentId, productId);
  return { productId, shipmentId };
}

describe('product live-name suffix API', () => {
  beforeEach(() => { resetTestDatabase(); runMigrations(); });

  it('updates only the suffix and returns the composed name', async () => {
    const { productId, shipmentId } = seed();
    const response = await PATCH(new Request(`http://localhost/api/products/${productId}/live-name-suffix`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shipmentId, liveNameSuffix: '（50个）' }),
    }), { params: Promise.resolve({ id: String(productId) }) });
    if (!response) throw new Error('Expected suffix API response');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      productId,
      liveNameSuffix: '50个',
      displayLiveName: '星星人｜卷卷贴（50个）',
    });
    expect(getDb().prepare(`SELECT short_name, short_name_revision, live_name_suffix FROM products WHERE id = ?`).get(productId)).toEqual({
      short_name: '星星人｜卷卷贴', short_name_revision: 7, live_name_suffix: '50个',
    });
  });

  it('rejects a completed shipment without changing the product', async () => {
    const { productId, shipmentId } = seed('completed');
    const response = await PATCH(new Request(`http://localhost/api/products/${productId}/live-name-suffix`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shipmentId, liveNameSuffix: '50个' }),
    }), { params: Promise.resolve({ id: String(productId) }) });
    if (!response) throw new Error('Expected suffix API response');
    expect(response.status).toBe(409);
    expect(getDb().prepare(`SELECT live_name_suffix FROM products WHERE id = ?`).get(productId)).toEqual({ live_name_suffix: '' });
  });

  it('uses the same composed name for preview and Excel mapping', async () => {
    const { productId, shipmentId } = seed();
    getDb().prepare(`UPDATE products SET live_name_suffix = '200页' WHERE id = ?`).run(productId);
    getDb().prepare(`UPDATE products SET selling_price_myr = 3.9 WHERE id = ?`).run(productId);
    const item = getExportPreview(shipmentId).items[0];
    expect(item.shortName).toBe('星星人｜卷卷贴（200页）');
    expect(buildLiveRow(item).产品名字).toBe('8888 星星人｜卷卷贴（200页）');
    expect(buildLiveRow(item).本钱价).toBeDefined();
    expect(buildLiveRow(item).卖价).toBe(3.9);
  });

  it('preserves the suffix when product-pool short name editing changes the export name', async () => {
    const { productId, shipmentId } = seed();
    getDb().prepare(`UPDATE products SET live_name_suffix = '4张信封+4张信纸' WHERE id = ?`).run(productId);
    const response = await patchProduct(new Request(`http://localhost/api/products/${productId}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shortName: '吉伊卡哇信纸套装' }),
    }), { params: Promise.resolve({ id: String(productId) }) });
    if (!response) throw new Error('Expected product PATCH response');
    expect(response.status).toBe(200);
    expect(getDb().prepare(`SELECT short_name, live_name_suffix FROM products WHERE id = ?`).get(productId)).toEqual({
      short_name: '吉伊卡哇信纸套装', live_name_suffix: '4张信封+4张信纸',
    });
    expect(getExportPreview(shipmentId).items[0].shortName).toBe('吉伊卡哇信纸套装（4张信封+4张信纸）');
  });
});
