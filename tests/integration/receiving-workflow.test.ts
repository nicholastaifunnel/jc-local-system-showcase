import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, runMigrations } from '@/lib/db';
import { resetTestDatabase } from '../helpers/db-reset';
import { GET as getReceiving } from '@/app/api/receiving/route';
import { PATCH as patchReceiving } from '@/app/api/receiving/[id]/route';

function seedReceivingWorkflow() {
  const db = getDb();
  db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status)
     VALUES ('a.pdf', 'files/pdfs/a.pdf', 'recvhash', 'success')`,
  ).run();
  const doc = db.prepare(`SELECT id FROM source_documents`).get() as { id: number };
  db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, '5111111111111111111', '5111111111111111111', 10, 1.6)`,
  ).run(doc.id);
  const order = db.prepare(`SELECT id FROM orders`).get() as { id: number };
  db.prepare(
    `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
      original_quantity, current_quantity, original_unit_price_rmb, original_line_total_rmb,
      reference_unit_cost_myr, short_name_status, source_type, active)
     VALUES (?, ?, 1, '收纳包', '蓝色', '1个', 20, 20, 5, 100, 2.5, 'manual', 'imported', 1)`,
  ).run(order.id, doc.id);
  const product = db.prepare(`SELECT id FROM products ORDER BY id ASC LIMIT 1`).get() as { id: number };
  db.prepare(`INSERT INTO shipments (shipment_no, display_name, next_product_code) VALUES ('60978115', '第一批', '8899')`)
    .run();
  const shipment = db.prepare(`SELECT id FROM shipments`).get() as { id: number };
  db.prepare(
    `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, product_code, status)
     VALUES (?, ?, 20, 20, '8898', 'confirmed')`,
  ).run(shipment.id, product.id);
  db.prepare(
    `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
      original_quantity, current_quantity, original_unit_price_rmb, original_line_total_rmb,
      reference_unit_cost_myr, short_name, short_name_status, source_type, active)
     VALUES (?, ?, 2, '水杯', '红色', '500ml', 20, 20, 3, 60, 1.5, '便携水杯', 'manual', 'imported', 1)`,
  ).run(order.id, doc.id);
  const product2 = db.prepare(`SELECT id FROM products ORDER BY id DESC LIMIT 1`).get() as { id: number };
  const receiving2 = db
    .prepare(
      `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, reference_unit_cost_myr, status)
       VALUES (?, ?, 20, 20, 1.5, 'draft')`,
    )
    .run(shipment.id, product2.id);
  return { shipmentId: shipment.id, secondReceivingId: Number(receiving2.lastInsertRowid) };
}

describe('receiving API workflow', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('returns suggested next code from shipment without re-matching', async () => {
    const { shipmentId } = seedReceivingWorkflow();
    const res = await getReceiving(new Request(`http://localhost/api/receiving?shipmentId=${shipmentId}`));
    const body = await res.json();

    expect(body.suggestedCode).toBe('8899');
    expect(body.items).toHaveLength(2);
    expect(body.items[0].productCode).toBe('8898');
    expect(body.items[1].productCode).toBeNull();
  });

  it('updates next_product_code after save and keeps draft status', async () => {
    const { shipmentId, secondReceivingId } = seedReceivingWorkflow();
    const res = await patchReceiving(
      new Request(`http://localhost/api/receiving/${secondReceivingId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productCode: '8899',
          receivedQuantity: 20,
          status: 'draft',
        }),
      }),
      { params: Promise.resolve({ id: String(secondReceivingId) }) },
    );
    const body = await res.json();
    expect(body.error).toBeUndefined();

    const db = getDb();
    const shipment = db
      .prepare(`SELECT next_product_code FROM shipments WHERE id = ?`)
      .get(shipmentId) as { next_product_code: string };
    expect(shipment.next_product_code).toBe('8900');

    const row = db
      .prepare(`SELECT status, product_code FROM receiving_records WHERE id = ?`)
      .get(secondReceivingId) as { status: string; product_code: string };
    expect(row.status).toBe('draft');
    expect(row.product_code).toBe('8899');
  });

  it('ignores a legacy recalculation mode while saving the quantity', async () => {
    const { secondReceivingId } = seedReceivingWorkflow();
    const res = await patchReceiving(
      new Request(`http://localhost/api/receiving/${secondReceivingId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productCode: '8899',
          receivedQuantity: 15,
          status: 'draft',
          quantityMode: 'recalculate_unit_cost',
        }),
      }),
      { params: Promise.resolve({ id: String(secondReceivingId) }) },
    );
    expect((await res.json()).error).toBeUndefined();

    const db = getDb();
    const row = db
      .prepare(`SELECT quantity_mode, received_quantity, reference_unit_cost_myr FROM receiving_records WHERE id = ?`)
      .get(secondReceivingId) as {
      quantity_mode: string;
      received_quantity: number;
      reference_unit_cost_myr: number;
    };
    expect(row.quantity_mode).toBeNull();
    expect(row.received_quantity).toBe(15);
    expect(row.reference_unit_cost_myr).toBe(1.5);
  });
});
