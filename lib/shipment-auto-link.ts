import { getDb } from './db';

export interface ShipmentMatchHit {
  shipmentId: number;
  matchedOrderId: number;
  matchedIdentifierId: number;
}

export interface EnsureShipmentProductReceivingInput {
  shipmentId: number;
  productId: number;
  quantity: number;
  referenceUnitCostMyr: number | null;
  matchedOrderId?: number | null;
  matchedIdentifierId?: number | null;
}

export interface EnsureShipmentProductReceivingResult {
  linkId: number;
  receivingId: number;
  linkCreated: boolean;
  receivingCreated: boolean;
}

export function copyInheritedIdentifiersFromOrder(
  db: ReturnType<typeof getDb>,
  productId: number,
  orderId: number,
  sourceProductId?: number,
) {
  db.prepare(
    `INSERT OR IGNORE INTO product_source_orders (product_id, order_id, source_product_id)
     VALUES (?, ?, ?)`,
  ).run(productId, orderId, sourceProductId ?? null);

  const identifiers = db
    .prepare(`SELECT id FROM order_identifiers WHERE order_id = ?`)
    .all(orderId) as Array<{ id: number }>;

  const insert = db.prepare(
    `INSERT OR IGNORE INTO product_inherited_identifiers (product_id, identifier_id, source_product_id)
     VALUES (?, ?, ?)`,
  );
  for (const row of identifiers) {
    insert.run(productId, row.id, sourceProductId ?? null);
  }
}

export function copyInheritedIdentifiersFromProduct(
  db: ReturnType<typeof getDb>,
  targetProductId: number,
  sourceProductId: number,
) {
  const source = db
    .prepare(`SELECT order_id FROM products WHERE id = ?`)
    .get(sourceProductId) as { order_id: number } | undefined;
  if (!source) return;

  copyInheritedIdentifiersFromOrder(db, targetProductId, source.order_id, sourceProductId);

  const inherited = db
    .prepare(
      `SELECT identifier_id, source_product_id
       FROM product_inherited_identifiers
       WHERE product_id = ?`,
    )
    .all(sourceProductId) as Array<{ identifier_id: number; source_product_id: number | null }>;

  const insert = db.prepare(
    `INSERT OR IGNORE INTO product_inherited_identifiers (product_id, identifier_id, source_product_id)
     VALUES (?, ?, ?)`,
  );
  for (const row of inherited) {
    insert.run(targetProductId, row.identifier_id, row.source_product_id ?? sourceProductId);
  }

  const sourceOrders = db
    .prepare(`SELECT order_id, source_product_id FROM product_source_orders WHERE product_id = ?`)
    .all(sourceProductId) as Array<{ order_id: number; source_product_id: number | null }>;
  const insertOrder = db.prepare(
    `INSERT OR IGNORE INTO product_source_orders (product_id, order_id, source_product_id)
     VALUES (?, ?, ?)`,
  );
  for (const row of sourceOrders) {
    insertOrder.run(targetProductId, row.order_id, row.source_product_id ?? sourceProductId);
  }
}

export function findMatchingShipmentsForProduct(productId: number): ShipmentMatchHit[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT DISTINCT sti.shipment_id as shipmentId, oi.order_id as matchedOrderId, oi.id as matchedIdentifierId
       FROM shipment_tracking_items sti
       JOIN order_identifiers oi ON oi.normalized_value = sti.tracking_normalized
       WHERE oi.id IN (
         SELECT identifier_id FROM product_inherited_identifiers WHERE product_id = ?
       )
       OR oi.order_id IN (
         SELECT order_id FROM product_source_orders WHERE product_id = ?
       )
       OR oi.order_id IN (
         SELECT order_id FROM products WHERE id = ?
       )
       ORDER BY sti.shipment_id, oi.id`,
    )
    .all(productId, productId, productId) as ShipmentMatchHit[];

  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = `${row.shipmentId}:${row.matchedIdentifierId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function linkProductToShipment(
  db: ReturnType<typeof getDb>,
  shipmentId: number,
  productId: number,
  quantity: number,
  referenceUnitCostMyr: number | null,
  hit: ShipmentMatchHit,
): void {
  ensureShipmentProductReceiving(db, {
    shipmentId,
    productId,
    quantity,
    referenceUnitCostMyr,
    matchedOrderId: hit.matchedOrderId,
    matchedIdentifierId: hit.matchedIdentifierId,
  });
}

export function ensureShipmentProductReceiving(
  db: ReturnType<typeof getDb>,
  input: EnsureShipmentProductReceivingInput,
): EnsureShipmentProductReceivingResult {
  const linkInsert = db.prepare(
    `INSERT OR IGNORE INTO shipment_product_links
       (shipment_id, product_id, matched_order_id, matched_identifier_id)
     VALUES (?, ?, ?, ?)`,
  ).run(
    input.shipmentId,
    input.productId,
    input.matchedOrderId ?? null,
    input.matchedIdentifierId ?? null,
  );

  const receivingInsert = db.prepare(
    `INSERT OR IGNORE INTO receiving_records
       (shipment_id, product_id, default_quantity, received_quantity, reference_unit_cost_myr, status)
     VALUES (?, ?, ?, ?, ?, 'draft')`,
  ).run(
    input.shipmentId,
    input.productId,
    input.quantity,
    input.quantity,
    input.referenceUnitCostMyr,
  );

  const link = db.prepare(
    `SELECT id FROM shipment_product_links WHERE shipment_id = ? AND product_id = ?`,
  ).get(input.shipmentId, input.productId) as { id: number } | undefined;
  const receiving = db.prepare(
    `SELECT id FROM receiving_records WHERE shipment_id = ? AND product_id = ?`,
  ).get(input.shipmentId, input.productId) as { id: number } | undefined;
  if (!link || !receiving) throw new Error('SHIPMENT_RECEIVING_BOOTSTRAP_INCOMPLETE');

  return {
    linkId: link.id,
    receivingId: receiving.id,
    linkCreated: linkInsert.changes === 1,
    receivingCreated: receivingInsert.changes === 1,
  };
}

export function autoLinkProductToMatchingShipments(
  productId: number,
  quantity: number,
  referenceUnitCostMyr: number | null,
  onlyShipmentId?: number,
): number[] {
  const db = getDb();
  const hits = findMatchingShipmentsForProduct(productId).filter(
    (h) => onlyShipmentId === undefined || h.shipmentId === onlyShipmentId,
  );

  const linked: number[] = [];
  for (const hit of hits) {
    linkProductToShipment(db, hit.shipmentId, productId, quantity, referenceUnitCostMyr, hit);
    if (!linked.includes(hit.shipmentId)) linked.push(hit.shipmentId);
  }
  return linked;
}

export function hideReceivingRecord(
  db: ReturnType<typeof getDb>,
  shipmentId: number,
  productId: number,
  reason: string,
) {
  db.prepare(
    `UPDATE receiving_records
     SET is_hidden = 1, hidden_reason = ?, updated_at = datetime('now')
     WHERE shipment_id = ? AND product_id = ?`,
  ).run(reason, shipmentId, productId);
}
