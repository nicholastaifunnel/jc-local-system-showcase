import type Database from 'better-sqlite3';
import { getDb } from './db';

export interface PersistedShipmentMatchSummary {
  shipmentId: number;
  trackingCount: number;
  savedMatchedTrackingCount: number;
  unmatchedTrackingCount: number;
  matchedPdfCount: number;
  matchEvidenceCount: number;
  linkedProductCount: number;
}

/**
 * Read the result of prior explicit matching work only. This deliberately has
 * no dependency on the candidate-analysis engine, so it is safe for GETs.
 */
export function readPersistedShipmentMatchSummaries(
  shipmentIds: number[],
  db: Database.Database = getDb(),
): Map<number, PersistedShipmentMatchSummary> {
  const uniqueIds = [...new Set(shipmentIds)].filter((id) => Number.isInteger(id) && id > 0);
  if (uniqueIds.length === 0) return new Map();

  const placeholders = uniqueIds.map(() => '?').join(',');
  const rows = db.prepare(
    `WITH tracking AS (
       SELECT shipment_id, COUNT(*) AS tracking_count
       FROM shipment_tracking_items
       WHERE shipment_id IN (${placeholders})
       GROUP BY shipment_id
     ), saved_tracking AS (
       SELECT DISTINCT sti.shipment_id, sti.id AS tracking_id
       FROM shipment_tracking_items sti
       LEFT JOIN source_document_shipment_match_evidence ev ON ev.shipment_tracking_id = sti.id
       LEFT JOIN source_document_shipment_matches sm ON sm.id = ev.match_id AND sm.status = 'active'
       LEFT JOIN shipment_manual_order_pulls mp
         ON mp.shipment_id = sti.shipment_id AND mp.target_tracking_id = sti.id AND mp.status = 'active'
       WHERE sti.shipment_id IN (${placeholders})
         AND (sm.id IS NOT NULL OR mp.id IS NOT NULL)
     ), saved_counts AS (
       SELECT shipment_id, COUNT(*) AS saved_tracking_count
       FROM saved_tracking
       GROUP BY shipment_id
     ), matches AS (
       SELECT shipment_id, COUNT(*) AS matched_pdf_count
       FROM source_document_shipment_matches
       WHERE shipment_id IN (${placeholders}) AND status = 'active'
       GROUP BY shipment_id
     ), evidence AS (
       SELECT sm.shipment_id, COUNT(*) AS match_evidence_count
       FROM source_document_shipment_match_evidence ev
       JOIN source_document_shipment_matches sm ON sm.id = ev.match_id
       WHERE sm.shipment_id IN (${placeholders}) AND sm.status = 'active'
       GROUP BY sm.shipment_id
     ), links AS (
       SELECT shipment_id, COUNT(*) AS linked_product_count
       FROM shipment_product_links
       WHERE shipment_id IN (${placeholders})
       GROUP BY shipment_id
     )
     SELECT s.id AS shipment_id,
            COALESCE(t.tracking_count, 0) AS tracking_count,
            COALESCE(sc.saved_tracking_count, 0) AS saved_tracking_count,
            COALESCE(m.matched_pdf_count, 0) AS matched_pdf_count,
            COALESCE(e.match_evidence_count, 0) AS match_evidence_count,
            COALESCE(l.linked_product_count, 0) AS linked_product_count
     FROM shipments s
     LEFT JOIN tracking t ON t.shipment_id = s.id
     LEFT JOIN saved_counts sc ON sc.shipment_id = s.id
     LEFT JOIN matches m ON m.shipment_id = s.id
     LEFT JOIN evidence e ON e.shipment_id = s.id
     LEFT JOIN links l ON l.shipment_id = s.id
     WHERE s.id IN (${placeholders})`,
  ).all(...uniqueIds, ...uniqueIds, ...uniqueIds, ...uniqueIds, ...uniqueIds, ...uniqueIds) as Array<{
    shipment_id: number;
    tracking_count: number;
    saved_tracking_count: number;
    matched_pdf_count: number;
    match_evidence_count: number;
    linked_product_count: number;
  }>;

  return new Map(rows.map((row) => [row.shipment_id, {
    shipmentId: row.shipment_id,
    trackingCount: row.tracking_count,
    savedMatchedTrackingCount: row.saved_tracking_count,
    unmatchedTrackingCount: Math.max(0, row.tracking_count - row.saved_tracking_count),
    matchedPdfCount: row.matched_pdf_count,
    matchEvidenceCount: row.match_evidence_count,
    linkedProductCount: row.linked_product_count,
  }]));
}

export function readPersistedShipmentMatchSummary(
  shipmentId: number,
  db: Database.Database = getDb(),
): PersistedShipmentMatchSummary {
  return readPersistedShipmentMatchSummaries([shipmentId], db).get(shipmentId) ?? {
    shipmentId,
    trackingCount: 0,
    savedMatchedTrackingCount: 0,
    unmatchedTrackingCount: 0,
    matchedPdfCount: 0,
    matchEvidenceCount: 0,
    linkedProductCount: 0,
  };
}
