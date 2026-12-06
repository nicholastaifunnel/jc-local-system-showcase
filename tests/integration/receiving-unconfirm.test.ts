import { beforeEach, describe, expect, it } from 'vitest';
import { POST as unconfirmReceiving } from '@/app/api/receiving/[id]/unconfirm/route';
import { getDb, runMigrations } from '@/lib/db';
import { getExportPreview } from '@/lib/export';
import { countReceivingByStatus } from '@/lib/receiving-ui';
import { resetTestDatabase } from '../helpers/db-reset';

function seed(options?: { status?: 'draft' | 'confirmed'; completed?: boolean }) {
  const db = getDb();
  const documentId = Number(db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status)
     VALUES ('unconfirm.pdf', 'files/pdfs/unconfirm.pdf', ?, 'success')`,
  ).run(`unconfirm-${Date.now()}-${Math.random()}`).lastInsertRowid);
  const orderId = Number(db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized,
      original_total_rmb, exchange_rate_snapshot)
     VALUES (?, 'UNCONFIRM-ORDER', 'UNCONFIRM-ORDER', 48, 1.6)`,
  ).run(documentId).lastInsertRowid);
  const productId = Number(db.prepare(
    `INSERT INTO products (order_id, document_id, pdf_item_index, original_name,
      original_color, original_spec, original_quantity, current_quantity,
      original_unit_price_rmb, original_line_total_rmb, short_name, short_name_status,
      reference_unit_cost_myr, selling_price_myr, source_type, active, notes)
     VALUES (?, ?, 1, '取消点货测试商品', '蓝色', '24件', 24, 18,
      2, 48, '测试商品', 'completed', 1.72, 5.9, 'import', 1, 'product-note')`,
  ).run(orderId, documentId).lastInsertRowid);
  const shipmentId = Number(db.prepare(
    `INSERT INTO shipments (shipment_no, display_name, next_product_code, workflow_status)
     VALUES ('UNCONFIRM-SHIP', '取消点货测试', 'BC', ?)`,
  ).run(options?.completed ? 'completed' : 'in_progress').lastInsertRowid);
  db.prepare(
    `INSERT INTO shipment_product_links (shipment_id, product_id, matched_order_id,
      is_manually_hidden, restock_status)
     VALUES (?, ?, ?, 0, 'none')`,
  ).run(shipmentId, productId, orderId);
  const status = options?.status ?? 'confirmed';
  const receivingId = Number(db.prepare(
    `INSERT INTO receiving_records (shipment_id, product_id, default_quantity,
      received_quantity, quantity_mode, reference_unit_cost_myr, product_code,
      status, notes, confirmed_at)
     VALUES (?, ?, 24, 18, 'keep_unit_cost', 1.72, 'BB', ?, 'receiving-note', ?)`,
  ).run(shipmentId, productId, status, status === 'confirmed' ? '2026-08-13 04:05:06' : null).lastInsertRowid);
  const secondProductId = Number(db.prepare(
    `INSERT INTO products (order_id, document_id, pdf_item_index, original_name,
      original_quantity, current_quantity, original_unit_price_rmb,
      original_line_total_rmb, short_name_status, source_type, active)
     VALUES (?, ?, 2, '另一商品', 1, 1, 1, 1, 'completed', 'import', 1)`,
  ).run(orderId, documentId).lastInsertRowid);
  db.prepare(
    `INSERT INTO shipment_product_links (shipment_id, product_id, matched_order_id,
      is_manually_hidden, restock_status) VALUES (?, ?, ?, 0, 'none')`,
  ).run(shipmentId, secondProductId, orderId);
  db.prepare(
    `INSERT INTO receiving_records (shipment_id, product_id, default_quantity,
      received_quantity, status) VALUES (?, ?, 1, 1, 'draft')`,
  ).run(shipmentId, secondProductId);
  return { receivingId, shipmentId, productId };
}

async function postUnconfirm(receivingId: number) {
  return unconfirmReceiving(
    new Request(`http://localhost/api/receiving/${receivingId}/unconfirm`, { method: 'POST' }),
    { params: Promise.resolve({ id: String(receivingId) }) },
  );
}

describe('receiving unconfirm API', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('returns confirmed to draft while preserving receiving and product business data', async () => {
    const { receivingId, productId } = seed();
    const db = getDb();
    const productBefore = db.prepare(
      `SELECT current_quantity, active, source_type, selling_price_myr, notes
       FROM products WHERE id = ?`,
    ).get(productId);

    const response = await postUnconfirm(receivingId);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ ok: true, message: '已取消点货', record: { id: receivingId, status: 'draft', confirmed_at: null } });

    const record = db.prepare(
      `SELECT status, confirmed_at, default_quantity, received_quantity, quantity_mode,
              reference_unit_cost_myr, product_code, notes
       FROM receiving_records WHERE id = ?`,
    ).get(receivingId);
    expect(record).toEqual({
      status: 'draft',
      confirmed_at: null,
      default_quantity: 24,
      received_quantity: 18,
      quantity_mode: 'keep_unit_cost',
      reference_unit_cost_myr: 1.72,
      product_code: 'BB',
      notes: 'receiving-note',
    });
    expect(db.prepare(
      `SELECT current_quantity, active, source_type, selling_price_myr, notes
       FROM products WHERE id = ?`,
    ).get(productId)).toEqual(productBefore);
    expect(db.prepare(`SELECT next_product_code FROM shipments`).get()).toEqual({ next_product_code: 'BC' });
  });

  it('rejects a draft without writing or adding an audit row', async () => {
    const { receivingId } = seed({ status: 'draft' });
    const db = getDb();
    const before = db.prepare(`SELECT * FROM receiving_records WHERE id = ?`).get(receivingId);
    const response = await postUnconfirm(receivingId);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: '该商品目前不是已点货状态，无需取消' });
    expect(db.prepare(`SELECT * FROM receiving_records WHERE id = ?`).get(receivingId)).toEqual(before);
    expect(db.prepare(
      `SELECT COUNT(*) AS count FROM lightweight_audit_logs WHERE action = 'receiving_unconfirmed'`,
    ).get()).toEqual({ count: 0 });
  });

  it('keeps completed shipments read-only', async () => {
    const { receivingId } = seed({ completed: true });
    const response = await postUnconfirm(receivingId);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: '海运批次已完成，请先重新开启' });
    expect(getDb().prepare(
      `SELECT status, confirmed_at FROM receiving_records WHERE id = ?`,
    ).get(receivingId)).toEqual({ status: 'confirmed', confirmed_at: '2026-08-13 04:05:06' });
  });

  it('writes the required audit evidence in the same transaction', async () => {
    const { receivingId, shipmentId, productId } = seed();
    expect((await postUnconfirm(receivingId)).status).toBe(200);
    const audit = getDb().prepare(
      `SELECT action, entity_type, entity_id, detail_json
       FROM lightweight_audit_logs WHERE action = 'receiving_unconfirmed'`,
    ).get() as { action: string; entity_type: string; entity_id: number; detail_json: string };
    expect(audit).toMatchObject({ action: 'receiving_unconfirmed', entity_type: 'receiving_record', entity_id: receivingId });
    expect(JSON.parse(audit.detail_json)).toEqual({
      receivingId,
      shipmentId,
      productId,
      previousStatus: 'confirmed',
      newStatus: 'draft',
      previousConfirmedAt: '2026-08-13 04:05:06',
      receivedQuantity: 18,
    });
  });

  it('rolls back the status change when the audit insert fails', async () => {
    const { receivingId } = seed();
    const db = getDb();
    db.exec(
      `CREATE TRIGGER fail_receiving_unconfirm_audit
       BEFORE INSERT ON lightweight_audit_logs
       WHEN NEW.action = 'receiving_unconfirmed'
       BEGIN SELECT RAISE(ABORT, 'forced audit failure'); END`,
    );
    const response = await postUnconfirm(receivingId);
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: '取消点货失败' });
    expect(db.prepare(
      `SELECT status, confirmed_at FROM receiving_records WHERE id = ?`,
    ).get(receivingId)).toEqual({ status: 'confirmed', confirmed_at: '2026-08-13 04:05:06' });
  });

  it('refreshes status counts and excludes only future previews without changing export history', async () => {
    const { receivingId, shipmentId, productId } = seed();
    const db = getDb();
    const exportRunId = Number(db.prepare(
      `INSERT INTO export_runs (shipment_id, item_count, excel_path, zip_path, summary_json)
       VALUES (?, 1, 'exports/history.xlsx', 'exports/history.zip', '{"historical":true}')`,
    ).run(shipmentId).lastInsertRowid);
    db.prepare(
      `INSERT INTO export_items (export_run_id, product_id, product_code, short_name,
        quantity, unit_cost_myr, has_image, snapshot_json)
       VALUES (?, ?, 'BB', '测试商品', 18, 1.72, 0, '{"historical":true}')`,
    ).run(exportRunId, productId);
    const historyBefore = db.prepare(`SELECT * FROM export_items WHERE export_run_id = ?`).all(exportRunId);
    expect(getExportPreview(shipmentId).items.map((item) => item.productId)).toContain(productId);

    const beforeItems = db.prepare(
      `SELECT status FROM receiving_records WHERE shipment_id = ? ORDER BY id`,
    ).all(shipmentId) as Array<{ status: string }>;
    expect(countReceivingByStatus(beforeItems)).toEqual({ pending: 1, confirmed: 1, all: 2, hidden: 0 });
    expect((await postUnconfirm(receivingId)).status).toBe(200);
    const afterItems = db.prepare(
      `SELECT status FROM receiving_records WHERE shipment_id = ? ORDER BY id`,
    ).all(shipmentId) as Array<{ status: string }>;
    expect(countReceivingByStatus(afterItems)).toEqual({ pending: 2, confirmed: 0, all: 2, hidden: 0 });
    expect(getExportPreview(shipmentId).items.map((item) => item.productId)).not.toContain(productId);
    expect(db.prepare(`SELECT * FROM export_items WHERE export_run_id = ?`).all(exportRunId)).toEqual(historyBefore);
    expect(db.prepare(`SELECT COUNT(*) AS count FROM export_runs`).get()).toEqual({ count: 1 });
  });
});
