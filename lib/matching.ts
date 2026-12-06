import type Database from 'better-sqlite3';
import { getDb } from './db';
import { normalizeTracking } from './tracking';
import { logger } from './logger';
import { attachSourceDocumentToShipment, findSourceDocumentsByAlias } from './pdf-shipment-matching';
import { activeProductShapePredicate } from './active-product-shape';
import { readPersistedShipmentMatchSummary, type PersistedShipmentMatchSummary } from './shipment-match-summary';

export interface MatchSummary {
  matchedOrders: number;
  linkedProducts: number;
  unmatchedTracking: number;
}

export interface ShipmentMatchExecutionSummary extends MatchSummary {
  scannedTrackingCount: number;
  directlyMatchedPdfCount: number;
  newlyAttachedPdfCount: number;
  candidateActiveProductCount: number;
  existingProductsSkipped: number;
  newlyCreatedReceivingRows: number;
  unchangedCompletedRows: number;
  unchangedPendingRows: number;
  conflicts: string[];
  errors: string[];
  persistedSummary: PersistedShipmentMatchSummary;
}

export type TrackingMatchStatus = 'complete' | 'partial' | 'unmatched' | 'no_candidate';

export interface TrackingMatchDryRun {
  shipmentId: number;
  trackingId: number;
  normalizedTracking: string;
  candidateOrderCount: number;
  candidateProductCount: number;
  existingProductCount: number;
  missingProductCount: number;
  duplicateProductCount: number;
  wouldAddProductIds: number[];
  status: TrackingMatchStatus;
}

interface TrackingRow {
  id: number;
  tracking_original: string;
  tracking_normalized: string;
}

interface MatchCandidate {
  productId: number;
  matchedOrderId: number;
  identifierId: number | null;
  currentQuantity: number;
  referenceUnitCostMyr: number | null;
}

function findAllActiveProductsByExactTracking(
  db: Database.Database,
  normalizedTracking: string,
): { candidates: MatchCandidate[]; duplicateProductCount: number } {
  const raw = db.prepare(
    `SELECT p.id AS product_id, p.order_id AS matched_order_id, NULL AS identifier_id,
            p.current_quantity, p.reference_unit_cost_myr, 0 AS source_priority
     FROM products p JOIN product_source_logistics psl ON psl.product_id = p.id
     WHERE (psl.waybill_normalized = ? OR psl.logistics_number_normalized = ?)
       AND ${activeProductShapePredicate('p')}
     UNION ALL
     SELECT p.id AS product_id, p.order_id AS matched_order_id, oi.id AS identifier_id,
            p.current_quantity, p.reference_unit_cost_myr, 2 AS source_priority
     FROM products p JOIN orders o ON o.id = p.order_id
     JOIN order_identifiers oi ON oi.order_id = o.id
     WHERE oi.normalized_value = ? AND oi.type IN ('tracking_no', 'logistics_order_no')
       AND ${activeProductShapePredicate('p')}
       AND NOT EXISTS (SELECT 1 FROM product_source_logistics x WHERE x.product_id = p.id)
       AND 1 >= (SELECT COUNT(DISTINCT normalized_value) FROM order_identifiers x
                 WHERE x.order_id = o.id AND x.type = 'tracking_no')
       AND 1 >= (SELECT COUNT(DISTINCT normalized_value) FROM order_identifiers x
                 WHERE x.order_id = o.id AND x.type = 'logistics_order_no')
     ORDER BY product_id, source_priority, identifier_id`,
  ).all(normalizedTracking, normalizedTracking, normalizedTracking) as Array<{
    product_id: number;
    matched_order_id: number;
    identifier_id: number | null;
    current_quantity: number;
    reference_unit_cost_myr: number | null;
  }>;

  const unique = new Map<number, MatchCandidate>();
  for (const row of raw) {
    if (unique.has(row.product_id)) continue;
    unique.set(row.product_id, {
      productId: row.product_id,
      matchedOrderId: row.matched_order_id,
      identifierId: row.identifier_id,
      currentQuantity: row.current_quantity,
      referenceUnitCostMyr: row.reference_unit_cost_myr,
    });
  }
  return {
    candidates: [...unique.values()],
    duplicateProductCount: raw.length - unique.size,
  };
}

function analyzeTrackingRow(
  db: Database.Database,
  shipmentId: number,
  tracking: TrackingRow,
): TrackingMatchDryRun {
  const { candidates, duplicateProductCount } = findAllActiveProductsByExactTracking(
    db,
    tracking.tracking_normalized,
  );
  const candidateIds = candidates.map((candidate) => candidate.productId);
  const existingIds = candidateIds.length === 0
    ? new Set<number>()
    : new Set((db.prepare(
        `SELECT product_id FROM shipment_product_links
         WHERE shipment_id = ? AND product_id IN (${candidateIds.map(() => '?').join(',')})`,
      ).all(shipmentId, ...candidateIds) as Array<{ product_id: number }>).map((row) => row.product_id));
  const wouldAddProductIds = candidateIds.filter((productId) => !existingIds.has(productId));
  const candidateProductCount = candidateIds.length;
  const existingProductCount = existingIds.size;
  const missingProductCount = candidateProductCount - existingProductCount;
  const status: TrackingMatchStatus = candidateProductCount === 0
    ? 'no_candidate'
    : existingProductCount === 0
      ? 'unmatched'
      : missingProductCount > 0
        ? 'partial'
        : 'complete';

  return {
    shipmentId,
    trackingId: tracking.id,
    normalizedTracking: tracking.tracking_normalized,
    candidateOrderCount: new Set(candidates.map((candidate) => candidate.matchedOrderId)).size,
    candidateProductCount,
    existingProductCount,
    missingProductCount,
    duplicateProductCount,
    wouldAddProductIds,
    status,
  };
}

export function getTrackingMatchDryRun(
  shipmentId: number,
  trackingValue: string,
  db: Database.Database = getDb(),
): TrackingMatchDryRun {
  const normalizedTracking = normalizeTracking(trackingValue);
  if (!normalizedTracking) throw new Error('Tracking 不能为空');
  const tracking = db.prepare(
    `SELECT id, tracking_original, tracking_normalized
     FROM shipment_tracking_items
     WHERE shipment_id = ? AND tracking_normalized = ?`,
  ).get(shipmentId, normalizedTracking) as TrackingRow | undefined;
  if (!tracking) throw new Error('该 Tracking 不属于目标海运批次');
  return analyzeTrackingRow(db, shipmentId, tracking);
}

export function getShipmentTrackingCoverageCounts(
  shipmentId: number,
  db: Database.Database = getDb(),
): { complete: number; partial: number; unmatched: number; noCandidate: number; incomplete: number } {
  const rows = getTrackingCoverageRows(db, shipmentId);
  const counts = { complete: 0, partial: 0, unmatched: 0, noCandidate: 0, incomplete: 0 };
  for (const { status } of rows) {
    if (status === 'complete') counts.complete += 1;
    else {
      counts.incomplete += 1;
      if (status === 'partial') counts.partial += 1;
      else if (status === 'unmatched') counts.unmatched += 1;
      else counts.noCandidate += 1;
    }
  }
  return counts;
}

function getTrackingCoverageRows(
  db: Database.Database,
  shipmentId: number,
): Array<{ trackingId: number; status: TrackingMatchStatus }> {
  const rows = db.prepare(
    `SELECT id, tracking_original, tracking_normalized FROM shipment_tracking_items WHERE shipment_id = ? ORDER BY id`,
  ).all(shipmentId) as TrackingRow[];
  return rows.map((row) => {
    const manual = db.prepare(
      `SELECT 1 FROM shipment_manual_order_pulls WHERE shipment_id = ? AND target_tracking_id = ? AND status = 'active' LIMIT 1`,
    ).get(shipmentId, row.id);
    return { trackingId: row.id, status: manual ? 'complete' as const : analyzeTrackingRow(db, shipmentId, row).status };
  });
}

/** Executes candidate analysis only for an explicit import or user rematch. Never call from GET. */
export function executeShipmentMatching(shipmentId: number): ShipmentMatchExecutionSummary {
  const db = getDb();

  const matchTxn = db.transaction(() => {
    const trackingRows = db
      .prepare(
        `SELECT id, tracking_original, tracking_normalized FROM shipment_tracking_items WHERE shipment_id = ?`,
      )
      .all(shipmentId) as Array<{ id: number; tracking_original: string; tracking_normalized: string }>;

    const documentHits: Array<{ sourceDocumentId: number; tracking: TrackingRow }> = [];
    const matchedDocumentIds = new Set<number>();
    for (const tr of trackingRows) {
      const documentIds = findSourceDocumentsByAlias(tr.tracking_normalized, db);
      for (const sourceDocumentId of documentIds) {
        matchedDocumentIds.add(sourceDocumentId);
        documentHits.push({ sourceDocumentId, tracking: tr });
      }
    }

    const candidateProducts = matchedDocumentIds.size === 0
      ? []
      : db.prepare(
          `SELECT id, order_id FROM products
           WHERE document_id IN (${[...matchedDocumentIds].map(() => '?').join(',')})
             AND ${activeProductShapePredicate('products')}`,
        ).all(...matchedDocumentIds) as Array<{ id: number; order_id: number }>;
    const matchedOrderIds = new Set(candidateProducts.map((product) => product.order_id));
    const existingProductsSkipped = candidateProducts.length === 0
      ? 0
      : (db.prepare(
          `SELECT COUNT(*) AS c FROM shipment_product_links
           WHERE shipment_id = ? AND product_id IN (${candidateProducts.map(() => '?').join(',')})`,
        ).get(shipmentId, ...candidateProducts.map((product) => product.id)) as { c: number }).c;
    const unchangedRows = db.prepare(
      `SELECT
         SUM(CASE WHEN status = 'confirmed' THEN 1 ELSE 0 END) AS completed,
         SUM(CASE WHEN status != 'confirmed' THEN 1 ELSE 0 END) AS pending
       FROM receiving_records WHERE shipment_id = ?`,
    ).get(shipmentId) as { completed: number | null; pending: number | null };

    let linkedProducts = 0;
    let newlyAttachedPdfCount = 0;
    for (const hit of documentHits) {
      const { sourceDocumentId, tracking } = hit;
        const result = attachSourceDocumentToShipment({
          sourceDocumentId, shipmentId,
          evidence: { type: 'automatic_tracking_group', shipmentTrackingId: tracking.id, matchedAlias: tracking.tracking_original },
        }, db);
        linkedProducts += result.addedProductCount;
        if (result.createdMatch) newlyAttachedPdfCount += 1;
    }

    db.prepare(`UPDATE shipments SET last_matched_at = datetime('now') WHERE id = ?`).run(shipmentId);

    return {
      matchedOrders: matchedOrderIds.size,
      linkedProducts,
      scannedTrackingCount: trackingRows.length,
      directlyMatchedPdfCount: matchedDocumentIds.size,
      newlyAttachedPdfCount,
      candidateActiveProductCount: candidateProducts.length,
      existingProductsSkipped,
      newlyCreatedReceivingRows: linkedProducts,
      unchangedCompletedRows: unchangedRows.completed ?? 0,
      unchangedPendingRows: unchangedRows.pending ?? 0,
      conflicts: [],
      errors: [],
    };
  });

  const executed = matchTxn();
  const persistedSummary = readPersistedShipmentMatchSummary(shipmentId, db);
  const summary = {
    ...executed,
    unmatchedTracking: persistedSummary.unmatchedTrackingCount,
    persistedSummary,
  };
  logger.info('Shipment matching completed', { shipmentId, ...summary });
  return summary;
}

/** @deprecated Use executeShipmentMatching for an explicit write path. */
export function runShipmentMatching(shipmentId: number): ShipmentMatchExecutionSummary {
  return executeShipmentMatching(shipmentId);
}

export function getUnmatchedTracking(shipmentId: number) {
  const db = getDb();
  return db.prepare(
    `SELECT sti.id, sti.tracking_original, sti.tracking_normalized, sti.item_name
     FROM shipment_tracking_items sti
     WHERE sti.shipment_id = ?
       AND NOT EXISTS (
         SELECT 1 FROM source_document_shipment_match_evidence ev
         JOIN source_document_shipment_matches sm ON sm.id = ev.match_id AND sm.status = 'active'
         WHERE ev.shipment_tracking_id = sti.id
       )
       AND NOT EXISTS (
         SELECT 1 FROM shipment_manual_order_pulls mp
         WHERE mp.shipment_id = sti.shipment_id AND mp.target_tracking_id = sti.id AND mp.status = 'active'
       )
     ORDER BY sti.id`,
  ).all(shipmentId) as Array<TrackingRow & { item_name: string }>;
}

export { normalizeTracking };
