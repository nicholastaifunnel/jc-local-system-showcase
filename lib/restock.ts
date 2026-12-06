import type Database from 'better-sqlite3';
import { activeProductShapePredicate } from './active-product-shape';
import { getDb } from './db';
import { ensureShipmentProductReceiving } from './shipment-auto-link';
import { COMPLETED_SHIPMENT_WRITE_ERROR } from './shipment-workflow';

export type RestockStatus = 'none' | 'pending' | 'refunded' | 'transferred';
export type RestockStatusAction = 'refund' | 'cancel_refund';

export interface RestockStatusTransition {
  kind: 'change' | 'skip' | 'reject';
  target: 'pending' | 'refunded' | null;
  reason: string;
}

export function planRestockStatusTransition(
  current: RestockStatus,
  action: RestockStatusAction,
): RestockStatusTransition {
  const expected = action === 'refund' ? 'pending' : 'refunded';
  const target = action === 'refund' ? 'refunded' : 'pending';
  if (current === target) {
    return { kind: 'skip', target, reason: action === 'refund' ? '商品已退款' : '商品已取消退款' };
  }
  if (current !== expected) {
    return { kind: 'reject', target: null, reason: '商品当前补货状态不允许此操作' };
  }
  return { kind: 'change', target, reason: action === 'refund' ? '已退款' : '已取消退款' };
}

export interface RestockTargetPairState {
  link_id: number | null;
  is_manually_hidden: number | null;
  restock_status: RestockStatus | null;
  receiving_id: number | null;
  receiving_status: string | null;
  receiving_hidden: number | null;
}

export function classifyRestockTargetDuplicate(target: RestockTargetPairState): string | null {
  if (target.link_id && !target.receiving_id) return '目标已存在Link但缺少Receiving';
  if (!target.link_id && target.receiving_id) return '目标已存在Receiving但缺少Link';
  if (!target.link_id || !target.receiving_id) return null;
  if (target.restock_status && target.restock_status !== 'none') return '目标商品处于补货状态';
  if (target.is_manually_hidden) return '目标商品已手动隐藏';
  if (target.receiving_hidden) return '目标商品已被Bundle／Split形态隐藏';
  if (target.receiving_status === 'confirmed') return '目标已存在已确认点货记录';
  return '目标已存在待点货记录';
}

export interface RestockItem {
  linkId: number;
  sourceShipmentId: number;
  sourceShipmentNo: string;
  sourceShipmentName: string;
  receivingId: number;
  productId: number;
  shortName: string;
  originalName: string;
  originalSpec: string;
  orderNumber: string;
  quantity: number;
  receivedQuantity: number;
  referenceUnitCostMyr: number | null;
  productCode: string | null;
  receivingStatus: string;
  restockStatus: RestockStatus;
  hasImage: boolean;
  imageUrl: string | null;
  targetShipmentId: number | null;
  targetReceivingId: number | null;
}

export interface RestockActionItemResult {
  linkId: number;
  productId: number | null;
  shortName: string | null;
  reason: string;
  targetReceivingId?: number;
}

export interface RestockBatchResult {
  succeeded: RestockActionItemResult[];
  skipped: RestockActionItemResult[];
  failed: RestockActionItemResult[];
}

export interface RestockTransferResult extends RestockBatchResult {
  targetShipmentId: number;
  targetShipmentLabel: string | null;
}

interface SourceCandidate {
  link_id: number;
  shipment_id: number;
  product_id: number;
  receiving_id: number | null;
  default_quantity: number | null;
  receiving_status: string | null;
  receiving_hidden: number | null;
  is_manually_hidden: number;
  restock_status: RestockStatus;
  short_name: string;
  original_name: string;
  effective_shape: number;
  reference_unit_cost_myr: number | null;
}

function validatePositiveUniqueIds(ids: number[], label: string) {
  if (!Array.isArray(ids) || ids.length === 0) throw new Error(`请至少选择一件${label}`);
  if (ids.some((id) => !Number.isInteger(id) || id <= 0)) throw new Error(`${label}参数无效`);
  if (new Set(ids).size !== ids.length) throw new Error(`${label}参数不得重复`);
}

function emptyResult(): RestockBatchResult {
  return { succeeded: [], skipped: [], failed: [] };
}

function resultItem(row: SourceCandidate | undefined, linkId: number, reason: string): RestockActionItemResult {
  return {
    linkId,
    productId: row?.product_id ?? null,
    shortName: row ? row.short_name || row.original_name : null,
    reason,
  };
}

function readSourceCandidates(db: Database.Database, linkIds: number[]): Map<number, SourceCandidate> {
  const placeholders = linkIds.map(() => '?').join(',');
  const rows = db.prepare(
    `SELECT spl.id AS link_id, spl.shipment_id, spl.product_id,
            spl.is_manually_hidden, spl.restock_status,
            rr.id AS receiving_id, rr.default_quantity, rr.status AS receiving_status,
            rr.is_hidden AS receiving_hidden,
            p.short_name, p.original_name, p.reference_unit_cost_myr,
            CASE WHEN ${activeProductShapePredicate('p')} THEN 1 ELSE 0 END AS effective_shape
     FROM shipment_product_links spl
     JOIN products p ON p.id = spl.product_id
     LEFT JOIN receiving_records rr
       ON rr.shipment_id = spl.shipment_id AND rr.product_id = spl.product_id
     WHERE spl.id IN (${placeholders})`,
  ).all(...linkIds) as SourceCandidate[];
  return new Map(rows.map((row) => [row.link_id, row]));
}

function assertShipmentInProgress(db: Database.Database, shipmentId: number, missingMessage = '海运单不存在') {
  const shipment = db.prepare(
    `SELECT id, shipment_no, display_name, workflow_status FROM shipments WHERE id = ?`,
  ).get(shipmentId) as { id: number; shipment_no: string; display_name: string; workflow_status: string } | undefined;
  if (!shipment) throw new Error(missingMessage);
  if (shipment.workflow_status === 'completed') throw new Error(COMPLETED_SHIPMENT_WRITE_ERROR);
  return shipment;
}

function readShipment(db: Database.Database, shipmentId: number, missingMessage: string) {
  const shipment = db.prepare(
    `SELECT id, shipment_no, display_name, workflow_status FROM shipments WHERE id = ?`,
  ).get(shipmentId) as { id: number; shipment_no: string; display_name: string; workflow_status: string } | undefined;
  if (!shipment) throw new Error(missingMessage);
  return shipment;
}

export function listRestockItems(
  status: 'pending' | 'refunded',
  db: Database.Database = getDb(),
): { items: RestockItem[]; counts: { pending: number; refunded: number } } {
  if (status !== 'pending' && status !== 'refunded') throw new Error('无效补货分类');
  const rows = db.prepare(
    `SELECT spl.id AS link_id, spl.shipment_id, spl.product_id, spl.restock_status,
            spl.restock_target_shipment_id, spl.restock_target_receiving_id,
            s.shipment_no, s.display_name,
            rr.id AS receiving_id, rr.default_quantity, rr.received_quantity,
            rr.reference_unit_cost_myr, rr.product_code, rr.status AS receiving_status,
            p.short_name, p.original_name, p.original_spec, o.order_no_original,
            pi.id AS image_id
     FROM shipment_product_links spl
     JOIN shipments s ON s.id = spl.shipment_id
     JOIN products p ON p.id = spl.product_id
     JOIN orders o ON o.id = p.order_id
     JOIN receiving_records rr
       ON rr.shipment_id = spl.shipment_id AND rr.product_id = spl.product_id
     LEFT JOIN product_images pi
       ON pi.product_id = p.id AND pi.active = 1 AND pi.status = 'active'
     WHERE spl.restock_status = ?
       AND rr.is_hidden = 0
       AND ${activeProductShapePredicate('p')}
     ORDER BY spl.id DESC`,
  ).all(status) as Array<Record<string, unknown>>;
  const countRows = db.prepare(
    `SELECT spl.restock_status AS status, COUNT(*) AS count
     FROM shipment_product_links spl
     JOIN products p ON p.id = spl.product_id
     JOIN receiving_records rr
       ON rr.shipment_id = spl.shipment_id AND rr.product_id = spl.product_id
     WHERE spl.restock_status IN ('pending', 'refunded')
       AND rr.is_hidden = 0
       AND ${activeProductShapePredicate('p')}
     GROUP BY spl.restock_status`,
  ).all() as Array<{ status: 'pending' | 'refunded'; count: number }>;
  const counts = { pending: 0, refunded: 0 };
  for (const row of countRows) counts[row.status] = row.count;
  return {
    items: rows.map((row) => ({
      linkId: Number(row.link_id),
      sourceShipmentId: Number(row.shipment_id),
      sourceShipmentNo: String(row.shipment_no),
      sourceShipmentName: String(row.display_name),
      receivingId: Number(row.receiving_id),
      productId: Number(row.product_id),
      shortName: String(row.short_name ?? ''),
      originalName: String(row.original_name ?? ''),
      originalSpec: String(row.original_spec ?? ''),
      orderNumber: String(row.order_no_original ?? ''),
      quantity: Number(row.default_quantity),
      receivedQuantity: Number(row.received_quantity),
      referenceUnitCostMyr: row.reference_unit_cost_myr == null ? null : Number(row.reference_unit_cost_myr),
      productCode: row.product_code == null ? null : String(row.product_code),
      receivingStatus: String(row.receiving_status),
      restockStatus: String(row.restock_status) as RestockStatus,
      hasImage: row.image_id != null,
      imageUrl: row.image_id == null ? null : `/api/product-images/${row.product_id}`,
      targetShipmentId: row.restock_target_shipment_id == null ? null : Number(row.restock_target_shipment_id),
      targetReceivingId: row.restock_target_receiving_id == null ? null : Number(row.restock_target_receiving_id),
    })),
    counts,
  };
}

export function moveReceivingToRestock(
  input: { shipmentId: number; receivingIds: number[] },
  db: Database.Database = getDb(),
): RestockBatchResult {
  if (!Number.isInteger(input.shipmentId) || input.shipmentId <= 0) throw new Error('无效 Shipment');
  validatePositiveUniqueIds(input.receivingIds, 'Receiving');
  const result = emptyResult();
  const placeholders = input.receivingIds.map(() => '?').join(',');
  const transaction = db.transaction(() => {
    assertShipmentInProgress(db, input.shipmentId);
    const rows = db.prepare(
      `SELECT spl.id AS link_id, spl.shipment_id, spl.product_id,
              spl.is_manually_hidden, spl.restock_status,
              rr.id AS receiving_id, rr.default_quantity, rr.status AS receiving_status,
              rr.is_hidden AS receiving_hidden,
              p.short_name, p.original_name, p.reference_unit_cost_myr,
              CASE WHEN ${activeProductShapePredicate('p')} THEN 1 ELSE 0 END AS effective_shape
       FROM receiving_records rr
       JOIN products p ON p.id = rr.product_id
       LEFT JOIN shipment_product_links spl
         ON spl.shipment_id = rr.shipment_id AND spl.product_id = rr.product_id
       WHERE rr.id IN (${placeholders})`,
    ).all(...input.receivingIds) as SourceCandidate[];
    const byReceiving = new Map(rows.map((row) => [row.receiving_id, row]));
    const update = db.prepare(
      `UPDATE shipment_product_links
       SET restock_status = 'pending', restock_target_shipment_id = NULL,
           restock_target_receiving_id = NULL
       WHERE id = ? AND restock_status = 'none'`,
    );
    const eligible: SourceCandidate[] = [];
    for (const receivingId of input.receivingIds) {
      const row = byReceiving.get(receivingId);
      if (!row) {
        result.failed.push({ linkId: 0, productId: null, shortName: null, reason: 'Receiving不存在' });
      } else if (row.shipment_id !== input.shipmentId) {
        result.failed.push(resultItem(row, row.link_id ?? 0, 'Receiving不属于当前Shipment'));
      } else if (!row.link_id) {
        result.failed.push(resultItem(row, 0, '对应Shipment Product关系不存在'));
      } else if (row.restock_status === 'pending') {
        result.skipped.push(resultItem(row, row.link_id, '商品已在待补货'));
      } else if (row.restock_status !== 'none') {
        result.failed.push(resultItem(row, row.link_id, '商品当前补货状态不允许再次转入'));
      } else if (row.receiving_hidden !== 0) {
        result.failed.push(resultItem(row, row.link_id, '商品已被Bundle／Split形态隐藏'));
      } else if (row.is_manually_hidden !== 0) {
        result.failed.push(resultItem(row, row.link_id, '商品已手动隐藏'));
      } else if (row.effective_shape !== 1) {
        result.failed.push(resultItem(row, row.link_id, '商品不是当前有效商品形态'));
      } else if (row.receiving_status !== 'draft') {
        result.failed.push(resultItem(row, row.link_id, '只有待点货商品可以转入补货'));
      } else {
        eligible.push(row);
      }
    }
    if (result.failed.length > 0 || (result.skipped.length > 0 && eligible.length > 0)) {
      for (const row of eligible) {
        result.failed.push(resultItem(row, row.link_id, '同批选择包含不符合转入条件的商品，未执行任何转入'));
      }
      return;
    }
    for (const row of eligible) {
      const changed = update.run(row.link_id);
      if (changed.changes !== 1) throw new Error(`RESTOCK_MOVE_CONFLICT link=${row.link_id}`);
      result.succeeded.push(resultItem(row, row.link_id, '已转入待补货'));
    }
  });
  transaction();
  return result;
}

export function setRestockStatus(
  input: { linkIds: number[]; action: RestockStatusAction },
  db: Database.Database = getDb(),
): RestockBatchResult {
  validatePositiveUniqueIds(input.linkIds, '补货商品');
  if (input.action !== 'refund' && input.action !== 'cancel_refund') throw new Error('无效补货操作');
  const result = emptyResult();
  const transaction = db.transaction(() => {
    const rows = readSourceCandidates(db, input.linkIds);
    const update = db.prepare(
      `UPDATE shipment_product_links SET restock_status = ?
       WHERE id = ? AND restock_status = ?`,
    );
    for (const linkId of input.linkIds) {
      const row = rows.get(linkId);
      if (!row) result.failed.push(resultItem(row, linkId, '补货商品不存在'));
      else if (!row.receiving_id) result.failed.push(resultItem(row, linkId, '来源Receiving不存在'));
      else if (row.receiving_hidden !== 0) result.failed.push(resultItem(row, linkId, '来源商品已被Bundle／Split形态隐藏'));
      else if (row.effective_shape !== 1) result.failed.push(resultItem(row, linkId, '商品不是当前有效商品形态'));
      else {
        const transition = planRestockStatusTransition(row.restock_status, input.action);
        if (transition.kind === 'skip') {
          result.skipped.push(resultItem(row, linkId, transition.reason));
          continue;
        }
        if (transition.kind === 'reject' || !transition.target) {
          result.failed.push(resultItem(row, linkId, transition.reason));
          continue;
        }
        const expected = input.action === 'refund' ? 'pending' : 'refunded';
        const changed = update.run(transition.target, linkId, expected);
        if (changed.changes !== 1) throw new Error(`RESTOCK_STATUS_CONFLICT link=${linkId}`);
        result.succeeded.push(resultItem(row, linkId, transition.reason));
      }
    }
  });
  transaction();
  return result;
}

function classifyTransferCandidate(
  db: Database.Database,
  row: SourceCandidate | undefined,
  linkId: number,
  targetShipmentId: number,
): RestockActionItemResult | null {
  if (!row) return resultItem(row, linkId, '补货商品不存在');
  if (row.restock_status !== 'pending') return resultItem(row, linkId, '商品不在待补货分类');
  if (!row.receiving_id) return resultItem(row, linkId, '来源Receiving不存在');
  if (row.receiving_hidden !== 0) return resultItem(row, linkId, '来源商品已被Bundle／Split形态隐藏');
  if (row.effective_shape !== 1) return resultItem(row, linkId, '商品不是当前有效商品形态');
  if (row.shipment_id === targetShipmentId) return resultItem(row, linkId, '目标Shipment不能与来源相同');

  const target = db.prepare(
    `SELECT spl.id AS link_id, spl.is_manually_hidden, spl.restock_status,
            rr.id AS receiving_id, rr.status AS receiving_status, rr.is_hidden AS receiving_hidden
     FROM (SELECT ? AS shipment_id, ? AS product_id) pair
     LEFT JOIN shipment_product_links spl
       ON spl.shipment_id = pair.shipment_id AND spl.product_id = pair.product_id
     LEFT JOIN receiving_records rr
       ON rr.shipment_id = pair.shipment_id AND rr.product_id = pair.product_id`,
  ).get(targetShipmentId, row.product_id) as RestockTargetPairState;
  const duplicateReason = classifyRestockTargetDuplicate(target);
  if (duplicateReason) return resultItem(row, linkId, duplicateReason);
  return null;
}

export function preflightRestockTransfer(
  input: { linkIds: number[]; targetShipmentId: number },
  db: Database.Database = getDb(),
): RestockTransferResult {
  validatePositiveUniqueIds(input.linkIds, '补货商品');
  if (!Number.isInteger(input.targetShipmentId) || input.targetShipmentId <= 0) throw new Error('无效目标Shipment');
  const target = readShipment(db, input.targetShipmentId, '目标海运单不存在');
  const rows = readSourceCandidates(db, input.linkIds);
  const result: RestockTransferResult = {
    ...emptyResult(),
    targetShipmentId: input.targetShipmentId,
    targetShipmentLabel: target.display_name || target.shipment_no,
  };
  if (target.workflow_status === 'completed') {
    for (const linkId of input.linkIds) {
      result.skipped.push(resultItem(rows.get(linkId), linkId, '目标Shipment已完成'));
    }
    return result;
  }
  for (const linkId of input.linkIds) {
    const row = rows.get(linkId);
    const issue = classifyTransferCandidate(db, row, linkId, input.targetShipmentId);
    if (issue) result.skipped.push(issue);
    else result.succeeded.push(resultItem(row, linkId, '可以带入目标Shipment'));
  }
  return result;
}

export function transferRestockItems(
  input: { linkIds: number[]; targetShipmentId: number },
  db: Database.Database = getDb(),
): RestockTransferResult {
  validatePositiveUniqueIds(input.linkIds, '补货商品');
  if (!Number.isInteger(input.targetShipmentId) || input.targetShipmentId <= 0) throw new Error('无效目标Shipment');
  const result: RestockTransferResult = {
    ...emptyResult(),
    targetShipmentId: input.targetShipmentId,
    targetShipmentLabel: null,
  };
  const transaction = db.transaction(() => {
    const target = readShipment(db, input.targetShipmentId, '目标海运单不存在');
    result.targetShipmentLabel = target.display_name || target.shipment_no;
    const rows = readSourceCandidates(db, input.linkIds);
    if (target.workflow_status === 'completed') {
      for (const linkId of input.linkIds) {
        result.skipped.push(resultItem(rows.get(linkId), linkId, '目标Shipment已完成'));
      }
      return;
    }
    const markTransferred = db.prepare(
      `UPDATE shipment_product_links
       SET restock_status = 'transferred', restock_target_shipment_id = ?,
           restock_target_receiving_id = ?
       WHERE id = ? AND restock_status = 'pending'`,
    );
    for (const linkId of input.linkIds) {
      const row = rows.get(linkId);
      const issue = classifyTransferCandidate(db, row, linkId, input.targetShipmentId);
      if (issue) {
        result.skipped.push(issue);
        continue;
      }
      if (!row || row.default_quantity == null) throw new Error(`RESTOCK_SOURCE_INCOMPLETE link=${linkId}`);
      const created = ensureShipmentProductReceiving(db, {
        shipmentId: input.targetShipmentId,
        productId: row.product_id,
        quantity: row.default_quantity,
        referenceUnitCostMyr: row.reference_unit_cost_myr,
        matchedOrderId: null,
        matchedIdentifierId: null,
      });
      if (!created.linkCreated || !created.receivingCreated) {
        if (created.linkCreated) db.prepare('DELETE FROM shipment_product_links WHERE id = ?').run(created.linkId);
        if (created.receivingCreated) db.prepare('DELETE FROM receiving_records WHERE id = ?').run(created.receivingId);
        result.skipped.push(resultItem(row, linkId, '目标记录在执行期间已存在'));
        continue;
      }
      const changed = markTransferred.run(input.targetShipmentId, created.receivingId, linkId);
      if (changed.changes !== 1) throw new Error(`RESTOCK_TRANSFER_CONFLICT link=${linkId}`);
      result.succeeded.push({
        ...resultItem(row, linkId, '已带入目标Shipment'),
        targetReceivingId: created.receivingId,
      });
    }
  });
  transaction();
  return result;
}
