import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, runMigrations } from '@/lib/db';
import { resetTestDatabase } from '../helpers/db-reset';
import { setShipmentWorkflowStatus } from '@/lib/shipment-workflow';
import { PATCH as patchCompletedCode } from '@/app/api/receiving/[id]/product-code/route';

function seed() {
  const db = getDb();
  const doc = db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status)
     VALUES ('completed-code.pdf', 'files/pdfs/completed-code.pdf', 'completed-code', 'success')`,
  ).run();
  const documentId = Number(doc.lastInsertRowid);
  const order = db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, 'ORDER-CODE-1', 'ORDER-CODE-1', 10, 1.6)`,
  ).run(documentId);
  const orderId = Number(order.lastInsertRowid);
  const productIds = ['已完成商品', '重复编号商品'].map((name, index) => Number(db.prepare(
    `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_quantity,
      current_quantity, original_unit_price_rmb, original_line_total_rmb, source_type, active)
     VALUES (?, ?, ?, ?, 5, 5, 2, 10, 'import', 1)`,
  ).run(orderId, documentId, index + 1, name).lastInsertRowid));
  const shipmentA = Number(db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('CODE-A', '编号 A')`).run().lastInsertRowid);
  const shipmentB = Number(db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('CODE-B', '编号 B')`).run().lastInsertRowid);
  for (const shipmentId of [shipmentA, shipmentB]) {
    for (const productId of productIds) {
      db.prepare(`INSERT INTO shipment_product_links (shipment_id, product_id, matched_order_id) VALUES (?, ?, ?)`).run(shipmentId, productId, orderId);
    }
  }
  const receivingA = Number(db.prepare(
    `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, product_code, status, confirmed_at)
     VALUES (?, ?, 5, 4, 'ABC123', 'confirmed', '2026-07-01 00:00:00')`,
  ).run(shipmentA, productIds[0]).lastInsertRowid);
  db.prepare(
    `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, product_code, status)
     VALUES (?, ?, 5, 5, 'DUP123', 'confirmed')`,
  ).run(shipmentA, productIds[1]);
  db.prepare(
    `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, product_code, status)
     VALUES (?, ?, 5, 5, 'B-KEEP', 'confirmed')`,
  ).run(shipmentB, productIds[0]);
  setShipmentWorkflowStatus(shipmentA, 'completed', { force: true });
  return { shipmentA, shipmentB, productId: productIds[0], receivingA };
}

async function edit(receivingId: number, body: Record<string, unknown>) {
  return patchCompletedCode(new Request(`http://localhost/api/receiving/${receivingId}/product-code`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ id: String(receivingId) }) });
}

describe('completed receiving product-code edit API', () => {
  beforeEach(() => { resetTestDatabase(); runMigrations(); });

  it('changes only the code and records a completed-code audit event', async () => {
    const { shipmentA, productId, receivingA } = seed();
    const response = await edit(receivingA, { shipmentId: shipmentA, productId, newCode: 'XYZ456', expectedCurrentCode: 'ABC123' });
    expect(response.status).toBe(200);
    const row = getDb().prepare(
      `SELECT product_code, received_quantity, status, confirmed_at FROM receiving_records WHERE id = ?`,
    ).get(receivingA) as Record<string, unknown>;
    expect(row).toEqual({ product_code: 'XYZ456', received_quantity: 4, status: 'confirmed', confirmed_at: '2026-07-01 00:00:00' });
    expect(getDb().prepare(`SELECT COUNT(*) AS count FROM receiving_records WHERE shipment_id = ?`).get(shipmentA)).toEqual({ count: 2 });
    expect(getDb().prepare(`SELECT action FROM lightweight_audit_logs`).get()).toEqual({ action: 'completed_receiving_code_edit' });
  });

  it('blocks empty, duplicate, unchanged, and stale code updates without changing the record', async () => {
    const { shipmentA, productId, receivingA } = seed();
    for (const body of [
      { shipmentId: shipmentA, productId, newCode: ' ', expectedCurrentCode: 'ABC123' },
      { shipmentId: shipmentA, productId, newCode: 'DUP123', expectedCurrentCode: 'ABC123' },
      { shipmentId: shipmentA, productId, newCode: 'ABC123', expectedCurrentCode: 'ABC123' },
      { shipmentId: shipmentA, productId, newCode: 'XYZ456', expectedCurrentCode: 'OUTDATED' },
    ]) expect((await edit(receivingA, body)).status).toBeGreaterThanOrEqual(400);
    expect(getDb().prepare(`SELECT product_code FROM receiving_records WHERE id = ?`).get(receivingA)).toEqual({ product_code: 'ABC123' });
  });

  it('keeps product codes isolated between shipments and warns when exports exist', async () => {
    const { shipmentA, shipmentB, productId, receivingA } = seed();
    getDb().prepare(`INSERT INTO export_runs (shipment_id, item_count) VALUES (?, 1)`).run(shipmentA);
    const body = await (await edit(receivingA, { shipmentId: shipmentA, productId, newCode: 'NEW001', expectedCurrentCode: 'ABC123' })).json();
    expect(body.hasExportHistory).toBe(true);
    expect(body.message).toContain('重新导出');
    expect(getDb().prepare(
      `SELECT product_code FROM receiving_records WHERE shipment_id = ? AND product_id = ?`,
    ).get(shipmentB, productId)).toEqual({ product_code: 'B-KEEP' });
  });
});
