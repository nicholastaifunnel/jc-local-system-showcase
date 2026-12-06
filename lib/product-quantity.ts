import { getDb } from './db';

export type QuantityCostMode = 'keep_unit_cost' | 'spread_by_quantity';

export interface QuantityUpdateInput {
  productId: number;
  newQuantity: number;
  costMode: QuantityCostMode;
}

export interface QuantityUpdatePreview {
  beforeQuantity: number;
  afterQuantity: number;
  beforeUnitCostMyr: number | null;
  afterUnitCostMyr: number | null;
  referenceTotalMyr: number | null;
  confirmedReceivingWarning: boolean;
  canSpreadByQuantity: boolean;
  spreadBlockReason?: string;
}

const SPREAD_BLOCKED_MESSAGE = '当前本钱为 0 或未填写，不能按新数量摊分本钱。请改用「保持原单位本钱」。';
const SPREAD_INVALID_MESSAGE = '按新数量摊分后本钱无效，未保存。请改用「保持原单位本钱」。';

function hasPositiveUnitCost(value: number | null): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function roundUnitCostMyr(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function confirmedReceivingCount(db: ReturnType<typeof getDb>, productId: number): number {
  return (
    db
      .prepare(
        `SELECT COUNT(*) as c FROM receiving_records
         WHERE product_id = ? AND status = 'confirmed'`,
      )
      .get(productId) as { c: number }
  ).c;
}

export function previewQuantityUpdate(productId: number, newQuantity: number, costMode: QuantityCostMode): QuantityUpdatePreview {
  const db = getDb();
  const product = db
    .prepare(
      `SELECT current_quantity, reference_unit_cost_myr
       FROM products p
       JOIN orders o ON o.id = p.order_id
       WHERE p.id = ?`,
    )
    .get(productId) as
    | {
        current_quantity: number;
        reference_unit_cost_myr: number | null;
      }
    | undefined;

  if (!product) throw new Error('商品不存在');
  if (!Number.isFinite(newQuantity)) throw new Error('无效数量');

  const beforeQuantity = product.current_quantity;
  const rawCost = product.reference_unit_cost_myr;
  const canSpreadByQuantity = hasPositiveUnitCost(rawCost);
  const spreadBlockReason = canSpreadByQuantity ? undefined : SPREAD_BLOCKED_MESSAGE;

  let afterUnitCostMyr: number | null = rawCost;
  if (costMode === 'spread_by_quantity') {
    if (!canSpreadByQuantity) {
      throw new Error(SPREAD_BLOCKED_MESSAGE);
    }
    if (!(newQuantity > 0)) {
      throw new Error('无效数量');
    }
    afterUnitCostMyr = roundUnitCostMyr((rawCost * beforeQuantity) / newQuantity);
    if (!Number.isFinite(afterUnitCostMyr) || afterUnitCostMyr <= 0) {
      throw new Error(SPREAD_INVALID_MESSAGE);
    }
  }

  const referenceTotalMyr =
    afterUnitCostMyr == null || !Number.isFinite(afterUnitCostMyr)
      ? null
      : roundUnitCostMyr(afterUnitCostMyr * newQuantity);

  return {
    beforeQuantity,
    afterQuantity: newQuantity,
    beforeUnitCostMyr: rawCost,
    afterUnitCostMyr,
    referenceTotalMyr,
    confirmedReceivingWarning: confirmedReceivingCount(db, productId) > 0,
    canSpreadByQuantity,
    spreadBlockReason,
  };
}

export function applyQuantityUpdate(input: QuantityUpdateInput): QuantityUpdatePreview {
  const db = getDb();
  const preview = previewQuantityUpdate(input.productId, input.newQuantity, input.costMode);

  const txn = db.transaction(() => {
    db.prepare(
      `UPDATE products
       SET current_quantity = ?, reference_unit_cost_myr = ?, quantity_cost_mode = ?, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(input.newQuantity, preview.afterUnitCostMyr, input.costMode, input.productId);

    const drafts = db
      .prepare(
        `SELECT id, default_quantity, received_quantity
         FROM receiving_records
         WHERE product_id = ? AND status = 'draft' AND is_hidden = 0`,
      )
      .all(input.productId) as Array<{
      id: number;
      default_quantity: number;
      received_quantity: number;
    }>;

    for (const row of drafts) {
      const receivedWasSynced = row.received_quantity === row.default_quantity;
      if (!receivedWasSynced) continue;
      db.prepare(
        `UPDATE receiving_records
         SET default_quantity = ?, received_quantity = ?, reference_unit_cost_myr = ?, updated_at = datetime('now')
         WHERE id = ?`,
      ).run(input.newQuantity, input.newQuantity, preview.afterUnitCostMyr, row.id);
    }
  });

  txn();
  return preview;
}