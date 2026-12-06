import type Database from 'better-sqlite3';

export interface ProductSnapshot {
  productId: number;
  active: number;
  currentQuantity: number;
  referenceUnitCostMyr: number | null;
  sourceType: string;
  shortName: string | null;
  liveNameSuffix: string;
  originalName: string;
  parentProductId: number | null;
}

export interface ReceivingSnapshot {
  id: number;
  shipmentId: number;
  productId: number;
  defaultQuantity: number;
  receivedQuantity: number;
  productCode: string | null;
  status: string;
  isHidden: number;
  hiddenReason: string | null;
  referenceUnitCostMyr: number | null;
  confirmedAt: string | null;
}

export interface ShipmentLinkSnapshot {
  id: number;
  shipmentId: number;
  productId: number;
  matchedOrderId: number | null;
  matchedIdentifierId: number | null;
}

export interface ImageSnapshot {
  id: number;
  productId: number;
  active: number;
  status: string;
}

export interface TransformationBeforeSnapshot {
  products: ProductSnapshot[];
  receivingRecords: ReceivingSnapshot[];
  shipmentLinks: ShipmentLinkSnapshot[];
  images: ImageSnapshot[];
}

export interface TransformationAfterSnapshot {
  createdProductIds: number[];
  createdReceivingRecordIds: number[];
  createdShipmentLinkIds: number[];
  createdImageIds: number[];
  childProductIds?: number[];
  bundleProductId?: number;
  parentProductId?: number;
}

type Db = Database.Database;

export function captureProductSnapshot(db: Db, productId: number): ProductSnapshot | null {
  const row = db
    .prepare(
      `SELECT id, active, current_quantity, reference_unit_cost_myr, source_type,
              short_name, live_name_suffix, original_name, parent_product_id
       FROM products WHERE id = ?`,
    )
    .get(productId) as
    | {
        id: number;
        active: number;
        current_quantity: number;
        reference_unit_cost_myr: number | null;
        source_type: string;
        short_name: string | null;
        live_name_suffix: string;
        original_name: string;
        parent_product_id: number | null;
      }
    | undefined;
  if (!row) return null;
  return {
    productId: row.id,
    active: row.active,
    currentQuantity: row.current_quantity,
    referenceUnitCostMyr: row.reference_unit_cost_myr,
    sourceType: row.source_type,
    shortName: row.short_name,
    liveNameSuffix: row.live_name_suffix,
    originalName: row.original_name,
    parentProductId: row.parent_product_id,
  };
}

export function captureReceivingForProducts(
  db: Db,
  productIds: number[],
  shipmentId?: number,
): ReceivingSnapshot[] {
  if (productIds.length === 0) return [];
  const placeholders = productIds.map(() => '?').join(',');
  const sql =
    shipmentId != null
      ? `SELECT id, shipment_id, product_id, default_quantity, received_quantity, product_code,
                status, is_hidden, hidden_reason, reference_unit_cost_myr, confirmed_at
         FROM receiving_records WHERE product_id IN (${placeholders}) AND shipment_id = ?`
      : `SELECT id, shipment_id, product_id, default_quantity, received_quantity, product_code,
                status, is_hidden, hidden_reason, reference_unit_cost_myr, confirmed_at
         FROM receiving_records WHERE product_id IN (${placeholders})`;
  const params = shipmentId != null ? [...productIds, shipmentId] : productIds;
  const rows = db.prepare(sql).all(...params) as Array<{
    id: number;
    shipment_id: number;
    product_id: number;
    default_quantity: number;
    received_quantity: number;
    product_code: string | null;
    status: string;
    is_hidden: number;
    hidden_reason: string | null;
    reference_unit_cost_myr: number | null;
    confirmed_at: string | null;
  }>;
  return rows.map((r) => ({
    id: r.id,
    shipmentId: r.shipment_id,
    productId: r.product_id,
    defaultQuantity: r.default_quantity,
    receivedQuantity: r.received_quantity,
    productCode: r.product_code,
    status: r.status,
    isHidden: r.is_hidden,
    hiddenReason: r.hidden_reason,
    referenceUnitCostMyr: r.reference_unit_cost_myr,
    confirmedAt: r.confirmed_at,
  }));
}

export function captureShipmentLinksForProducts(
  db: Db,
  productIds: number[],
  shipmentId?: number,
): ShipmentLinkSnapshot[] {
  if (productIds.length === 0) return [];
  const placeholders = productIds.map(() => '?').join(',');
  const sql =
    shipmentId != null
      ? `SELECT id, shipment_id, product_id, matched_order_id, matched_identifier_id
         FROM shipment_product_links WHERE product_id IN (${placeholders}) AND shipment_id = ?`
      : `SELECT id, shipment_id, product_id, matched_order_id, matched_identifier_id
         FROM shipment_product_links WHERE product_id IN (${placeholders})`;
  const params = shipmentId != null ? [...productIds, shipmentId] : productIds;
  const rows = db.prepare(sql).all(...params) as Array<{
    id: number;
    shipment_id: number;
    product_id: number;
    matched_order_id: number | null;
    matched_identifier_id: number | null;
  }>;
  return rows.map((r) => ({
    id: r.id,
    shipmentId: r.shipment_id,
    productId: r.product_id,
    matchedOrderId: r.matched_order_id,
    matchedIdentifierId: r.matched_identifier_id,
  }));
}

export function captureImagesForProducts(db: Db, productIds: number[]): ImageSnapshot[] {
  if (productIds.length === 0) return [];
  const placeholders = productIds.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT id, product_id, active, status FROM product_images WHERE product_id IN (${placeholders})`)
    .all(...productIds) as Array<{ id: number; product_id: number; active: number; status: string }>;
  return rows.map((r) => ({
    id: r.id,
    productId: r.product_id,
    active: r.active,
    status: r.status,
  }));
}

export function restoreProductSnapshot(db: Db, snap: ProductSnapshot) {
  db.prepare(
    `UPDATE products SET active = ?, current_quantity = ?, reference_unit_cost_myr = ?,
            source_type = ?, short_name = ?, live_name_suffix = ?, original_name = ?, parent_product_id = ?,
            updated_at = datetime('now')
     WHERE id = ?`,
  ).run(
    snap.active,
    snap.currentQuantity,
    snap.referenceUnitCostMyr,
    snap.sourceType,
    snap.shortName,
    snap.liveNameSuffix,
    snap.originalName,
    snap.parentProductId,
    snap.productId,
  );
}

export function restoreReceivingSnapshot(db: Db, snap: ReceivingSnapshot) {
  const existing = db.prepare(`SELECT id FROM receiving_records WHERE id = ?`).get(snap.id) as
    | { id: number }
    | undefined;
  if (existing) {
    db.prepare(
      `UPDATE receiving_records SET default_quantity = ?, received_quantity = ?, product_code = ?,
              status = ?, is_hidden = ?, hidden_reason = ?, reference_unit_cost_myr = ?,
              confirmed_at = ?, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(
      snap.defaultQuantity,
      snap.receivedQuantity,
      snap.productCode,
      snap.status,
      snap.isHidden,
      snap.hiddenReason,
      snap.referenceUnitCostMyr,
      snap.confirmedAt,
      snap.id,
    );
  } else {
    db.prepare(
      `INSERT INTO receiving_records
         (id, shipment_id, product_id, default_quantity, received_quantity, product_code,
          status, is_hidden, hidden_reason, reference_unit_cost_myr, confirmed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      snap.id,
      snap.shipmentId,
      snap.productId,
      snap.defaultQuantity,
      snap.receivedQuantity,
      snap.productCode,
      snap.status,
      snap.isHidden,
      snap.hiddenReason,
      snap.referenceUnitCostMyr,
      snap.confirmedAt,
    );
  }
}

export function assertProductCodeNoConflict(
  db: Db,
  shipmentId: number,
  productId: number,
  productCode: string | null,
) {
  if (!productCode?.trim()) return;
  const conflict = db
    .prepare(
      `SELECT rr.product_id FROM receiving_records rr
       WHERE rr.shipment_id = ? AND rr.product_code = ? AND rr.product_id != ?
         AND rr.is_hidden = 0`,
    )
    .get(shipmentId, productCode.trim(), productId) as { product_id: number } | undefined;
  if (conflict) {
    throw new Error(`商品编号冲突：${productCode} 已被其他商品使用。`);
  }
}
