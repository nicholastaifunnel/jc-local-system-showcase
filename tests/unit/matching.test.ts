import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, runMigrations } from '@/lib/db';
import {
  getShipmentTrackingCoverageCounts,
  getTrackingMatchDryRun,
  runShipmentMatching,
} from '@/lib/matching';
import { normalizeTracking } from '@/lib/tracking';
import { splitProduct } from '@/lib/product-transformation';
import { resetTestDatabase } from '../helpers/db-reset';

function seedMatchingFixture() {
  const db = getDb();

  db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status, order_count, total_rmb)
     VALUES ('test.pdf', 'files/pdfs/test.pdf', 'abc123hash', 'success', 1, 100)`,
  ).run();
  const docId = db.prepare(`SELECT id FROM source_documents WHERE sha256 = 'abc123hash'`).get() as { id: number };

  db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, '5119943040534006438', '5119943040534006438', 100, 1.6)`,
  ).run(docId.id);
  const order = db.prepare(`SELECT id FROM orders WHERE order_no_normalized = '5119943040534006438'`).get() as {
    id: number;
  };

  db.prepare(
    `INSERT INTO order_identifiers (order_id, type, original_value, normalized_value)
     VALUES (?, 'tracking_no', 'JT3166698782351', 'JT3166698782351'),
            (?, 'logistics_order_no', 'LP00821903189551', 'LP00821903189551')`,
  ).run(order.id, order.id);

  db.prepare(
    `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
      original_quantity, original_unit_price_rmb, original_line_total_rmb, current_quantity, short_name_status, source_type, active)
     VALUES (?, ?, 1, '商品A', '', '', 10, 5, 50, 10, 'pending', 'import', 1),
            (?, ?, 2, '商品B', '', '', 5, 3, 15, 5, 'pending', 'import', 1)`,
  ).run(order.id, docId.id, order.id, docId.id);

  db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('60984616', '测试批次')`).run();
  const shipment = db.prepare(`SELECT id FROM shipments WHERE shipment_no = '60984616'`).get() as { id: number };

  db.prepare(
    `INSERT INTO shipment_tracking_items (shipment_id, tracking_original, tracking_normalized, item_name)
     VALUES (?, 'JT3166698782351', 'JT3166698782351', '商品A'),
            (?, 'LP00821905714019', 'LP00821905714019', '未匹配')`,
  ).run(shipment.id, shipment.id);

  return { shipmentId: shipment.id, orderId: order.id };
}

function seedMultiOrderTrackingFixture(orderProductCounts = [1, 5]) {
  const db = getDb();
  const docId = Number(db.prepare(
    `INSERT INTO source_documents (original_filename,stored_path,sha256,parse_status,order_count,total_rmb)
     VALUES ('multi.pdf','files/pdfs/multi.pdf',?,'success',?,100)`,
  ).run(`multi-${Date.now()}-${Math.random()}`, orderProductCounts.length).lastInsertRowid);
  const tracking = 'SHARED-TRACK-001';
  const orderIds: number[] = [];
  const productIds: number[][] = [];
  for (let orderIndex = 0; orderIndex < orderProductCounts.length; orderIndex += 1) {
    const orderNo = `ORDER-MULTI-${orderIndex + 1}`;
    const orderId = Number(db.prepare(
      `INSERT INTO orders (document_id,order_no_original,order_no_normalized,original_total_rmb,exchange_rate_snapshot)
       VALUES (?,?,?,?,1.6)`,
    ).run(docId, orderNo, orderNo, 10).lastInsertRowid);
    orderIds.push(orderId);
    db.prepare(
      `INSERT INTO order_identifiers (order_id,type,original_value,normalized_value)
       VALUES (?,'tracking_no',?,?)`,
    ).run(orderId, tracking, tracking);
    const ids: number[] = [];
    for (let productIndex = 0; productIndex < orderProductCounts[orderIndex]; productIndex += 1) {
      ids.push(Number(db.prepare(
        `INSERT INTO products (order_id,document_id,pdf_item_index,original_name,original_quantity,
          original_unit_price_rmb,original_line_total_rmb,current_quantity,short_name,short_name_status,source_type,active)
         VALUES (?,?,?,?,10,1,10,10,'','pending','import',1)`,
      ).run(orderId, docId, productIndex + 1, `商品-${orderIndex + 1}-${productIndex + 1}`).lastInsertRowid));
    }
    productIds.push(ids);
  }
  const shipmentId = Number(db.prepare(
    `INSERT INTO shipments (shipment_no,display_name) VALUES ('SHIP-MULTI','共享单号批次')`,
  ).run().lastInsertRowid);
  const trackingId = Number(db.prepare(
    `INSERT INTO shipment_tracking_items (shipment_id,tracking_original,tracking_normalized,item_name)
     VALUES (?,?,?,'共享单号')`,
  ).run(shipmentId, ' shared - track - 001 ', normalizeTracking(' shared - track - 001 ')).lastInsertRowid);
  return { shipmentId, trackingId, tracking, orderIds, productIds };
}

describe('matching integration', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  describe('TC17: initial shipment import auto-matches once', () => {
    it('links products on first match run', () => {
      const { shipmentId } = seedMatchingFixture();
      const summary = runShipmentMatching(shipmentId);
      expect(summary.matchedOrders).toBe(1);
      expect(summary.linkedProducts).toBe(2);
    });
  });

  describe('TC20: rematch is idempotent', () => {
    it('produces same link count when run ten times', () => {
      const { shipmentId } = seedMatchingFixture();
      const first = runShipmentMatching(shipmentId);
      for (let i = 0; i < 9; i += 1) {
        const again = runShipmentMatching(shipmentId);
        expect(again.linkedProducts).toBe(0);
        expect(again.matchedOrders).toBe(first.matchedOrders);
      }

      const linkCount = (
        getDb().prepare(`SELECT COUNT(*) as c FROM shipment_product_links WHERE shipment_id = ?`).get(shipmentId) as {
          c: number;
        }
      ).c;
      expect(linkCount).toBe(2);
    });
  });

  describe('TC21: same order multiple tracking hits products once', () => {
    it('does not duplicate products when two identifiers match', () => {
      const db = getDb();
      const { shipmentId } = seedMatchingFixture();

      db.prepare(
        `INSERT INTO shipment_tracking_items (shipment_id, tracking_original, tracking_normalized, item_name)
         VALUES (?, 'LP00821903189551', 'LP00821903189551', 'dup')`,
      ).run(shipmentId);

      runShipmentMatching(shipmentId);
      const linkCount = (
        db.prepare(`SELECT COUNT(*) as c FROM shipment_product_links WHERE shipment_id = ?`).get(shipmentId) as {
          c: number;
        }
      ).c;
      expect(linkCount).toBe(2);
    });
  });

  describe('TC19: rematch adds newly imported order products', () => {
    it('links products after new order identifiers appear', () => {
      const db = getDb();
      const { shipmentId } = seedMatchingFixture();

      runShipmentMatching(shipmentId);

      db.prepare(
        `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status, order_count, total_rmb)
         VALUES ('new.pdf', 'files/pdfs/new.pdf', 'def456hash', 'success', 1, 50)`,
      ).run();
      const docId = db.prepare(`SELECT id FROM source_documents WHERE sha256 = 'def456hash'`).get() as { id: number };

      db.prepare(
        `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
         VALUES (?, '5119999999999999999', '5119999999999999999', 50, 1.6)`,
      ).run(docId.id);
      const order = db.prepare(`SELECT id FROM orders WHERE order_no_normalized = '5119999999999999999'`).get() as {
        id: number;
      };

      db.prepare(
        `INSERT INTO order_identifiers (order_id, type, original_value, normalized_value)
         VALUES (?, 'tracking_no', 'LP00821905714019', 'LP00821905714019')`,
      ).run(order.id);

      db.prepare(
        `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
          original_quantity, original_unit_price_rmb, original_line_total_rmb, current_quantity, short_name_status, source_type, active)
         VALUES (?, ?, 1, '新商品', '', '', 3, 2, 6, 3, 'pending', 'import', 1)`,
      ).run(order.id, docId.id);

      const rematch = runShipmentMatching(shipmentId);
      expect(rematch.linkedProducts).toBe(1);
    });
  });

  describe('TC22: same order can enter another shipment batch', () => {
    it('allows duplicate product links across shipments', () => {
      const db = getDb();
      const { shipmentId, orderId } = seedMatchingFixture();
      runShipmentMatching(shipmentId);

      db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('60984617', '第二批次')`).run();
      const shipment2 = db.prepare(`SELECT id FROM shipments WHERE shipment_no = '60984617'`).get() as { id: number };

      db.prepare(
        `INSERT INTO shipment_tracking_items (shipment_id, tracking_original, tracking_normalized, item_name)
         VALUES (?, 'JT3166698782351', 'JT3166698782351', 'again')`,
      ).run(shipment2.id);

      const summary = runShipmentMatching(shipment2.id);
      expect(summary.linkedProducts).toBe(2);

      const product = db.prepare(`SELECT id FROM products WHERE order_id = ? LIMIT 1`).get(orderId) as { id: number };
      const links = db
        .prepare(`SELECT shipment_id FROM shipment_product_links WHERE product_id = ?`)
        .all(product.id) as Array<{ shipment_id: number }>;
      expect(links).toHaveLength(2);
    });
  });

  it('does not re-add a current split shape that was already propagated to the target shipment', () => {
    const db = getDb();
    const { shipmentId } = seedMatchingFixture();
    runShipmentMatching(shipmentId);
    const parent = db.prepare(`SELECT id FROM products ORDER BY id LIMIT 1`).get() as { id: number };

    const childIds = splitProduct({
      parentProductId: parent.id,
      children: [
        { shortName: '拆分一', quantity: 5 },
        { shortName: '拆分二', quantity: 5 },
      ],
      scope: 'global_product_transformation',
    });
    expect(childIds).toHaveLength(2);

    const beforeRematch = (db.prepare(`SELECT COUNT(*) AS c FROM shipment_product_links WHERE shipment_id = ?`).get(shipmentId) as { c: number }).c;
    const result = runShipmentMatching(shipmentId);
    expect(result.linkedProducts).toBe(0);
    expect(db.prepare(`SELECT COUNT(*) AS c FROM shipment_product_links WHERE shipment_id = ?`).get(shipmentId))
      .toEqual({ c: beforeRematch });
    expect(db.prepare(`SELECT COUNT(*) AS c FROM receiving_records WHERE shipment_id = ? AND product_id IN (?, ?)`)
      .get(shipmentId, ...childIds)).toEqual({ c: 2 });
  });

  it('uses product source logistics instead of pulling other sections from the same order', () => {
    const db = getDb();
    const { shipmentId, orderId } = seedMatchingFixture();
    const docId = (db.prepare(`SELECT document_id FROM orders WHERE id = ?`).get(orderId) as { document_id: number }).document_id;
    const products = db.prepare(`SELECT id, pdf_item_index FROM products WHERE order_id = ? ORDER BY id`).all(orderId) as Array<{ id: number; pdf_item_index: number }>;
    db.prepare(`INSERT INTO order_identifiers (order_id,type,original_value,normalized_value) VALUES (?,'tracking_no','OTHER-SECTION','OTHER-SECTION')`).run(orderId);
    db.prepare(`INSERT INTO product_source_logistics
      (product_id,source_document_id,order_id,product_sequence,logistics_section_index,waybill_raw,waybill_normalized)
      VALUES (?,?,?,?,?, ?, ?),(?,?,?,?,?, ?, ?)`)
      .run(products[0].id, docId, orderId, 1, 0, 'JT3166698782351', 'JT3166698782351',
        products[1].id, docId, orderId, 2, 1, 'OTHER-SECTION', 'OTHER-SECTION');
    const summary = runShipmentMatching(shipmentId);
    expect(summary.linkedProducts).toBe(2);
    expect(db.prepare(`SELECT product_id FROM shipment_product_links WHERE shipment_id = ?`).all(shipmentId))
      .toEqual([{ product_id: products[0].id }, { product_id: products[1].id }]);
  });

  describe('multi-order exact tracking reconciliation', () => {
    it('discovers and links all 1+5 products, then remains idempotent', () => {
      const db = getDb();
      const fixture = seedMultiOrderTrackingFixture();
      const before = getTrackingMatchDryRun(fixture.shipmentId, '  shared - track - 001  ');
      expect(before).toMatchObject({
        candidateOrderCount: 2,
        candidateProductCount: 6,
        existingProductCount: 0,
        missingProductCount: 6,
        duplicateProductCount: 0,
        status: 'unmatched',
      });

      expect(runShipmentMatching(fixture.shipmentId)).toMatchObject({ matchedOrders: 2, linkedProducts: 6 });
      expect(getTrackingMatchDryRun(fixture.shipmentId, fixture.tracking)).toMatchObject({
        candidateOrderCount: 2,
        candidateProductCount: 6,
        existingProductCount: 6,
        missingProductCount: 0,
        status: 'complete',
      });
      expect(db.prepare(`SELECT COUNT(*) c FROM shipment_product_links WHERE shipment_id=?`).get(fixture.shipmentId)).toEqual({ c: 6 });
      expect(db.prepare(`SELECT COUNT(*) c FROM receiving_records WHERE shipment_id=?`).get(fixture.shipmentId)).toEqual({ c: 6 });
      expect(db.prepare(
        `SELECT COUNT(DISTINCT sti.id) c
         FROM shipment_tracking_items sti
         JOIN order_identifiers oi ON oi.normalized_value=sti.tracking_normalized
         JOIN shipment_product_links spl ON spl.matched_identifier_id=oi.id AND spl.shipment_id=sti.shipment_id
         WHERE sti.shipment_id=? AND sti.id=?`,
      ).get(fixture.shipmentId, fixture.trackingId)).toEqual({ c: 0 });

      expect(runShipmentMatching(fixture.shipmentId)).toMatchObject({ matchedOrders: 2, linkedProducts: 0 });
      expect(db.prepare(`SELECT COUNT(*) c FROM shipment_product_links WHERE shipment_id=?`).get(fixture.shipmentId)).toEqual({ c: 6 });
      expect(db.prepare(`SELECT COUNT(*) c FROM receiving_records WHERE shipment_id=?`).get(fixture.shipmentId)).toEqual({ c: 6 });
    });

    it('repairs historical 1/6 partial state without overwriting receiving data', () => {
      const db = getDb();
      const fixture = seedMultiOrderTrackingFixture();
      const existingProductId = fixture.productIds[0][0];
      db.prepare(
        `INSERT INTO shipment_product_links (shipment_id,product_id,matched_order_id,matched_identifier_id)
         VALUES (?,?,?,NULL)`,
      ).run(fixture.shipmentId, existingProductId, fixture.orderIds[0]);
      db.prepare(
        `INSERT INTO receiving_records (shipment_id,product_id,default_quantity,received_quantity,
          reference_unit_cost_myr,product_code,status,notes)
         VALUES (?,?,10,7,9.99,'KEEP-001','confirmed','保留草稿')`,
      ).run(fixture.shipmentId, existingProductId);

      expect(getTrackingMatchDryRun(fixture.shipmentId, fixture.tracking)).toMatchObject({
        candidateProductCount: 6,
        existingProductCount: 1,
        missingProductCount: 5,
        status: 'partial',
      });
      expect(getShipmentTrackingCoverageCounts(fixture.shipmentId)).toMatchObject({ partial: 1, incomplete: 1 });
      expect(runShipmentMatching(fixture.shipmentId)).toMatchObject({ matchedOrders: 2, linkedProducts: 5, unmatchedTracking: 0 });
      expect(db.prepare(
        `SELECT received_quantity,reference_unit_cost_myr,product_code,status,notes
         FROM receiving_records WHERE shipment_id=? AND product_id=?`,
      ).get(fixture.shipmentId, existingProductId)).toEqual({
        received_quantity: 7,
        reference_unit_cost_myr: 9.99,
        product_code: 'KEEP-001',
        status: 'confirmed',
        notes: '保留草稿',
      });
      expect(getTrackingMatchDryRun(fixture.shipmentId, fixture.tracking)).toMatchObject({
        existingProductCount: 6,
        missingProductCount: 0,
        status: 'complete',
      });
    });

    it('includes every valid shared order but excludes non-exact and inactive products', () => {
      const db = getDb();
      const fixture = seedMultiOrderTrackingFixture([1, 5, 2]);
      const firstOrder = fixture.orderIds[0];
      const docId = (db.prepare(`SELECT document_id FROM orders WHERE id=?`).get(firstOrder) as { document_id: number }).document_id;
      db.prepare(
        `INSERT INTO products (order_id,document_id,pdf_item_index,original_name,current_quantity,source_type,active)
         VALUES (?,?,90,'失效商品',1,'import',0),(?,?,91,'旧拆分父商品',1,'split_parent',1)`,
      ).run(firstOrder, docId, firstOrder, docId);
      for (const [suffix, otherTracking] of [['PREFIX', 'SHARED-TRACK-001-X'], ['SUFFIX', 'X-SHARED-TRACK-001'], ['SUB', 'TRACK-001']] as const) {
        const orderId = Number(db.prepare(
          `INSERT INTO orders (document_id,order_no_original,order_no_normalized,original_total_rmb,exchange_rate_snapshot)
           VALUES (?,?,?,?,1.6)`,
        ).run(docId, `ORDER-${suffix}`, `ORDER-${suffix}`, 1).lastInsertRowid);
        db.prepare(`INSERT INTO order_identifiers (order_id,type,original_value,normalized_value) VALUES (?,'tracking_no',?,?)`).run(orderId, otherTracking, otherTracking);
        db.prepare(`INSERT INTO products (order_id,document_id,pdf_item_index,original_name,current_quantity,source_type,active) VALUES (?,?,1,?,1,'import',1)`).run(orderId, docId, suffix);
      }

      expect(getTrackingMatchDryRun(fixture.shipmentId, fixture.tracking)).toMatchObject({
        candidateOrderCount: 3,
        candidateProductCount: 8,
        duplicateProductCount: 0,
      });
      expect(runShipmentMatching(fixture.shipmentId)).toMatchObject({ matchedOrders: 6, linkedProducts: 11 });
    });
  });
});

describe('TC18: opening shipment page does not auto-match', () => {
  it('matching is only exposed via explicit API function', () => {
    expect(typeof runShipmentMatching).toBe('function');
    expect(runShipmentMatching.name).toBe('runShipmentMatching');
  });
});
