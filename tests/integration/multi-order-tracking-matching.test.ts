import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, runMigrations } from '@/lib/db';
import { getTrackingMatchDryRun, runShipmentMatching } from '@/lib/matching';
import { resetTestDatabase } from '../helpers/db-reset';

function seedOnePlusFive() {
  const db = getDb();
  const documentId = Number(db.prepare(
    `INSERT INTO source_documents (original_filename,stored_path,sha256,parse_status,order_count,total_rmb)
     VALUES ('shared.pdf','files/pdfs/shared.pdf',?,'success',2,60)`,
  ).run(`shared-${Date.now()}`).lastInsertRowid);
  const orderIds: number[] = [];
  const productIds: number[][] = [];
  for (const [orderIndex, count] of [1, 5].entries()) {
    const orderNo = `SHARED-ORDER-${orderIndex + 1}`;
    const orderId = Number(db.prepare(
      `INSERT INTO orders (document_id,order_no_original,order_no_normalized,original_total_rmb,exchange_rate_snapshot)
       VALUES (?,?,?,?,1.6)`,
    ).run(documentId, orderNo, orderNo, count * 10).lastInsertRowid);
    orderIds.push(orderId);
    db.prepare(
      `INSERT INTO order_identifiers (order_id,type,original_value,normalized_value)
       VALUES (?,'tracking_no','TRACK-SHARED-6','TRACK-SHARED-6')`,
    ).run(orderId);
    const ids: number[] = [];
    for (let index = 0; index < count; index += 1) {
      ids.push(Number(db.prepare(
        `INSERT INTO products (order_id,document_id,pdf_item_index,original_name,original_quantity,
          original_unit_price_rmb,original_line_total_rmb,current_quantity,source_type,active)
         VALUES (?,?,?,?,10,1,10,10,'import',1)`,
      ).run(orderId, documentId, index + 1, `商品-${orderIndex}-${index}`).lastInsertRowid));
    }
    productIds.push(ids);
  }
  const shipmentId = Number(db.prepare(
    `INSERT INTO shipments (shipment_no,display_name) VALUES ('SHIP-SHARED-6','隔离验收')`,
  ).run().lastInsertRowid);
  const trackingId = Number(db.prepare(
    `INSERT INTO shipment_tracking_items (shipment_id,tracking_original,tracking_normalized,item_name)
     VALUES (?,'TRACK-SHARED-6','TRACK-SHARED-6','共享订单')`,
  ).run(shipmentId).lastInsertRowid);
  return { shipmentId, trackingId, orderIds, productIds };
}

describe('same Tracking across independent orders', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('matches 1+5 products into one shipment Tracking and is idempotent', () => {
    const db = getDb();
    const fixture = seedOnePlusFive();
    expect(getTrackingMatchDryRun(fixture.shipmentId, 'TRACK-SHARED-6')).toMatchObject({
      candidateOrderCount: 2,
      candidateProductCount: 6,
      existingProductCount: 0,
      missingProductCount: 6,
      status: 'unmatched',
    });
    expect(runShipmentMatching(fixture.shipmentId)).toMatchObject({ matchedOrders: 2, linkedProducts: 6 });
    expect(db.prepare(`SELECT COUNT(*) c FROM shipment_product_links WHERE shipment_id=?`).get(fixture.shipmentId)).toEqual({ c: 6 });
    expect(db.prepare(`SELECT COUNT(*) c FROM receiving_records WHERE shipment_id=?`).get(fixture.shipmentId)).toEqual({ c: 6 });
    expect(runShipmentMatching(fixture.shipmentId)).toMatchObject({ matchedOrders: 2, linkedProducts: 0 });
    expect(db.prepare(`SELECT COUNT(*) c FROM shipment_product_links WHERE shipment_id=?`).get(fixture.shipmentId)).toEqual({ c: 6 });
    expect(db.prepare(`SELECT COUNT(*) c FROM receiving_records WHERE shipment_id=?`).get(fixture.shipmentId)).toEqual({ c: 6 });
  });

  it('fills historical 1/6 while preserving receiving and manual-pull audit data', () => {
    const db = getDb();
    const fixture = seedOnePlusFive();
    const existingProduct = fixture.productIds[0][0];
    db.prepare(`INSERT INTO shipment_product_links (shipment_id,product_id,matched_order_id) VALUES (?,?,?)`)
      .run(fixture.shipmentId, existingProduct, fixture.orderIds[0]);
    db.prepare(
      `INSERT INTO receiving_records (shipment_id,product_id,default_quantity,received_quantity,
        reference_unit_cost_myr,product_code,status,notes)
       VALUES (?,?,10,8,12.34,'PRESERVE','confirmed','用户资料')`,
    ).run(fixture.shipmentId, existingProduct);
    const manualTarget = Number(db.prepare(
      `INSERT INTO shipment_tracking_items (shipment_id,tracking_original,tracking_normalized,item_name)
       VALUES (?,'ACTUAL-MANUAL','ACTUAL-MANUAL','人工目标')`,
    ).run(fixture.shipmentId).lastInsertRowid);
    const pullId = Number(db.prepare(
      `INSERT INTO shipment_manual_order_pulls
       (shipment_id,target_tracking_id,target_tracking_raw,source_pdf_tracking_raw,
        source_pdf_tracking_normalized,order_id,status)
       VALUES (?,?,'ACTUAL-MANUAL','TRACK-SHARED-6','TRACK-SHARED-6',?,'active')`,
    ).run(fixture.shipmentId, manualTarget, fixture.orderIds[0]).lastInsertRowid);
    db.prepare(
      `INSERT INTO shipment_manual_order_pull_products
       (pull_id,shipment_id,target_tracking_id,product_id) VALUES (?,?,?,?)`,
    ).run(pullId, fixture.shipmentId, manualTarget, existingProduct);

    expect(getTrackingMatchDryRun(fixture.shipmentId, 'TRACK-SHARED-6')).toMatchObject({
      existingProductCount: 1,
      missingProductCount: 5,
      status: 'partial',
    });
    expect(runShipmentMatching(fixture.shipmentId)).toMatchObject({ linkedProducts: 5 });
    expect(db.prepare(
      `SELECT received_quantity,reference_unit_cost_myr,product_code,status,notes
       FROM receiving_records WHERE shipment_id=? AND product_id=?`,
    ).get(fixture.shipmentId, existingProduct)).toEqual({
      received_quantity: 8,
      reference_unit_cost_myr: 12.34,
      product_code: 'PRESERVE',
      status: 'confirmed',
      notes: '用户资料',
    });
    expect(db.prepare(`SELECT status FROM shipment_manual_order_pulls WHERE id=?`).get(pullId)).toEqual({ status: 'active' });
    expect(db.prepare(`SELECT COUNT(*) c FROM shipment_manual_order_pull_products WHERE pull_id=?`).get(pullId)).toEqual({ c: 1 });
    expect(getTrackingMatchDryRun(fixture.shipmentId, 'TRACK-SHARED-6')).toMatchObject({
      existingProductCount: 6,
      missingProductCount: 0,
      status: 'complete',
    });
  });
});
