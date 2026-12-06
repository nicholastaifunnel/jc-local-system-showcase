import type Database from 'better-sqlite3';
import { activeProductShapePredicate } from './active-product-shape';
import { getDb } from './db';
import { COMPLETED_SHIPMENT_WRITE_ERROR } from './shipment-workflow';

export type ReceivingVisibilityAction = 'hide' | 'unhide';

export interface ReceivingVisibilityItemResult {
  receivingId: number;
  productId: number | null;
  shortName: string | null;
  productCode: string | null;
  receivingStatus: string | null;
  reason: string;
}

export interface ReceivingVisibilityResult {
  shipmentId: number;
  action: ReceivingVisibilityAction;
  succeeded: ReceivingVisibilityItemResult[];
  skipped: ReceivingVisibilityItemResult[];
  failed: ReceivingVisibilityItemResult[];
}

interface VisibilityCandidate {
  receiving_id: number;
  receiving_shipment_id: number;
  product_id: number;
  product_code: string | null;
  receiving_status: string;
  transformation_hidden: number;
  short_name: string;
  original_name: string;
  effective_shape: number;
  link_id: number | null;
  is_manually_hidden: number | null;
}

function validateInput(shipmentId: number, receivingIds: number[], action: ReceivingVisibilityAction) {
  if (!Number.isInteger(shipmentId) || shipmentId <= 0) throw new Error('无效 Shipment');
  if (action !== 'hide' && action !== 'unhide') throw new Error('无效隐藏操作');
  if (!Array.isArray(receivingIds) || receivingIds.length === 0) throw new Error('请至少选择一件商品');
  if (receivingIds.some((id) => !Number.isInteger(id) || id <= 0)) throw new Error('Receiving 参数无效');
  if (new Set(receivingIds).size !== receivingIds.length) throw new Error('Receiving 参数不得重复');
}

function resultItem(
  receivingId: number,
  row: VisibilityCandidate | undefined,
  reason: string,
): ReceivingVisibilityItemResult {
  return {
    receivingId,
    productId: row?.product_id ?? null,
    shortName: row ? row.short_name || row.original_name : null,
    productCode: row?.product_code ?? null,
    receivingStatus: row?.receiving_status ?? null,
    reason,
  };
}

export function setReceivingManualVisibility(
  input: { shipmentId: number; receivingIds: number[]; action: ReceivingVisibilityAction },
  db: Database.Database = getDb(),
): ReceivingVisibilityResult {
  const receivingIds = [...input.receivingIds];
  validateInput(input.shipmentId, receivingIds, input.action);

  const result: ReceivingVisibilityResult = {
    shipmentId: input.shipmentId,
    action: input.action,
    succeeded: [],
    skipped: [],
    failed: [],
  };

  const placeholders = receivingIds.map(() => '?').join(',');
  const targetValue = input.action === 'hide' ? 1 : 0;

  const transaction = db.transaction(() => {
    const shipment = db.prepare('SELECT workflow_status FROM shipments WHERE id = ?').get(input.shipmentId) as
      | { workflow_status: string }
      | undefined;
    if (!shipment) throw new Error('海运单不存在');
    if (shipment.workflow_status === 'completed') throw new Error(COMPLETED_SHIPMENT_WRITE_ERROR);

    const rows = db.prepare(
      `SELECT rr.id AS receiving_id, rr.shipment_id AS receiving_shipment_id,
              rr.product_id, rr.product_code, rr.status AS receiving_status,
              rr.is_hidden AS transformation_hidden,
              p.short_name, p.original_name,
              CASE WHEN ${activeProductShapePredicate('p')} THEN 1 ELSE 0 END AS effective_shape,
              spl.id AS link_id, spl.is_manually_hidden
       FROM receiving_records rr
       JOIN products p ON p.id = rr.product_id
       LEFT JOIN shipment_product_links spl
         ON spl.shipment_id = rr.shipment_id AND spl.product_id = rr.product_id
       WHERE rr.id IN (${placeholders})`,
    ).all(...receivingIds) as VisibilityCandidate[];
    const byId = new Map(rows.map((row) => [row.receiving_id, row]));
    const update = db.prepare(
      `UPDATE shipment_product_links
       SET is_manually_hidden = ?
       WHERE id = ? AND is_manually_hidden IS NOT ?`,
    );

    for (const receivingId of receivingIds) {
      const row = byId.get(receivingId);
      if (!row) {
        result.failed.push(resultItem(receivingId, row, 'Receiving不存在'));
        continue;
      }
      if (row.receiving_shipment_id !== input.shipmentId) {
        result.failed.push(resultItem(receivingId, row, 'Receiving不属于当前Shipment'));
        continue;
      }
      if (row.link_id == null) {
        result.failed.push(resultItem(receivingId, row, '对应Shipment Product关系不存在'));
        continue;
      }
      if (row.transformation_hidden !== 0) {
        result.failed.push(resultItem(receivingId, row, '商品已被Bundle／Split形态隐藏'));
        continue;
      }
      if (row.effective_shape !== 1) {
        result.failed.push(resultItem(receivingId, row, '商品不是当前有效商品形态'));
        continue;
      }
      if (row.is_manually_hidden === targetValue) {
        result.skipped.push(resultItem(receivingId, row, input.action === 'hide' ? '商品已隐藏' : '商品未隐藏'));
        continue;
      }

      const changed = update.run(targetValue, row.link_id, targetValue);
      if (changed.changes !== 1) throw new Error(`VISIBILITY_UPDATE_CONFLICT receiving=${receivingId}`);
      result.succeeded.push(resultItem(receivingId, row, input.action === 'hide' ? '已隐藏' : '已解除隐藏'));
    }
  });

  transaction();
  return result;
}
