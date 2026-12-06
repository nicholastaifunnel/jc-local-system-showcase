import { beforeEach, describe, expect, it } from 'vitest';
import { GET as getReceiving } from '@/app/api/receiving/route';
import { getExportPreview } from '@/lib/export';
import { getDb, runMigrations } from '@/lib/db';
import { createBundle } from '@/lib/product-transformation';
import { cancelTransformation } from '@/lib/transformation-cancel';
import { resetTestDatabase } from '../helpers/db-reset';

function seedShipmentComponents(quantity = 15, count = 5) {
  const db = getDb();
  const documentId = Number(
    db.prepare(`INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status) VALUES ('receiving-bundle.pdf', 'files/pdfs/receiving-bundle.pdf', 'receiving-bundle-hash', 'success')`).run().lastInsertRowid,
  );
  const orderId = Number(
    db.prepare(`INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot) VALUES (?, 'RECEIVING-BUNDLE', 'RECEIVING-BUNDLE', 100, 1.6)`).run(documentId).lastInsertRowid,
  );
  const shipmentId = Number(
    db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('RB-001', '配套测试批次')`).run().lastInsertRowid,
  );
  const productIds = Array.from({ length: count }, (_, index) => {
    const productId = Number(
      db.prepare(
        `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_quantity, current_quantity,
          original_unit_price_rmb, original_line_total_rmb, short_name, short_name_status, reference_unit_cost_myr, source_type, active)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, 'completed', 1, 'import', 1)`,
      ).run(orderId, documentId, index + 1, `组件${index + 1}`, quantity, quantity, quantity, `组件${index + 1}`).lastInsertRowid,
    );
    db.prepare(`INSERT INTO shipment_product_links (shipment_id, product_id) VALUES (?, ?)`).run(shipmentId, productId);
    db.prepare(`INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, status) VALUES (?, ?, ?, ?, 'draft')`)
      .run(shipmentId, productId, quantity, quantity);
    return productId;
  });
  return { shipmentId, productIds };
}

function bundle(shipmentId: number, productIds: number[], bundleQuantity: number) {
  return createBundle({
    scope: 'shipment_scoped_transformation',
    shipmentId,
    shortName: '测试配套',
    bundleQuantity,
    components: productIds.map((productId) => ({ productId, quantityPerBundle: 1 })),
  });
}

describe('shipment-scoped bundle receiving visibility', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('hides fully consumed components from receiving and export while keeping the bundle', async () => {
    const { shipmentId, productIds } = seedShipmentComponents();
    const bundleId = bundle(shipmentId, productIds, 15);
    const db = getDb();

    expect(db.prepare(`SELECT current_quantity, active FROM products WHERE id = ?`).get(productIds[0]))
      .toEqual({ current_quantity: 0, active: 0 });
    expect(db.prepare(`SELECT COUNT(*) AS count FROM receiving_records WHERE shipment_id = ? AND product_id IN (${productIds.map(() => '?').join(',')}) AND is_hidden = 1`)
      .get(shipmentId, ...productIds)).toEqual({ count: 5 });

    const response = await getReceiving(new Request(`http://localhost/api/receiving?shipmentId=${shipmentId}`));
    const body = await response.json();
    expect(body.items.map((item: { productId: number }) => item.productId)).toEqual([bundleId]);

    db.prepare(`UPDATE receiving_records SET product_code = 'BUNDLE-1', status = 'confirmed' WHERE shipment_id = ? AND product_id = ?`)
      .run(shipmentId, bundleId);
    expect(getExportPreview(shipmentId).items.map((item) => item.productId)).toEqual([bundleId]);
  });

  it('rejects a partial shipment bundle', async () => {
    const { shipmentId, productIds } = seedShipmentComponents();
    expect(() => bundle(shipmentId, productIds, 10)).toThrow('全部可用数量');
  });

  it('blocks components that already have a code, confirmation, or adjusted receipt quantity', () => {
    const { shipmentId, productIds } = seedShipmentComponents(15, 2);
    const db = getDb();
    db.prepare(`UPDATE receiving_records SET product_code = 'LOCKED' WHERE shipment_id = ? AND product_id = ?`).run(shipmentId, productIds[0]);
    expect(() => bundle(shipmentId, productIds, 1)).toThrow('已有编号');

    db.prepare(`UPDATE receiving_records SET product_code = NULL, status = 'confirmed' WHERE shipment_id = ? AND product_id = ?`).run(shipmentId, productIds[0]);
    expect(() => bundle(shipmentId, productIds, 1)).toThrow('已确认');

    db.prepare(`UPDATE receiving_records SET status = 'draft', received_quantity = 14, quantity_mode = 'keep_unit_cost' WHERE shipment_id = ? AND product_id = ?`).run(shipmentId, productIds[0]);
    expect(() => bundle(shipmentId, productIds, 1)).toThrow('已调整收到数量');
  });

  it('is idempotent and does not affect the same products in another shipment', () => {
    const { shipmentId, productIds } = seedShipmentComponents(15, 2);
    const db = getDb();
    const otherShipmentId = Number(db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('RB-002', '其他批次')`).run().lastInsertRowid);
    for (const productId of productIds) {
      db.prepare(`INSERT INTO shipment_product_links (shipment_id, product_id) VALUES (?, ?)`).run(otherShipmentId, productId);
      db.prepare(`INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, status) VALUES (?, ?, 15, 15, 'draft')`)
        .run(otherShipmentId, productId);
    }
    const input = {
      scope: 'shipment_scoped_transformation' as const,
      shipmentId,
      bundleQuantity: 15,
      requestId: 'same-submission',
      components: productIds.map((productId) => ({ productId, quantityPerBundle: 1 })),
    };
    const first = createBundle(input);
    expect(createBundle(input)).toBe(first);
    expect(db.prepare(`SELECT COUNT(*) AS count FROM products WHERE source_type = 'bundle'`).get()).toEqual({ count: 1 });
    expect(db.prepare(`SELECT is_hidden FROM receiving_records WHERE shipment_id = ? AND product_id = ?`)
      .get(otherShipmentId, productIds[0])).toEqual({ is_hidden: 1 });
  });

  it('restores the shipment quantities and removes the bundle receiving row when cancelled', async () => {
    const { shipmentId, productIds } = seedShipmentComponents(15, 2);
    const bundleId = bundle(shipmentId, productIds, 15);
    cancelTransformation({ productId: bundleId, scope: 'shipment_scoped_transformation', shipmentId });
    const db = getDb();
    expect(db.prepare(`SELECT default_quantity, received_quantity, is_hidden FROM receiving_records WHERE shipment_id = ? AND product_id = ?`)
      .get(shipmentId, productIds[0])).toEqual({ default_quantity: 15, received_quantity: 15, is_hidden: 0 });
    expect(db.prepare(`SELECT COUNT(*) AS count FROM receiving_records WHERE shipment_id = ? AND product_id = ?`).get(shipmentId, bundleId))
      .toEqual({ count: 0 });
    const body = await (await getReceiving(new Request(`http://localhost/api/receiving?shipmentId=${shipmentId}`))).json();
    expect(body.items.map((item: { productId: number }) => item.productId)).toEqual(productIds);
  });
});
