import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, runMigrations } from '@/lib/db';
import { resetTestDatabase } from '../helpers/db-reset';
import { makeExportTimestamp, resolveExportDownloadPath, runExport } from '@/lib/export';
import { EXPORT_DIR } from '@/lib/paths';
import { createBundle, splitProduct } from '@/lib/product-transformation';
import { previewQuantityUpdate, applyQuantityUpdate } from '@/lib/product-quantity';

function seedExportShipment(confirmed = true) {
  const db = getDb();
  db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status)
     VALUES ('a.pdf', 'files/pdfs/a.pdf', 'exphash', 'success')`,
  ).run();
  const doc = db.prepare(`SELECT id FROM source_documents`).get() as { id: number };
  db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, '5111111111111111111', '5111111111111111111', 100, 1.6)`,
  ).run(doc.id);
  const order = db.prepare(`SELECT id FROM orders`).get() as { id: number };
  db.prepare(
    `INSERT INTO order_identifiers (order_id, type, original_value, normalized_value)
     VALUES (?, 'tracking_no', 'TRACKEXP001', 'TRACKEXP001')`,
  ).run(order.id);
  db.prepare(
    `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
      original_quantity, current_quantity, original_unit_price_rmb, original_line_total_rmb,
      reference_unit_cost_myr, short_name, short_name_status, source_type, active)
     VALUES (?, ?, 1, '测试商品A', '', '', 10, 10, 10, 100, 5, '测试A', 'completed', 'import', 1)`,
  ).run(order.id, doc.id);
  const p1 = db.prepare(`SELECT id FROM products ORDER BY id ASC LIMIT 1`).get() as { id: number };
  db.prepare(`UPDATE products SET selling_price_myr = 9.9 WHERE id = ?`).run(p1.id);
  db.prepare(
    `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
      original_quantity, current_quantity, original_unit_price_rmb, original_line_total_rmb,
      reference_unit_cost_myr, short_name, short_name_status, source_type, active)
     VALUES (?, ?, 2, '测试商品B', '', '', 10, 10, 10, 100, 3, '测试B', 'completed', 'import', 1)`,
  ).run(order.id, doc.id);
  const p2 = db.prepare(`SELECT id FROM products ORDER BY id DESC LIMIT 1`).get() as { id: number };
  db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('60978115', '测试批次')`).run();
  const shipment = db.prepare(`SELECT id FROM shipments`).get() as { id: number };
  db.prepare(
    `INSERT INTO shipment_tracking_items (shipment_id, tracking_original, tracking_normalized)
     VALUES (?, 'TRACKEXP001', 'TRACKEXP001')`,
  ).run(shipment.id);
  db.prepare(
    `INSERT INTO shipment_product_links (shipment_id, product_id, matched_order_id)
     VALUES (?, ?, ?)`,
  ).run(shipment.id, p1.id, order.id);
  db.prepare(
    `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, product_code, status)
     VALUES (?, ?, 10, 10, ?, ?)`,
  ).run(shipment.id, p1.id, confirmed ? '99001' : null, confirmed ? 'confirmed' : 'draft');
  return { shipmentId: shipment.id, shipmentNo: '60978115', productIds: [p1.id, p2.id] };
}

describe('export download workflow', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('uses windows-safe timestamp without colon', () => {
    expect(makeExportTimestamp()).not.toContain(':');
    expect(makeExportTimestamp()).toMatch(/^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_\d{3}$/);
  });

  it('generates excel and zip under exports directory', async () => {
    const { shipmentId, shipmentNo } = seedExportShipment();
    const result = await runExport(shipmentId, shipmentNo);
    expect(fs.existsSync(result.excelPath)).toBe(true);
    expect(fs.existsSync(result.zipPath)).toBe(true);
    expect(result.excelDownloadUrl).toContain('/api/export/download');
    const rel = path.relative(EXPORT_DIR, result.excelPath).replace(/\\/g, '/');
    expect(() => resolveExportDownloadPath(`exports/${rel}`)).not.toThrow();
  });

  it('blocks path traversal in download resolver', () => {
    expect(() => resolveExportDownloadPath('exports/../jc-local.db')).toThrow('非法下载路径');
  });
});

describe('product transformation workflow', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('global split hides parent and links children to matching shipment', () => {
    const { productIds, shipmentId } = seedExportShipment(false);
    const parentId = productIds[0];
    const childIds = splitProduct({
      parentProductId: parentId,
      scope: 'global_product_transformation',
      children: [
        { shortName: '子A', quantity: 5 },
        { shortName: '子B', quantity: 5 },
      ],
    });
    expect(childIds).toHaveLength(2);
    const db = getDb();
    const parent = db.prepare(`SELECT active, source_type FROM products WHERE id = ?`).get(parentId) as {
      active: number;
      source_type: string;
    };
    expect(parent.active).toBe(0);
    expect(parent.source_type).toBe('split_parent');
    const hidden = db
      .prepare(`SELECT is_hidden FROM receiving_records WHERE shipment_id = ? AND product_id = ?`)
      .get(shipmentId, parentId) as { is_hidden: number };
    expect(hidden.is_hidden).toBe(1);
    const childReceiving = db
      .prepare(`SELECT COUNT(*) as c FROM receiving_records WHERE shipment_id = ? AND product_id IN (?, ?)`)
      .get(shipmentId, childIds[0], childIds[1]) as { c: number };
    expect(childReceiving.c).toBe(2);
  });

  it('global bundle deducts component quantity and inherits tracking', () => {
    const { productIds, shipmentId } = seedExportShipment(false);
    const bundleId = createBundle({
      scope: 'global_product_transformation',
      shortName: '测试配套',
      components: [
        { productId: productIds[0], quantityPerBundle: 1 },
        { productId: productIds[1], quantityPerBundle: 1 },
      ],
    });
    const db = getDb();
    const compA = db.prepare(`SELECT current_quantity, active FROM products WHERE id = ?`).get(productIds[0]) as {
      current_quantity: number;
      active: number;
    };
    expect(compA.current_quantity).toBe(0);
    expect(compA.active).toBe(0);
    const inherited = db
      .prepare(`SELECT COUNT(*) as c FROM product_inherited_identifiers WHERE product_id = ?`)
      .get(bundleId) as { c: number };
    expect(inherited.c).toBeGreaterThan(0);
    const bundleLink = db
      .prepare(`SELECT COUNT(*) as c FROM shipment_product_links WHERE shipment_id = ? AND product_id = ?`)
      .get(shipmentId, bundleId) as { c: number };
    expect(bundleLink.c).toBe(1);
  });

  it('quantity update supports keep and spread modes', () => {
    const { productIds } = seedExportShipment();
    const keep = previewQuantityUpdate(productIds[1], 5, 'keep_unit_cost');
    expect(keep.afterUnitCostMyr).toBe(keep.beforeUnitCostMyr);
    const spread = applyQuantityUpdate({ productId: productIds[1], newQuantity: 5, costMode: 'spread_by_quantity' });
    expect(spread.afterQuantity).toBe(5);
    expect(spread.afterUnitCostMyr).toBe(6);
  });
});
