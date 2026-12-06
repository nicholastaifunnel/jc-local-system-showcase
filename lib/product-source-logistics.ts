import type Database from 'better-sqlite3';
import { normalizeTracking } from './tracking';

export interface ProductSourceLogisticsInput {
  productId: number;
  sourceDocumentId: number;
  orderId: number;
  productSequence: number;
  logisticsSectionIndex?: number | null;
  sourceCarrier?: string | null;
  sourceWaybill?: string | null;
  sourceLogisticsNumber?: string | null;
}

/** Persists only the parser-proven section for a product; never derives from order identifiers. */
export function persistProductSourceLogistics(db: Database.Database, input: ProductSourceLogisticsInput): boolean {
  if (input.logisticsSectionIndex == null) return false;
  const waybill = input.sourceWaybill?.trim() ?? '';
  const logisticsNumber = input.sourceLogisticsNumber?.trim() ?? '';
  if (!waybill && !logisticsNumber) return false;
  db.prepare(`INSERT INTO product_source_logistics
    (product_id, source_document_id, order_id, product_sequence, logistics_section_index,
     carrier, waybill_raw, waybill_normalized, logistics_number_raw, logistics_number_normalized, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(product_id, source_document_id, logistics_section_index) DO UPDATE SET
      carrier = excluded.carrier, waybill_raw = excluded.waybill_raw,
      waybill_normalized = excluded.waybill_normalized,
      logistics_number_raw = excluded.logistics_number_raw,
      logistics_number_normalized = excluded.logistics_number_normalized, updated_at = datetime('now')`
  ).run(input.productId, input.sourceDocumentId, input.orderId, input.productSequence,
    input.logisticsSectionIndex, input.sourceCarrier?.trim() ?? '', waybill, normalizeTracking(waybill),
    logisticsNumber, normalizeTracking(logisticsNumber));
  return true;
}
