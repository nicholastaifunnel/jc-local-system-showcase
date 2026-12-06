import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, runMigrations } from '@/lib/db';
import { resetTestDatabase } from '../helpers/db-reset';
import { findOrdersByPdfTracking, pullWholeOrders } from '@/lib/manual-whole-order-pull';
import { runShipmentMatching } from '@/lib/matching';

function seed() {
  const db = getDb();
  const doc = Number(db.prepare(`INSERT INTO source_documents(original_filename,stored_path,sha256,parse_status,order_count,total_rmb) VALUES ('multi.pdf','x',?,'success',2,1)`).run(`pdf-${Date.now()}`).lastInsertRowid);
  const order = Number(db.prepare(`INSERT INTO orders(document_id,order_no_original,order_no_normalized,original_total_rmb,exchange_rate_snapshot) VALUES (?,'A','A',1,1)`).run(doc).lastInsertRowid);
  db.prepare(`INSERT INTO order_identifiers(order_id,type,original_value,normalized_value) VALUES (?,'tracking_no','PDF-001','PDF-001'),(?,'logistics_order_no','LP-001','LP-001')`).run(order, order);
  for (let i=1;i<=2;i++) db.prepare(`INSERT INTO products(order_id,document_id,pdf_item_index,original_name,current_quantity,source_type,active) VALUES (?,?,?, ?,1,'import',1)`).run(order,doc,i,`P${i}`);
  const shipment = Number(db.prepare(`INSERT INTO shipments(shipment_no,workflow_status) VALUES ('S','in_progress')`).run().lastInsertRowid);
  const tracking = Number(db.prepare(`INSERT INTO shipment_tracking_items(shipment_id,tracking_original,tracking_normalized) VALUES (?,'ACTUAL-1','ACTUAL-1')`).run(shipment).lastInsertRowid);
  return { doc, shipment, tracking };
}
describe('manual whole-PDF pull', () => {
  beforeEach(() => { resetTestDatabase(); runMigrations(); });
  it('attaches one PDF once, incrementally and idempotently', () => {
    const { doc, shipment, tracking } = seed();
    expect(findOrdersByPdfTracking(shipment, 'LP-001').orders.map((row) => row.id)).toEqual([doc]);
    expect(pullWholeOrders({ shipmentId: shipment, targetTrackingId: tracking, sourcePdfTracking: 'PDF-001', orderIds: [doc] })).toMatchObject({ productCount: 2 });
    expect(pullWholeOrders({ shipmentId: shipment, targetTrackingId: tracking, sourcePdfTracking: 'LP-001', orderIds: [doc] })).toMatchObject({ productCount: 0, idempotent: true });
    expect(dbCount('shipment_product_links', shipment)).toBe(2); expect(dbCount('receiving_records', shipment)).toBe(2);
  });
  it('converges automatic and manual evidence without duplicate products', () => {
    const { doc, shipment, tracking } = seed(); const db = getDb();
    db.prepare(`UPDATE shipment_tracking_items SET tracking_original='PDF-001',tracking_normalized='PDF-001' WHERE id=?`).run(tracking);
    expect(runShipmentMatching(shipment).linkedProducts).toBe(2);
    expect(pullWholeOrders({ shipmentId: shipment, targetTrackingId: tracking, sourcePdfTracking: 'LP-001', orderIds: [doc] }).productCount).toBe(0);
    expect(dbCount('shipment_product_links', shipment)).toBe(2); expect(dbCount('receiving_records', shipment)).toBe(2);
    expect(db.prepare(`SELECT COUNT(*) c FROM source_document_shipment_match_evidence`).get()).toEqual({ c: 2 });
  });
});
function dbCount(table: 'shipment_product_links' | 'receiving_records', shipmentId: number) { return (getDb().prepare(`SELECT COUNT(*) c FROM ${table} WHERE shipment_id=?`).get(shipmentId) as { c: number }).c; }
