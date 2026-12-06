import type Database from 'better-sqlite3';
import { getDb } from './db';
import { normalizeTracking } from './tracking';
import { activeProductShapePredicate } from './active-product-shape';

type Db = Database.Database;
export type EvidenceType = 'automatic_tracking_group' | 'manual_tracking_group';
export interface PdfAlias { raw: string; normalized: string; type: 'waybill' | 'logistics_number'; carrier: string; sectionIndex: number | null }

export function resolveSourceDocumentTrackingAliases(sourceDocumentId: number, db: Db = getDb()) {
  const rows = db.prepare(`
    SELECT waybill_raw raw, waybill_normalized normalized, 'waybill' type, carrier, logistics_section_index sectionIndex
      FROM product_source_logistics WHERE source_document_id = ? AND waybill_normalized != ''
    UNION ALL
    SELECT logistics_number_raw, logistics_number_normalized, 'logistics_number', carrier, logistics_section_index
      FROM product_source_logistics WHERE source_document_id = ? AND logistics_number_normalized != ''
    UNION ALL
    SELECT oi.original_value, oi.normalized_value,
           CASE WHEN oi.type = 'tracking_no' THEN 'waybill' ELSE 'logistics_number' END, '', NULL
      FROM order_identifiers oi JOIN orders o ON o.id = oi.order_id
      WHERE o.document_id = ? AND oi.type IN ('tracking_no','logistics_order_no')
  `).all(sourceDocumentId, sourceDocumentId, sourceDocumentId) as Array<{ raw: string; normalized: string; type: PdfAlias['type']; carrier: string; sectionIndex: number | null }>;
  const unique = new Map<string, PdfAlias>();
  for (const row of rows) {
    const normalized = normalizeTracking(row.normalized || row.raw);
    if (normalized && !unique.has(normalized)) unique.set(normalized, { ...row, normalized });
  }
  const aliases = [...unique.values()];
  return { sourceDocumentId, aliases, uniqueNormalizedAliases: aliases.map((alias) => alias.normalized) };
}

export function findSourceDocumentsByAlias(alias: string, db: Db = getDb()): number[] {
  const normalized = normalizeTracking(alias);
  if (!normalized) return [];
  return (db.prepare(`SELECT DISTINCT source_document_id FROM (
      SELECT source_document_id FROM product_source_logistics WHERE waybill_normalized = ? OR logistics_number_normalized = ?
      UNION ALL
      SELECT o.document_id FROM order_identifiers oi JOIN orders o ON o.id = oi.order_id
       WHERE oi.normalized_value = ? AND oi.type IN ('tracking_no','logistics_order_no')
    ) ORDER BY source_document_id`).all(normalized, normalized, normalized) as Array<{ source_document_id: number }>).
    map((row) => row.source_document_id);
}

export interface AttachResult { matchId: number; createdMatch: boolean; addedProductCount: number; existingProductCount: number; totalProductCount: number; canonicalTrackingId: number; idempotent: boolean }
export function attachSourceDocumentToShipment(input: {
  sourceDocumentId: number; shipmentId: number; evidence: { type: EvidenceType; shipmentTrackingId: number; matchedAlias: string };
}, db: Db = getDb()): AttachResult {
  return db.transaction(() => {
    const shipment = db.prepare(`SELECT workflow_status FROM shipments WHERE id = ?`).get(input.shipmentId) as { workflow_status: string } | undefined;
    if (!shipment) throw new Error('海运单不存在');
    if (shipment.workflow_status === 'completed') throw new Error('海运批次已完成，不能匹配');
    const tracking = db.prepare(`SELECT id FROM shipment_tracking_items WHERE id = ? AND shipment_id = ?`).get(input.evidence.shipmentTrackingId, input.shipmentId) as { id: number } | undefined;
    if (!tracking) throw new Error('实际 Tracking 不属于当前海运批次');
    const aliases = resolveSourceDocumentTrackingAliases(input.sourceDocumentId, db);
    const normalizedAlias = normalizeTracking(input.evidence.matchedAlias);
    if (!normalizedAlias || !aliases.uniqueNormalizedAliases.includes(normalizedAlias)) throw new Error('Tracking 不是该 PDF 的物流标识');
    const insertedMatch = db.prepare(`INSERT OR IGNORE INTO source_document_shipment_matches
      (source_document_id, shipment_id, canonical_shipment_tracking_id) VALUES (?, ?, ?)`).run(input.sourceDocumentId, input.shipmentId, tracking.id);
    const match = db.prepare(`SELECT id, canonical_shipment_tracking_id FROM source_document_shipment_matches
      WHERE source_document_id = ? AND shipment_id = ? AND status = 'active'`).get(input.sourceDocumentId, input.shipmentId) as { id: number; canonical_shipment_tracking_id: number };
    db.prepare(`INSERT OR IGNORE INTO source_document_shipment_match_evidence
      (match_id, source_type, shipment_tracking_id, matched_alias_raw, matched_alias_normalized) VALUES (?, ?, ?, ?, ?)`).run(match.id, input.evidence.type, tracking.id, input.evidence.matchedAlias.trim(), normalizedAlias);
    const products = db.prepare(`SELECT id, order_id, current_quantity, reference_unit_cost_myr FROM products
      WHERE document_id = ? AND ${activeProductShapePredicate('products')} ORDER BY id`).all(input.sourceDocumentId) as Array<{ id: number; order_id: number; current_quantity: number; reference_unit_cost_myr: number | null }>;
    let added = 0; let existing = 0;
    const link = db.prepare(`INSERT OR IGNORE INTO shipment_product_links (shipment_id, product_id, matched_order_id, matched_identifier_id) VALUES (?, ?, ?, NULL)`);
    const receiving = db.prepare(`INSERT OR IGNORE INTO receiving_records
      (shipment_id, product_id, default_quantity, received_quantity, reference_unit_cost_myr, status, candidate_source)
      VALUES (?, ?, ?, ?, ?, 'draft', 'pdf_tracking_group_candidate')`);
    const membership = db.prepare(`INSERT OR IGNORE INTO source_document_shipment_match_products (match_id, product_id) VALUES (?, ?)`);
    for (const product of products) {
      const linked = link.run(input.shipmentId, product.id, product.order_id);
      if (linked.changes) { added += 1; receiving.run(input.shipmentId, product.id, product.current_quantity, product.current_quantity, product.reference_unit_cost_myr); }
      else existing += 1;
      membership.run(match.id, product.id);
    }
    return { matchId: match.id, createdMatch: insertedMatch.changes === 1, addedProductCount: added, existingProductCount: existing, totalProductCount: products.length, canonicalTrackingId: match.canonical_shipment_tracking_id, idempotent: added === 0 };
  })();
}
