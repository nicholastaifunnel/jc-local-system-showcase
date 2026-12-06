import { ensureAppReady } from '@/lib/startup';

import { getDb } from '@/lib/db';

import {
  advanceAfterSavedCode,
  isValidReceivedQuantity,
  RECEIVED_QUANTITY_ERROR_MESSAGE,
} from '@/lib/receiving-ui';

import {
  COMPLETED_SHIPMENT_WRITE_ERROR,
  assertShipmentWritable,
} from '@/lib/shipment-workflow';

import { jsonError, jsonOk, parseId } from '@/lib/api-utils';



export const runtime = 'nodejs';



type RouteContext = { params: Promise<{ id: string }> };



export async function PATCH(request: Request, context: RouteContext) {

  ensureAppReady();

  const id = parseId((await context.params).id);

  if (!id) return jsonError('无效 ID', 400);



  const db = getDb();

  const existing = db

    .prepare(

      `SELECT rr.id, rr.product_id, rr.status, rr.shipment_id, rr.default_quantity, rr.received_quantity,

              rr.reference_unit_cost_myr, rr.product_code,
              EXISTS(SELECT 1 FROM shipment_manual_order_pull_products mp WHERE mp.shipment_id = rr.shipment_id AND mp.product_id = rr.product_id) AS is_manual_whole_order

       FROM receiving_records rr

       WHERE rr.id = ?`,

    )

    .get(id) as

    | {

        id: number;

        product_id: number;

        status: string;

        shipment_id: number;

        default_quantity: number;

        received_quantity: number;

        reference_unit_cost_myr: number | null;

        product_code: string | null;

        is_manual_whole_order: number;

      }

    | undefined;



  if (!existing) return jsonError('点货记录不存在', 404);

  try {
    assertShipmentWritable(existing.shipment_id);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message === COMPLETED_SHIPMENT_WRITE_ERROR) return jsonError(message, 409);
    return jsonError(message);
  }

  let parsedBody: unknown;
  try {
    parsedBody = await request.json();
  } catch {
    return jsonError('请求内容不是有效 JSON', 400);
  }
  if (parsedBody === null || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
    return jsonError('请求内容无效', 400);
  }

  const body = parsedBody as {

    receivedQuantity?: number;

    productCode?: string;

    status?: 'draft' | 'confirmed';

    notes?: string;

    referenceUnitCostMyr?: number | null;

  };
  const hasReceivedQuantity = Object.prototype.hasOwnProperty.call(body, 'receivedQuantity');
  if (hasReceivedQuantity && !isValidReceivedQuantity(body.receivedQuantity)) {
    return jsonError(RECEIVED_QUANTITY_ERROR_MESSAGE, 400);
  }

  const nextReceivedQuantity = hasReceivedQuantity
    ? body.receivedQuantity as number
    : existing.received_quantity;
  if (body.status === 'confirmed' && !isValidReceivedQuantity(nextReceivedQuantity)) {
    return jsonError(RECEIVED_QUANTITY_ERROR_MESSAGE, 400);
  }

  const requestedCode = typeof body.productCode === 'string'
    ? body.productCode.trim()
    : (existing.product_code?.trim() ?? '');
  if (body.status === 'confirmed' && existing.is_manual_whole_order && !requestedCode) {
    return jsonError('手动整单拉入商品未填写当前批次商品编号，不能确认。', 400);
  }



  const fields: string[] = [];

  const values: unknown[] = [];



  if (hasReceivedQuantity) {

    fields.push('received_quantity = ?');

    values.push(body.receivedQuantity);

  }



  if (typeof body.productCode === 'string') {

    fields.push('product_code = ?');

    values.push(body.productCode.trim());

  }

  if (typeof body.notes === 'string') {

    fields.push('notes = ?');

    values.push(body.notes);

  }

  if (body.referenceUnitCostMyr === null || typeof body.referenceUnitCostMyr === 'number') {

    fields.push('reference_unit_cost_myr = ?');

    values.push(body.referenceUnitCostMyr);

  }

  if (body.status === 'draft' || body.status === 'confirmed') {

    fields.push('status = ?');

    values.push(body.status);

    if (body.status === 'confirmed') {

      fields.push(`confirmed_at = datetime('now')`);

    }

  }



  if (fields.length === 0) return jsonError('无更新字段');



  fields.push(`updated_at = datetime('now')`);

  values.push(id);



  try {

    db.prepare(`UPDATE receiving_records SET ${fields.join(', ')} WHERE id = ?`).run(...values);

  } catch (err) {

    const msg = err instanceof Error ? err.message : String(err);

    if (msg.includes('UNIQUE')) return jsonError('商品编号重复');

    throw err;

  }

  if ((body.referenceUnitCostMyr === null || typeof body.referenceUnitCostMyr === 'number')
    && body.referenceUnitCostMyr !== existing.reference_unit_cost_myr) {
    db.prepare(`INSERT INTO lightweight_audit_logs (action, entity_type, entity_id, detail_json)
      VALUES ('manual_cost_edit', 'receiving_record', ?, ?)`).run(id, JSON.stringify({
      source: 'manual_cost_edit', receivingId: id, productId: existing.product_id, shipmentId: existing.shipment_id,
      oldCost: existing.reference_unit_cost_myr, newCost: body.referenceUnitCostMyr,
    }));
  }



  const savedCode =

    typeof body.productCode === 'string' ? body.productCode.trim() : (existing.product_code?.trim() ?? '');

  if (savedCode) {

    const usedRows = db

      .prepare(

        `SELECT product_code FROM receiving_records

         WHERE shipment_id = ? AND product_code IS NOT NULL AND product_code != ''`,

      )

      .all(existing.shipment_id) as Array<{ product_code: string }>;

    const usedCodes = usedRows.map((row) => row.product_code);

    const nextSuggestion = advanceAfterSavedCode(savedCode, usedCodes);

    db.prepare(`UPDATE shipments SET next_product_code = ? WHERE id = ?`).run(

      nextSuggestion,

      existing.shipment_id,

    );

  }



  const record = db

    .prepare(

      `SELECT rr.*, p.short_name, p.original_name

       FROM receiving_records rr

       JOIN products p ON p.id = rr.product_id

       WHERE rr.id = ?`,

    )

    .get(id);



  return jsonOk(record);

}

