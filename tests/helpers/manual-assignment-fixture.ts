import { getDb } from '@/lib/db';

export function seedManualAssignment() {
  const db = getDb();
  const documentId = Number(db.prepare(`INSERT INTO source_documents
    (original_filename, stored_path, sha256, parse_status) VALUES ('assignment-fixture.pdf', 'fixture.pdf', ?, 'success')`)
    .run(`assignment-${crypto.randomUUID()}`).lastInsertRowid);
  const orderId = Number(db.prepare(`INSERT INTO orders (document_id, order_no_original, order_no_normalized)
    VALUES (?, '5990000000000000001', '5990000000000000001')`).run(documentId).lastInsertRowid);
  const productIds = ['A', 'B', 'C'].map((name, index) => Number(db.prepare(`INSERT INTO products
    (order_id, document_id, pdf_item_index, original_name, short_name, original_quantity,
     current_quantity, reference_unit_cost_myr, source_type)
    VALUES (?, ?, ?, ?, ?, 10, 10, 1.72, 'import')`).run(orderId, documentId, index + 1, name, name).lastInsertRowid));
  const shipmentIds = ['S1', 'S2', 'DONE'].map((name, index) => Number(db.prepare(`INSERT INTO shipments
    (shipment_no, display_name, workflow_status, imported_at) VALUES (?, ?, ?, ?)`)
    .run(`${name}-${documentId}`, name, index === 2 ? 'completed' : 'in_progress', `2026-09-${10 + index}`).lastInsertRowid));
  return { db, documentId, orderId, productIds, productId: productIds[0], shipmentIds, shipmentId: shipmentIds[0] };
}

export function assignmentImmutableSnapshot() {
  const db = getDb();
  return Object.fromEntries(['products', 'orders', 'product_source_logistics', 'order_identifiers',
    'product_inherited_identifiers', 'product_source_orders', 'shipment_tracking_items', 'product_images']
    .map(table => [table, db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()]));
}
