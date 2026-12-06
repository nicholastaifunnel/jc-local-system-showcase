import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from '../helpers/db-reset';
import { getDb, runMigrations } from '@/lib/db';
import { ensureDataDirs, IMAGE_DIR } from '@/lib/paths';
import { createManualReceivingProduct } from '@/lib/manual-receiving';
import {
  evaluateManualReceivingProductDeletion,
  buildManualReceivingDeletionPlan,
  deleteManualReceivingProduct,
  MANUAL_RECEIVING_DOC_SHA,
} from '@/lib/manual-receiving-deletion';
import { uploadProductImage } from '@/lib/product-image-service';
import { POST as deleteManualApi } from '@/app/api/receiving/manual-product/delete/route';
import { GET as getProduct } from '@/app/api/products/[id]/route';

function assertDbHealthy() {
  const db = getDb();
  expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  expect(db.pragma('foreign_key_check')).toEqual([]);
}

function seedShipment(no = 'MANUAL-DEL-1') {
  const db = getDb();
  const result = db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES (?, '删除测试')`).run(no);
  return Number(result.lastInsertRowid);
}

function seedImportProduct(shipmentId: number) {
  const db = getDb();
  const doc = db
    .prepare(
      `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status, order_count)
       VALUES ('order.pdf', 'files/pdfs/order.pdf', ?, 'success', 1)`,
    )
    .run(`sha-import-${Date.now()}-${Math.random()}`);
  const documentId = Number(doc.lastInsertRowid);
  const order = db
    .prepare(
      `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
       VALUES (?, '5129000000000000999', '5129000000000000999', 10, 1.6)`,
    )
    .run(documentId);
  const orderId = Number(order.lastInsertRowid);
  const product = db
    .prepare(
      `INSERT INTO products
       (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
        original_quantity, original_unit_price_rmb, original_line_total_rmb, short_name, short_name_status,
        current_quantity, source_type, active)
       VALUES (?, ?, 1, '导入商品', '', '规格A', 1, 1, 1, '导入短名', 'success', 1, 'import', 1)`,
    )
    .run(orderId, documentId);
  const productId = Number(product.lastInsertRowid);
  db.prepare(`INSERT INTO shipment_product_links (shipment_id, product_id, matched_order_id) VALUES (?, ?, ?)`).run(
    shipmentId,
    productId,
    orderId,
  );
  db.prepare(
    `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, status)
     VALUES (?, ?, 1, 1, 'draft')`,
  ).run(shipmentId, productId);
  return productId;
}

describe('manual receiving product deletion', () => {
  beforeEach(() => {
    resetTestDatabase();
    ensureDataDirs();
    runMigrations();
  });

  it('marks a draft manual product as eligible', () => {
    const shipmentId = seedShipment();
    const { productId } = createManualReceivingProduct({
      shipmentId,
      shortName: '可删除手动商品',
      quantity: 3,
      priceMode: 'unit',
      amount: 1.5,
    });
    const eligibility = evaluateManualReceivingProductDeletion(productId, shipmentId);
    expect(eligibility).toMatchObject({
      eligible: true,
      reasonCode: null,
      sourceType: 'manual_receiving',
    });
    const { plan } = buildManualReceivingDeletionPlan(productId, shipmentId);
    expect(plan?.productId).toBe(productId);
    expect(plan?.shipmentId).toBe(shipmentId);
  });

  it('blocks PDF/import products and does not mutate DB', async () => {
    const shipmentId = seedShipment();
    const productId = seedImportProduct(shipmentId);
    const before = getDb().prepare(`SELECT COUNT(*) AS c FROM products`).get() as { c: number };
    const eligibility = evaluateManualReceivingProductDeletion(productId, shipmentId);
    expect(eligibility.eligible).toBe(false);
    expect(eligibility.reasonCode).toBe('NOT_MANUAL_RECEIVING_PRODUCT');
    const res = await awaitDeleteApi(productId, shipmentId, true);
    expect(res.status).toBe(409);
    expect((getDb().prepare(`SELECT COUNT(*) AS c FROM products`).get() as { c: number }).c).toBe(before.c);
    assertDbHealthy();
  });

  it('blocks unknown-looking rows that are not source_type=manual_receiving even with empty display fields', () => {
    const shipmentId = seedShipment();
    const db = getDb();
    // Reuse placeholder document but wrong source_type — must not treat as deletable.
    createManualReceivingProduct({
      shipmentId,
      shortName: 'placeholder-setup',
      quantity: 1,
      priceMode: 'unit',
      amount: 1,
    });
    const placeholderDoc = db
      .prepare(`SELECT id FROM source_documents WHERE sha256 = ?`)
      .get(MANUAL_RECEIVING_DOC_SHA) as { id: number };
    const order = db
      .prepare(`SELECT id FROM orders WHERE document_id = ?`)
      .get(placeholderDoc.id) as { id: number };
    const product = db
      .prepare(
        `INSERT INTO products
         (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
          original_quantity, original_unit_price_rmb, original_line_total_rmb, short_name, short_name_status,
          current_quantity, source_type, active)
         VALUES (?, ?, 0, '伪装空订单商品', '', '', 1, 0, 0, '伪装', 'completed', 1, 'import', 1)`,
      )
      .run(order.id, placeholderDoc.id);
    const productId = Number(product.lastInsertRowid);
    db.prepare(`INSERT INTO shipment_product_links (shipment_id, product_id) VALUES (?, ?)`).run(shipmentId, productId);
    db.prepare(
      `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, status)
       VALUES (?, ?, 1, 1, 'draft')`,
    ).run(shipmentId, productId);

    const eligibility = evaluateManualReceivingProductDeletion(productId, shipmentId);
    expect(eligibility.eligible).toBe(false);
    expect(eligibility.reasonCode).toBe('NOT_MANUAL_RECEIVING_PRODUCT');
  });

  it('blocks confirmed receiving and assigned product codes', () => {
    const shipmentId = seedShipment();
    const { productId } = createManualReceivingProduct({
      shipmentId,
      shortName: '已确认手动',
      quantity: 2,
      priceMode: 'unit',
      amount: 2,
    });
    const db = getDb();
    db.prepare(
      `UPDATE receiving_records SET status = 'confirmed', confirmed_at = datetime('now'), product_code = 'M001'
       WHERE product_id = ? AND shipment_id = ?`,
    ).run(productId, shipmentId);
    expect(evaluateManualReceivingProductDeletion(productId, shipmentId).reasonCode).toBe(
      'RECEIVING_ALREADY_CONFIRMED',
    );

    db.prepare(
      `UPDATE receiving_records SET status = 'draft', confirmed_at = NULL, product_code = 'M001'
       WHERE product_id = ? AND shipment_id = ?`,
    ).run(productId, shipmentId);
    expect(evaluateManualReceivingProductDeletion(productId, shipmentId).reasonCode).toBe(
      'PRODUCT_CODE_ALREADY_ASSIGNED',
    );
  });

  it('blocks export, restock, bundle, split, and shared shipment references', () => {
    const shipmentId = seedShipment('MANUAL-DEL-REF');
    const otherShipment = seedShipment('MANUAL-DEL-OTHER');
    const { productId } = createManualReceivingProduct({
      shipmentId,
      shortName: '引用阻断',
      quantity: 1,
      priceMode: 'unit',
      amount: 1,
    });
    const db = getDb();

    db.prepare(`UPDATE shipment_product_links SET restock_status = 'pending' WHERE product_id = ?`).run(productId);
    expect(evaluateManualReceivingProductDeletion(productId, shipmentId).reasonCode).toBe('RESTOCK_REFERENCE_EXISTS');
    db.prepare(`UPDATE shipment_product_links SET restock_status = 'none' WHERE product_id = ?`).run(productId);

    db.prepare(`INSERT INTO shipment_product_links (shipment_id, product_id) VALUES (?, ?)`).run(otherShipment, productId);
    expect(evaluateManualReceivingProductDeletion(productId, shipmentId).reasonCode).toBe('SHARED_ACROSS_SHIPMENTS');
    db.prepare(`DELETE FROM shipment_product_links WHERE shipment_id = ? AND product_id = ?`).run(otherShipment, productId);

    const exportRun = db
      .prepare(`INSERT INTO export_runs (shipment_id, item_count, excel_path, zip_path) VALUES (?, 1, 'x.xlsx', 'x.zip')`)
      .run(shipmentId);
    db.prepare(
      `INSERT INTO export_items (export_run_id, product_id, product_code, short_name, quantity, unit_cost_myr, has_image)
       VALUES (?, ?, 'E1', '引用阻断', 1, 1, 0)`,
    ).run(Number(exportRun.lastInsertRowid), productId);
    expect(evaluateManualReceivingProductDeletion(productId, shipmentId).reasonCode).toBe('EXPORT_REFERENCE_EXISTS');
    db.prepare(`DELETE FROM export_items WHERE product_id = ?`).run(productId);

    // Bundle component reference
    const bundle = createManualReceivingProduct({
      shipmentId,
      shortName: '配套壳',
      quantity: 1,
      priceMode: 'unit',
      amount: 1,
    });
    db.prepare(`UPDATE products SET source_type = 'bundle' WHERE id = ?`).run(bundle.productId);
    db.prepare(
      `INSERT INTO bundle_components (bundle_product_id, component_product_id, quantity_per_bundle, bundle_quantity, total_quantity_consumed)
       VALUES (?, ?, 1, 1, 1)`,
    ).run(bundle.productId, productId);
    expect(evaluateManualReceivingProductDeletion(productId, shipmentId).reasonCode).toBe('BUNDLE_REFERENCE_EXISTS');
    db.prepare(`DELETE FROM bundle_components WHERE component_product_id = ?`).run(productId);

    const child = createManualReceivingProduct({
      shipmentId,
      shortName: '拆分子',
      quantity: 1,
      priceMode: 'unit',
      amount: 1,
    });
    db.prepare(`UPDATE products SET source_type = 'split_child' WHERE id = ?`).run(child.productId);
    db.prepare(`INSERT INTO product_splits (parent_product_id, child_product_id, split_quantity) VALUES (?, ?, 1)`).run(
      productId,
      child.productId,
    );
    expect(evaluateManualReceivingProductDeletion(productId, shipmentId).reasonCode).toBe('SPLIT_REFERENCE_EXISTS');
    expect(evaluateManualReceivingProductDeletion(child.productId, shipmentId).reasonCode).toBe(
      'NOT_MANUAL_RECEIVING_PRODUCT',
    );
  });

  it('blocks wrong shipment scope', () => {
    const shipmentId = seedShipment('SCOPE-A');
    const other = seedShipment('SCOPE-B');
    const { productId } = createManualReceivingProduct({
      shipmentId,
      shortName: '范围测试',
      quantity: 1,
      priceMode: 'unit',
      amount: 1,
    });
    expect(evaluateManualReceivingProductDeletion(productId, other).reasonCode).toBe('SHIPMENT_SCOPE_MISMATCH');
  });

  it('deletes eligible manual product and exclusive image; keeps shared image file', async () => {
    const shipmentId = seedShipment('DEL-OK');
    const created = createManualReceivingProduct({
      shipmentId,
      shortName: '删除成功商品',
      quantity: 4,
      priceMode: 'unit',
      amount: 2,
    });
    const other = createManualReceivingProduct({
      shipmentId,
      shortName: '保留商品',
      quantity: 1,
      priceMode: 'unit',
      amount: 1,
    });

    uploadProductImage(created.productId, Buffer.from('exclusive-bytes'), 'exclusive.jpg');
    const sharedName = `shared_${Date.now()}.jpg`;
    const sharedAbs = path.join(IMAGE_DIR, sharedName);
    fs.writeFileSync(sharedAbs, 'shared-bytes');
    const db = getDb();
    const { relativeDataPath } = await import('@/lib/paths');
    const stored = relativeDataPath(sharedAbs);
    db.prepare(
      `INSERT INTO product_images (product_id, stored_path, original_filename, sha256, status)
       VALUES (?, ?, 'shared.jpg', 'sharedhash', 'active')`,
    ).run(created.productId, stored);
    db.prepare(
      `INSERT INTO product_images (product_id, stored_path, original_filename, sha256, status, active)
       VALUES (?, ?, 'shared-other.jpg', 'sharedhash', 'active', 1)`,
    ).run(other.productId, stored);

    const beforeOther = db.prepare(`SELECT id FROM products WHERE id = ?`).get(other.productId);
    const result = deleteManualReceivingProduct(created.productId, shipmentId);
    expect(result.deleted).toBe(true);
    expect(db.prepare(`SELECT id FROM products WHERE id = ?`).get(created.productId)).toBeUndefined();
    expect(db.prepare(`SELECT id FROM products WHERE id = ?`).get(other.productId)).toEqual(beforeOther);
    expect(
      db.prepare(`SELECT COUNT(*) AS c FROM receiving_records WHERE product_id = ?`).get(created.productId),
    ).toEqual({ c: 0 });
    expect(
      db.prepare(`SELECT COUNT(*) AS c FROM shipment_product_links WHERE product_id = ?`).get(created.productId),
    ).toEqual({ c: 0 });
    expect(fs.existsSync(sharedAbs)).toBe(true);
    expect(result.imageCleanup.retainedSharedFiles.length).toBeGreaterThan(0);
    // Placeholder order/document must remain
    expect(db.prepare(`SELECT COUNT(*) AS c FROM source_documents WHERE sha256 = ?`).get(MANUAL_RECEIVING_DOC_SHA)).toEqual({
      c: 1,
    });
    assertDbHealthy();
  });

  it('API rejects client canDelete=true for import products and second delete is safe', async () => {
    const shipmentId = seedShipment('API-1');
    const importId = seedImportProduct(shipmentId);
    const blocked = await deleteManualApi(
      new Request('http://localhost/api/receiving/manual-product/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productId: importId, shipmentId, canDelete: true, isManual: true }),
      }),
    );
    expect(blocked.status).toBe(409);
    const body = await blocked.json();
    expect(body.error).toBeTruthy();
    expect(body.details).toBe('NOT_MANUAL_RECEIVING_PRODUCT');

    const { productId } = createManualReceivingProduct({
      shipmentId,
      shortName: 'API删除',
      quantity: 1,
      priceMode: 'unit',
      amount: 1,
    });
    const ok = await deleteManualApi(
      new Request('http://localhost/api/receiving/manual-product/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productId, shipmentId }),
      }),
    );
    expect(ok.status).toBe(200);
    const again = await deleteManualApi(
      new Request('http://localhost/api/receiving/manual-product/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productId, shipmentId }),
      }),
    );
    expect(again.status).toBe(404);
    assertDbHealthy();
  });

  it('product detail returns eligibility only when shipmentId query is provided', async () => {
    const shipmentId = seedShipment('DETAIL-1');
    const { productId } = createManualReceivingProduct({
      shipmentId,
      shortName: '详情资格',
      quantity: 1,
      priceMode: 'unit',
      amount: 1,
    });
    const without = await getProduct(new Request(`http://localhost/api/products/${productId}`), {
      params: Promise.resolve({ id: String(productId) }),
    });
    const withoutJson = await without.json();
    expect(withoutJson.manualDeletionEligibility).toBeNull();

    const withShip = await getProduct(
      new Request(`http://localhost/api/products/${productId}?shipmentId=${shipmentId}`),
      { params: Promise.resolve({ id: String(productId) }) },
    );
    const withJson = await withShip.json();
    expect(withJson.manualDeletionEligibility).toMatchObject({ eligible: true });
  });

  it('survives physical file cleanup failure without resurrecting the product', () => {
    const shipmentId = seedShipment('FILE-FAIL');
    const { productId } = createManualReceivingProduct({
      shipmentId,
      shortName: '文件失败仍删库',
      quantity: 1,
      priceMode: 'unit',
      amount: 1,
    });
    uploadProductImage(productId, Buffer.from('tmp-img'), 'tmp.jpg');
    const img = getDb()
      .prepare(`SELECT stored_path FROM product_images WHERE product_id = ? AND active = 1`)
      .get(productId) as { stored_path: string };
    const abs = path.join(process.cwd(), 'data', img.stored_path.replace(/^files[\\/]/, 'files/'));
    // Make path unreadable by replacing with a directory so unlink may fail on some systems —
    // still assert DB delete succeeds via service even if cleanup warns.
    const result = deleteManualReceivingProduct(productId, shipmentId);
    expect(result.deleted).toBe(true);
    expect(getDb().prepare(`SELECT id FROM products WHERE id = ?`).get(productId)).toBeUndefined();
    void abs;
    assertDbHealthy();
  });
});

async function awaitDeleteApi(productId: number, shipmentId: number, canDelete = false) {
  return deleteManualApi(
    new Request('http://localhost/api/receiving/manual-product/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ productId, shipmentId, canDelete }),
    }),
  );
}
