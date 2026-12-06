import { beforeEach, describe, expect, it } from 'vitest';
import { PATCH as patchReceiving } from '@/app/api/receiving/[id]/route';
import { POST as unconfirmReceiving } from '@/app/api/receiving/[id]/unconfirm/route';
import { getDb, runMigrations } from '@/lib/db';
import { getExportPreview } from '@/lib/export';
import { RECEIVED_QUANTITY_ERROR_MESSAGE } from '@/lib/receiving-ui';
import { resetTestDatabase } from '../helpers/db-reset';

function seedReceiving() {
  const db = getDb();
  const documentId = Number(db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status)
     VALUES ('quantity-validation.pdf', 'files/pdfs/quantity-validation.pdf', ?, 'success')`,
  ).run(`quantity-${Date.now()}-${Math.random()}`).lastInsertRowid);
  const orderId = Number(db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized,
      original_total_rmb, exchange_rate_snapshot)
     VALUES (?, 'QUANTITY-ORDER', 'QUANTITY-ORDER', 20, 1.6)`,
  ).run(documentId).lastInsertRowid);
  const productId = Number(db.prepare(
    `INSERT INTO products (order_id, document_id, pdf_item_index, original_name,
      original_quantity, current_quantity, original_unit_price_rmb, original_line_total_rmb,
      short_name, short_name_status, reference_unit_cost_myr, source_type, active)
     VALUES (?, ?, 1, '数量验证商品', 10, 10, 2, 20, '数量验证', 'completed', 1.72, 'import', 1)`,
  ).run(orderId, documentId).lastInsertRowid);
  const shipmentId = Number(db.prepare(
    `INSERT INTO shipments (shipment_no, display_name, next_product_code, workflow_status)
     VALUES ('QUANTITY-SHIP', '数量验证', '7001', 'in_progress')`,
  ).run().lastInsertRowid);
  db.prepare(
    `INSERT INTO shipment_product_links (shipment_id, product_id, matched_order_id,
      is_manually_hidden, restock_status) VALUES (?, ?, ?, 0, 'none')`,
  ).run(shipmentId, productId, orderId);
  const receivingId = Number(db.prepare(
    `INSERT INTO receiving_records (shipment_id, product_id, default_quantity,
      received_quantity, reference_unit_cost_myr, product_code, status)
     VALUES (?, ?, 10, 10, 1.72, NULL, 'draft')`,
  ).run(shipmentId, productId).lastInsertRowid);
  return { receivingId, shipmentId, productId };
}

function patch(receivingId: number, body: unknown): Promise<Response> {
  const request = new Request(`http://localhost/api/receiving/${receivingId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return patchReceiving(request, { params: Promise.resolve({ id: String(receivingId) }) });
}

function patchWithJsonResult(receivingId: number, body: unknown): Promise<Response> {
  const request = { json: async () => body } as Request;
  return patchReceiving(request, { params: Promise.resolve({ id: String(receivingId) }) });
}

function businessSnapshot(receivingId: number, shipmentId: number) {
  const db = getDb();
  return {
    receiving: db.prepare(`SELECT * FROM receiving_records WHERE id = ?`).get(receivingId),
    shipment: db.prepare(`SELECT * FROM shipments WHERE id = ?`).get(shipmentId),
    audits: db.prepare(`SELECT * FROM lightweight_audit_logs ORDER BY id`).all(),
  };
}

describe('receiving quantity validation', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it.each([
    ['negative integer', -1],
    ['negative decimal', -0.5],
    ['numeric string', '8'],
    ['empty string', ''],
    ['null', null],
    ['boolean', true],
    ['array', [8]],
    ['object', { value: 8 }],
  ])('rejects %s before all business writes', async (_label, receivedQuantity) => {
    const { receivingId, shipmentId } = seedReceiving();
    const before = businessSnapshot(receivingId, shipmentId);
    const response = await patch(receivingId, {
      receivedQuantity,
      productCode: '7001',
      referenceUnitCostMyr: 9.99,
      status: 'confirmed',
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: RECEIVED_QUANTITY_ERROR_MESSAGE });
    expect(businessSnapshot(receivingId, shipmentId)).toEqual(before);
  });

  it.each([
    ['NaN', Number.NaN],
    ['positive Infinity', Number.POSITIVE_INFINITY],
    ['negative Infinity', Number.NEGATIVE_INFINITY],
  ])('rejects a synthetic %s number before all business writes', async (_label, receivedQuantity) => {
    const { receivingId, shipmentId } = seedReceiving();
    const before = businessSnapshot(receivingId, shipmentId);
    const response = await patchWithJsonResult(receivingId, {
      receivedQuantity,
      productCode: '7001',
      status: 'confirmed',
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: RECEIVED_QUANTITY_ERROR_MESSAGE });
    expect(businessSnapshot(receivingId, shipmentId)).toEqual(before);
  });

  it('rejects JSON numeric overflow before all business writes', async () => {
    const { receivingId, shipmentId } = seedReceiving();
    const before = businessSnapshot(receivingId, shipmentId);
    const request = new Request(`http://localhost/api/receiving/${receivingId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: '{"receivedQuantity":1e309,"productCode":"7001","status":"confirmed"}',
    });
    const response = await patchReceiving(request, { params: Promise.resolve({ id: String(receivingId) }) });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: RECEIVED_QUANTITY_ERROR_MESSAGE });
    expect(businessSnapshot(receivingId, shipmentId)).toEqual(before);
  });

  it('rejects malformed JSON and non-object request bodies without writes', async () => {
    const { receivingId, shipmentId } = seedReceiving();
    const before = businessSnapshot(receivingId, shipmentId);
    const malformed = await patchReceiving(new Request(`http://localhost/api/receiving/${receivingId}`, {
      method: 'PATCH', body: '{', headers: { 'Content-Type': 'application/json' },
    }), { params: Promise.resolve({ id: String(receivingId) }) });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ error: '请求内容不是有效 JSON' });
    expect(businessSnapshot(receivingId, shipmentId)).toEqual(before);

    for (const body of [null, [], true]) {
      const response = await patchWithJsonResult(receivingId, body);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: '请求内容无效' });
      expect(businessSnapshot(receivingId, shipmentId)).toEqual(before);
    }
  });

  it.each([
    ['zero', 0],
    ['positive decimal', 0.25],
    ['over-receiving', 12.5],
  ])('accepts %s without rounding or clamping', async (_label, receivedQuantity) => {
    const { receivingId } = seedReceiving();
    const response = await patch(receivingId, { receivedQuantity, status: 'draft' });
    expect(response.status).toBe(200);
    expect(getDb().prepare(
      `SELECT received_quantity, status, reference_unit_cost_myr FROM receiving_records WHERE id = ?`,
    ).get(receivingId)).toEqual({
      received_quantity: receivedQuantity,
      status: 'draft',
      reference_unit_cost_myr: 1.72,
    });
  });

  it('supports draft save followed by confirmation with the validated final quantity', async () => {
    const { receivingId } = seedReceiving();
    expect((await patch(receivingId, { receivedQuantity: 7.5, productCode: '7001', status: 'draft' })).status).toBe(200);
    expect((await patch(receivingId, { status: 'confirmed' })).status).toBe(200);
    expect(getDb().prepare(
      `SELECT received_quantity, product_code, status FROM receiving_records WHERE id = ?`,
    ).get(receivingId)).toEqual({ received_quantity: 7.5, product_code: '7001', status: 'confirmed' });
  });

  it('blocks confirm-only when the stored quantity is invalid, then permits a corrected confirmation', async () => {
    const { receivingId, shipmentId } = seedReceiving();
    const db = getDb();
    db.prepare(`UPDATE receiving_records SET received_quantity = -2 WHERE id = ?`).run(receivingId);
    const before = businessSnapshot(receivingId, shipmentId);
    const rejected = await patch(receivingId, { productCode: '7001', status: 'confirmed' });
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ error: RECEIVED_QUANTITY_ERROR_MESSAGE });
    expect(businessSnapshot(receivingId, shipmentId)).toEqual(before);

    const corrected = await patch(receivingId, { receivedQuantity: 6, productCode: '7001', status: 'confirmed' });
    expect(corrected.status).toBe(200);
    expect(db.prepare(`SELECT received_quantity, status FROM receiving_records WHERE id = ?`).get(receivingId))
      .toEqual({ received_quantity: 6, status: 'confirmed' });
  });

  it('allows unconfirm followed by a valid confirmation and preserves its audit trail', async () => {
    const { receivingId } = seedReceiving();
    expect((await patch(receivingId, { receivedQuantity: 8, productCode: '7001', status: 'confirmed' })).status).toBe(200);
    const unconfirmed = await unconfirmReceiving(
      new Request(`http://localhost/api/receiving/${receivingId}/unconfirm`, { method: 'POST' }),
      { params: Promise.resolve({ id: String(receivingId) }) },
    );
    expect(unconfirmed.status).toBe(200);
    expect((await patch(receivingId, { receivedQuantity: 8.5, status: 'confirmed' })).status).toBe(200);
    expect(getDb().prepare(`SELECT received_quantity, status FROM receiving_records WHERE id = ?`).get(receivingId))
      .toEqual({ received_quantity: 8.5, status: 'confirmed' });
    expect(getDb().prepare(
      `SELECT COUNT(*) AS count FROM lightweight_audit_logs WHERE action = 'receiving_unconfirmed'`,
    ).get()).toEqual({ count: 1 });
  });

  it('prevents a negative new Formal Export row while preserving eligible preview behavior', async () => {
    const { receivingId, shipmentId } = seedReceiving();
    const rejected = await patch(receivingId, { receivedQuantity: -1, productCode: '7001', status: 'confirmed' });
    expect(rejected.status).toBe(400);
    expect(getExportPreview(shipmentId).items).toHaveLength(0);

    expect((await patch(receivingId, { receivedQuantity: 12.25, productCode: '7001', status: 'confirmed' })).status).toBe(200);
    expect(getExportPreview(shipmentId).items).toMatchObject([{ productId: expect.any(Number), quantity: 12.25 }]);
  });

  it('still permits updates that omit quantity when the draft stored quantity is valid', async () => {
    const { receivingId } = seedReceiving();
    const response = await patch(receivingId, { notes: '数量未改' });
    expect(response.status).toBe(200);
    expect(getDb().prepare(`SELECT received_quantity, notes FROM receiving_records WHERE id = ?`).get(receivingId))
      .toEqual({ received_quantity: 10, notes: '数量未改' });
  });
});
