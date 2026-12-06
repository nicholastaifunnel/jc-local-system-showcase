import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, runMigrations } from '@/lib/db';
import { resetTestDatabase } from '../helpers/db-reset';
import { createBundle, splitProduct } from '@/lib/product-transformation';
import { cancelTransformation } from '@/lib/transformation-cancel';
import { COMPLETED_SHIPMENT_WRITE_ERROR } from '@/lib/shipment-workflow';
import { POST as cancelTransformationRoute } from '@/app/api/products/transformations/cancel/route';
import { applyQuantityUpdate } from '@/lib/product-quantity';
import { moveReceivingToRestock, setRestockStatus } from '@/lib/restock';
import { attachSourceDocumentToShipment } from '@/lib/pdf-shipment-matching';

function seedBundleTest() {
  const db = getDb();
  db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status)
     VALUES ('b.pdf', 'files/pdfs/b.pdf', 'bundlehash', 'success')`,
  ).run();
  const doc = db.prepare(`SELECT id FROM source_documents`).get() as { id: number };
  db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, '5222222222222222222', '5222222222222222222', 100, 1.6)`,
  ).run(doc.id);
  const order = db.prepare(`SELECT id FROM orders`).get() as { id: number };
  db.prepare(
    `INSERT INTO order_identifiers (order_id, type, original_value, normalized_value)
     VALUES (?, 'tracking_no', 'TRACKB001', 'TRACKB001')`,
  ).run(order.id);

  const insertProduct = (name: string, qty: number, short: string) => {
    const r = db
      .prepare(
        `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
          original_quantity, current_quantity, original_unit_price_rmb, original_line_total_rmb,
          reference_unit_cost_myr, short_name, short_name_status, source_type, active)
         VALUES (?, ?, 1, ?, '', '', ?, ?, 10, 100, 2, ?, 'completed', 'import', 1)`,
      )
      .run(order.id, doc.id, name, qty, qty, short);
    return Number(r.lastInsertRowid);
  };

  const p1 = insertProduct('组件甲', 10, '甲');
  const p2 = insertProduct('组件乙', 10, '乙');

  db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('80001', '测试')`).run();
  const shipment = db.prepare(`SELECT id FROM shipments`).get() as { id: number };
  db.prepare(
    `INSERT INTO shipment_tracking_items (shipment_id, tracking_original, tracking_normalized)
     VALUES (?, 'TRACKB001', 'TRACKB001')`,
  ).run(shipment.id);

  return { productIds: [p1, p2], shipmentId: shipment.id };
}

describe('bundle field mapping and cancel', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('maps bundle name and quantity to product fields', () => {
    const { productIds } = seedBundleTest();
    const bundleId = createBundle({
      scope: 'global_product_transformation',
      shortName: '测试配套',
      components: [
        { productId: productIds[0], quantityPerBundle: 1 },
        { productId: productIds[1], quantityPerBundle: 1 },
      ],
    });
    const db = getDb();
    const bundle = db.prepare(`SELECT original_name, short_name, current_quantity FROM products WHERE id = ?`).get(bundleId) as {
      original_name: string;
      short_name: string;
      current_quantity: number;
    };
    expect(bundle.original_name).toBe('测试配套');
    expect(bundle.short_name).toBe('测试配套');
    expect(bundle.current_quantity).toBe(10);

    const rr = db
      .prepare(`SELECT default_quantity, received_quantity FROM receiving_records WHERE product_id = ?`)
      .get(bundleId) as { default_quantity: number; received_quantity: number };
    expect(rr.default_quantity).toBe(10);
    expect(rr.received_quantity).toBe(10);
  });

  it('cancels global bundle and restores components', () => {
    const { productIds } = seedBundleTest();
    const bundleId = createBundle({
      scope: 'global_product_transformation',
      shortName: '测试配套A',
      bundleQuantity: 5,
      components: [
        { productId: productIds[0], quantityPerBundle: 2 },
        { productId: productIds[1], quantityPerBundle: 2 },
      ],
    });
    const db = getDb();
    cancelTransformation({ productId: bundleId });

    const compA = db.prepare(`SELECT current_quantity, active FROM products WHERE id = ?`).get(productIds[0]) as {
      current_quantity: number;
      active: number;
    };
    expect(compA.current_quantity).toBe(10);
    expect(compA.active).toBe(1);

    const bundle = db.prepare(`SELECT active FROM products WHERE id = ?`).get(bundleId) as { active: number };
    expect(bundle.active).toBe(0);

    const tx = db.prepare(`SELECT status FROM product_transformations WHERE result_product_id = ?`).get(bundleId) as {
      status: string;
    };
    expect(tx.status).toBe('cancelled');
  });

  it('cancels global split from any child and restores parent', () => {
    const { productIds } = seedBundleTest();
    const parentId = productIds[0];
    const childIds = splitProduct({
      parentProductId: parentId,
      scope: 'global_product_transformation',
      children: [
        { shortName: '子一', quantity: 5 },
        { shortName: '子二', quantity: 5 },
      ],
    });

    cancelTransformation({ productId: childIds[1] });

    const db = getDb();
    const parent = db.prepare(`SELECT active, current_quantity, source_type FROM products WHERE id = ?`).get(parentId) as {
      active: number;
      current_quantity: number;
      source_type: string;
    };
    expect(parent.active).toBe(1);
    expect(parent.current_quantity).toBe(10);
    expect(parent.source_type).toBe('import');

    for (const cid of childIds) {
      const child = db.prepare(`SELECT active FROM products WHERE id = ?`).get(cid) as { active: number };
      expect(child.active).toBe(0);
    }
  });

  it('blocks a split before conversion when the parent already has a product code', () => {
    const { productIds, shipmentId } = seedBundleTest();
    const parentId = productIds[0];
    const db = getDb();
    db.prepare(
      `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, product_code, status)
       VALUES (?, ?, 10, 10, 'PARENT01', 'draft')`,
    ).run(shipmentId, parentId);

    expect(() => splitProduct({
      parentProductId: parentId,
      scope: 'global_product_transformation',
      children: [
        { shortName: '子A', quantity: 5 },
        { shortName: '子B', quantity: 5 },
      ],
    })).toThrow('已有编号');

    const parent = db.prepare(`SELECT active FROM products WHERE id = ?`).get(parentId) as { active: number };
    expect(parent.active).toBe(1);
  });

  it('rejects a completed shipment with a confirmed split result and changes nothing', () => {
    const { productIds, shipmentId } = seedBundleTest();
    const childIds = splitProduct({
      parentProductId: productIds[0],
      scope: 'global_product_transformation',
      children: [{ shortName: '子一', quantity: 5 }, { shortName: '子二', quantity: 5 }],
    });
    const db = getDb();
    db.prepare(`UPDATE receiving_records SET status = 'confirmed', confirmed_at = datetime('now') WHERE product_id = ?`).run(childIds[0]);
    db.prepare(`UPDATE shipments SET workflow_status = 'completed', completed_at = datetime('now') WHERE id = ?`).run(shipmentId);
    const before = cancellationState(childIds[0]);

    expect(() => cancelTransformation({ productId: childIds[0] })).toThrow(COMPLETED_SHIPMENT_WRITE_ERROR);
    expect(cancellationState(childIds[0])).toEqual(before);
  });

  it('rejects a completed shipment for a bundle even when request shipmentId is omitted', () => {
    const { productIds, shipmentId } = seedBundleTest();
    const bundleId = createBundle({
      scope: 'global_product_transformation',
      components: productIds.map((productId) => ({ productId, quantityPerBundle: 1 })),
    });
    const db = getDb();
    db.prepare(`UPDATE shipments SET workflow_status = 'completed', completed_at = datetime('now') WHERE id = ?`).run(shipmentId);
    const before = cancellationState(bundleId);

    expect(() => cancelTransformation({ productId: bundleId })).toThrow(COMPLETED_SHIPMENT_WRITE_ERROR);
    expect(cancellationState(bundleId)).toEqual(before);
  });

  it('does not trust an unrelated writable shipmentId when the actual shipment is completed', () => {
    const { productIds, shipmentId } = seedBundleTest();
    const childIds = splitProduct({
      parentProductId: productIds[0],
      scope: 'global_product_transformation',
      children: [{ shortName: '子甲', quantity: 5 }, { shortName: '子乙', quantity: 5 }],
    });
    const db = getDb();
    const unrelated = Number(db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('80002', '无关')`).run().lastInsertRowid);
    db.prepare(`UPDATE shipments SET workflow_status = 'completed', completed_at = datetime('now') WHERE id = ?`).run(shipmentId);

    expect(() => cancelTransformation({
      productId: childIds[0],
      scope: 'shipment_scoped_transformation',
      shipmentId: unrelated,
    })).toThrow(COMPLETED_SHIPMENT_WRITE_ERROR);
    expect((db.prepare(`SELECT status FROM product_transformations`).get() as { status: string }).status).toBe('active');
  });

  it('checks every affected shipment and rolls back none when one is completed', () => {
    const { productIds } = seedBundleTest();
    const db = getDb();
    const secondShipment = Number(db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('80003', '第二批')`).run().lastInsertRowid);
    db.prepare(`INSERT INTO shipment_tracking_items (shipment_id, tracking_original, tracking_normalized) VALUES (?, 'TRACKB001', 'TRACKB001')`).run(secondShipment);
    const bundleId = createBundle({
      scope: 'global_product_transformation',
      components: productIds.map((productId) => ({ productId, quantityPerBundle: 1 })),
    });
    db.prepare(`UPDATE shipments SET workflow_status = 'completed', completed_at = datetime('now') WHERE id = ?`).run(secondShipment);
    const before = cancellationState(bundleId);

    expect(() => cancelTransformation({ productId: bundleId })).toThrow(COMPLETED_SHIPMENT_WRITE_ERROR);
    expect(cancellationState(bundleId)).toEqual(before);
  });

  it('checks a later-added affected shipment and Receiving row', () => {
    const { productIds } = seedBundleTest();
    const childIds = splitProduct({
      parentProductId: productIds[0],
      scope: 'global_product_transformation',
      children: [{ shortName: '后来一', quantity: 4 }, { shortName: '后来二', quantity: 6 }],
    });
    const db = getDb();
    const laterShipment = Number(db.prepare(`INSERT INTO shipments (shipment_no, display_name, workflow_status) VALUES ('80004', '后来批次', 'completed')`).run().lastInsertRowid);
    db.prepare(`INSERT INTO shipment_product_links (shipment_id, product_id) VALUES (?, ?)`).run(laterShipment, childIds[0]);
    db.prepare(`INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, status) VALUES (?, ?, 4, 4, 'draft')`).run(laterShipment, childIds[0]);

    expect(() => cancelTransformation({ productId: childIds[0] })).toThrow(COMPLETED_SHIPMENT_WRITE_ERROR);
    expect((db.prepare(`SELECT status FROM product_transformations`).get() as { status: string }).status).toBe('active');
  });

  it('never silently deletes a confirmed result on an in-progress shipment', () => {
    const { productIds } = seedBundleTest();
    const bundleId = createBundle({
      scope: 'global_product_transformation',
      components: productIds.map((productId) => ({ productId, quantityPerBundle: 1 })),
    });
    const db = getDb();
    const receiving = db.prepare(`SELECT id FROM receiving_records WHERE product_id = ?`).get(bundleId) as { id: number };
    db.prepare(`UPDATE receiving_records SET status = 'confirmed', confirmed_at = '2026-09-11 10:00:00' WHERE id = ?`).run(receiving.id);

    expect(() => cancelTransformation({ productId: bundleId })).toThrow('请先使用现有取消确认/处理流程');
    expect(db.prepare(`SELECT status, confirmed_at FROM receiving_records WHERE id = ?`).get(receiving.id)).toEqual({
      status: 'confirmed',
      confirmed_at: '2026-09-11 10:00:00',
    });
  });

  it('restores a safe split product, Receiving, cost, image, source type, and code snapshot exactly', () => {
    const { productIds, shipmentId } = seedBundleTest();
    const parentId = productIds[0];
    const db = getDb();
    db.prepare(`INSERT INTO shipment_product_links (shipment_id, product_id) VALUES (?, ?)`).run(shipmentId, parentId);
    db.prepare(
      `INSERT INTO receiving_records
       (shipment_id, product_id, default_quantity, received_quantity, reference_unit_cost_myr, product_code, status)
       VALUES (?, ?, 10, 10, 2, NULL, 'draft')`,
    ).run(shipmentId, parentId);
    const imageId = Number(db.prepare(
      `INSERT INTO product_images (product_id, stored_path, original_filename, sha256, status, active)
       VALUES (?, 'files/images/source.jpg', 'source.jpg', 'source-image', 'active', 1)`,
    ).run(parentId).lastInsertRowid);
    const before = db.prepare(
      `SELECT active, current_quantity, reference_unit_cost_myr, source_type, short_name, live_name_suffix, original_name, parent_product_id
       FROM products WHERE id = ?`,
    ).get(parentId);
    const beforeReceiving = db.prepare(
      `SELECT default_quantity, received_quantity, reference_unit_cost_myr, product_code, status, confirmed_at
       FROM receiving_records WHERE shipment_id = ? AND product_id = ?`,
    ).get(shipmentId, parentId);
    const childIds = splitProduct({
      parentProductId: parentId,
      scope: 'global_product_transformation',
      children: [{ shortName: '完整一', quantity: 3 }, { shortName: '完整二', quantity: 7 }],
    });

    cancelTransformation({ productId: childIds[0] });

    expect(db.prepare(
      `SELECT active, current_quantity, reference_unit_cost_myr, source_type, short_name, live_name_suffix, original_name, parent_product_id
       FROM products WHERE id = ?`,
    ).get(parentId)).toEqual(before);
    expect(db.prepare(
      `SELECT default_quantity, received_quantity, reference_unit_cost_myr, product_code, status, confirmed_at
       FROM receiving_records WHERE shipment_id = ? AND product_id = ?`,
    ).get(shipmentId, parentId)).toEqual(beforeReceiving);
    expect(db.prepare(`SELECT product_id, active, status FROM product_images WHERE id = ?`).get(imageId)).toEqual({
      product_id: parentId,
      active: 1,
      status: 'active',
    });
  });

  it('allows restoration of an unchanged original confirmed snapshot', () => {
    const { productIds, shipmentId } = seedBundleTest();
    const parentId = productIds[0];
    const db = getDb();
    db.prepare(`INSERT INTO shipment_product_links (shipment_id, product_id) VALUES (?, ?)`).run(shipmentId, parentId);
    const originalReceivingId = Number(db.prepare(
      `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, status)
       VALUES (?, ?, 10, 10, 'draft')`,
    ).run(shipmentId, parentId).lastInsertRowid);
    const childIds = splitProduct({
      parentProductId: parentId,
      scope: 'global_product_transformation',
      children: [{ shortName: '旧一', quantity: 5 }, { shortName: '旧二', quantity: 5 }],
    });
    const tx = db.prepare(`SELECT id, before_snapshot_json FROM product_transformations`).get() as {
      id: number;
      before_snapshot_json: string;
    };
    const snapshot = JSON.parse(tx.before_snapshot_json) as { receivingRecords: Array<{ id: number; status: string; confirmedAt: string | null }> };
    const original = snapshot.receivingRecords.find((row) => row.id === originalReceivingId)!;
    original.status = 'confirmed';
    original.confirmedAt = '2026-09-10 08:00:00';
    db.prepare(`UPDATE product_transformations SET before_snapshot_json = ? WHERE id = ?`).run(JSON.stringify(snapshot), tx.id);
    db.prepare(
      `UPDATE receiving_records SET status = 'confirmed', confirmed_at = '2026-09-10 08:00:00'
       WHERE id = ?`,
    ).run(originalReceivingId);

    cancelTransformation({ productId: childIds[0] });

    expect(db.prepare(`SELECT status, confirmed_at, is_hidden FROM receiving_records WHERE id = ?`).get(originalReceivingId)).toEqual({
      status: 'confirmed',
      confirmed_at: '2026-09-10 08:00:00',
      is_hidden: 0,
    });
  });

  it('rejects a later result state change and remains idempotent after one successful cancellation', () => {
    const { productIds } = seedBundleTest();
    const childIds = splitProduct({
      parentProductId: productIds[0],
      scope: 'global_product_transformation',
      children: [{ shortName: '状态一', quantity: 5 }, { shortName: '状态二', quantity: 5 }],
    });
    const db = getDb();
    db.prepare(`UPDATE receiving_records SET received_quantity = received_quantity - 1 WHERE product_id = ?`).run(childIds[0]);
    expect(() => cancelTransformation({ productId: childIds[0] })).toThrow('请先使用现有取消确认/处理流程');
    db.prepare(`UPDATE receiving_records SET received_quantity = default_quantity WHERE product_id = ?`).run(childIds[0]);
    cancelTransformation({ productId: childIds[0] });
    const once = cancellationState(childIds[0]);
    expect(() => cancelTransformation({ productId: childIds[0] })).toThrow('可能已被取消');
    expect(cancellationState(childIds[0])).toEqual(once);
  });

  it('rejects a synchronized later quantity and cost change made through the real workflow', () => {
    const { productIds } = seedBundleTest();
    const childIds = splitProduct({
      parentProductId: productIds[0],
      scope: 'global_product_transformation',
      children: [{ shortName: '同步一', quantity: 5 }, { shortName: '同步二', quantity: 5 }],
    });
    const db = getDb();
    applyQuantityUpdate({ productId: childIds[0], newQuantity: 4, costMode: 'spread_by_quantity' });
    const synchronized = db.prepare(
      `SELECT p.current_quantity, p.reference_unit_cost_myr AS product_cost,
              rr.default_quantity, rr.received_quantity,
              rr.reference_unit_cost_myr AS receiving_cost
       FROM products p JOIN receiving_records rr ON rr.product_id = p.id
       WHERE p.id = ?`,
    ).get(childIds[0]) as {
      current_quantity: number;
      product_cost: number;
      default_quantity: number;
      received_quantity: number;
      receiving_cost: number;
    };
    expect(synchronized.default_quantity).toBe(synchronized.current_quantity);
    expect(synchronized.received_quantity).toBe(synchronized.current_quantity);
    expect(synchronized.receiving_cost).toBe(synchronized.product_cost);
    const before = cancellationState(childIds[0]);

    expect(() => cancelTransformation({ productId: childIds[0] })).toThrow('转换结果商品已有后续状态、数量、名称或售价修改');
    expect(cancellationState(childIds[0])).toEqual(before);
  });

  it('restores a receiving record that was already hidden in the original snapshot without exposing it', () => {
    const { productIds, shipmentId } = seedBundleTest();
    const parentId = productIds[0];
    const db = getDb();
    const hiddenId = Number(db.prepare(
      `INSERT INTO receiving_records
       (shipment_id, product_id, default_quantity, received_quantity, status, confirmed_at, is_hidden, hidden_reason)
       VALUES (?, ?, 10, 10, 'confirmed', '2026-09-01 00:00:00', 1, 'historical_hidden')`,
    ).run(shipmentId, parentId).lastInsertRowid);
    const childIds = splitProduct({
      parentProductId: parentId,
      scope: 'global_product_transformation',
      children: [{ shortName: '隐藏一', quantity: 5 }, { shortName: '隐藏二', quantity: 5 }],
    });

    cancelTransformation({ productId: childIds[0] });

    expect(db.prepare(
      `SELECT status, confirmed_at, is_hidden, hidden_reason FROM receiving_records WHERE id = ?`,
    ).get(hiddenId)).toEqual({
      status: 'confirmed',
      confirmed_at: '2026-09-01 00:00:00',
      is_hidden: 1,
      hidden_reason: 'historical_hidden',
    });
  });

  it('rolls back every write when a mid-cancellation database error occurs', () => {
    const { productIds } = seedBundleTest();
    const bundleId = createBundle({
      scope: 'global_product_transformation',
      components: productIds.map((productId) => ({ productId, quantityPerBundle: 1 })),
    });
    const db = getDb();
    db.exec(
      `CREATE TRIGGER fail_cancel_before_ledger
       BEFORE UPDATE OF status ON product_transformations
       WHEN NEW.status = 'cancelled'
       BEGIN SELECT RAISE(ABORT, 'synthetic cancellation failure'); END`,
    );
    const before = cancellationState(bundleId);

    expect(() => cancelTransformation({ productId: bundleId })).toThrow('synthetic cancellation failure');
    expect(cancellationState(bundleId)).toEqual(before);
  });

  it('fails closed when a snapshot-created association cannot be verified', () => {
    const { productIds } = seedBundleTest();
    const childIds = splitProduct({
      parentProductId: productIds[0],
      scope: 'global_product_transformation',
      children: [{ shortName: '校验一', quantity: 5 }, { shortName: '校验二', quantity: 5 }],
    });
    const db = getDb();
    const tx = db.prepare(`SELECT id, after_snapshot_json FROM product_transformations`).get() as {
      id: number;
      after_snapshot_json: string;
    };
    const after = JSON.parse(tx.after_snapshot_json) as { createdReceivingRecordIds: number[] };
    after.createdReceivingRecordIds.push(999999);
    db.prepare(`UPDATE product_transformations SET after_snapshot_json = ? WHERE id = ?`).run(JSON.stringify(after), tx.id);

    expect(() => cancelTransformation({ productId: childIds[0] })).toThrow('点货关联已缺失或改变');
    expect((db.prepare(`SELECT status FROM product_transformations WHERE id = ?`).get(tx.id) as { status: string }).status).toBe('active');
  });

  it('returns HTTP 409 for a domain cancellation conflict', async () => {
    const { productIds, shipmentId } = seedBundleTest();
    const bundleId = createBundle({
      scope: 'global_product_transformation',
      components: productIds.map((productId) => ({ productId, quantityPerBundle: 1 })),
    });
    const db = getDb();
    db.prepare(`UPDATE shipments SET workflow_status = 'completed', completed_at = datetime('now') WHERE id = ?`).run(shipmentId);

    const response = await cancelTransformationRoute(new Request('http://127.0.0.1/api/products/transformations/cancel', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ productId: bundleId, shipmentId: 999999 }),
    }));

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ success: false, error: COMPLETED_SHIPMENT_WRITE_ERROR });
  });
});

function cancellationState(resultProductId: number) {
  const db = getDb();
  return {
    products: db.prepare(`SELECT id, active, current_quantity, source_type FROM products ORDER BY id`).all(),
    receiving: db.prepare(
      `SELECT id, shipment_id, product_id, default_quantity, received_quantity, product_code, status,
              confirmed_at, is_hidden, hidden_reason FROM receiving_records ORDER BY id`,
    ).all(),
    links: db.prepare(`SELECT id, shipment_id, product_id FROM shipment_product_links ORDER BY id`).all(),
    transformation: db.prepare(
      `SELECT id, status, cancelled_at, cancellation_reason FROM product_transformations
       WHERE result_product_id = ? OR source_product_id = (SELECT parent_product_id FROM products WHERE id = ?)
       ORDER BY id DESC LIMIT 1`,
    ).get(resultProductId, resultProductId),
  };
}

describe('transformation cancellation preserves later state on original result pairs', () => {
  beforeEach(() => { resetTestDatabase(); runMigrations(); });

  function splitFixture() {
    const base = seedBundleTest();
    const children = splitProduct({ parentProductId: base.productIds[0], scope: 'global_product_transformation',
      children: [{ shortName: 'child A', quantity: 5 }, { shortName: 'child B', quantity: 5 }] });
    const db = getDb();
    const pair = db.prepare(`SELECT spl.id AS linkId, rr.id AS receivingId FROM shipment_product_links spl
      JOIN receiving_records rr ON rr.product_id=spl.product_id AND rr.shipment_id=spl.shipment_id
      WHERE spl.product_id=?`).get(children[0]) as { linkId: number; receivingId: number };
    return { ...base, children, db, ...pair };
  }

  function snapshotDependencies() {
    const db = getDb();
    const tables = ['products', 'shipment_product_links', 'receiving_records', 'product_transformations',
      'source_document_shipment_matches', 'source_document_shipment_match_evidence', 'source_document_shipment_match_products',
      'shipment_manual_order_pulls', 'shipment_manual_order_pull_products'];
    return tables.map(table => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
  }

  it.each(['pending', 'refunded'] as const)('blocks actual restock %s on an auto-created child pair', status => {
    const f = splitFixture();
    expect(moveReceivingToRestock({ shipmentId: f.shipmentId, receivingIds: [f.receivingId] }).succeeded).toHaveLength(1);
    if (status === 'refunded') expect(setRestockStatus({ linkIds: [f.linkId], action: 'refund' }).succeeded).toHaveLength(1);
    const before = snapshotDependencies(); expect(() => cancelTransformation({ productId: f.children[0] })).toThrow('补货');
    expect(snapshotDependencies()).toEqual(before);
  });

  it('blocks source-document attachment that reuses the existing child pair', () => {
    const f = splitFixture();
    const child = f.db.prepare('SELECT document_id FROM products WHERE id=?').get(f.children[0]) as { document_id: number };
    const tracking = f.db.prepare('SELECT id FROM shipment_tracking_items WHERE shipment_id=?').get(f.shipmentId) as { id: number };
    attachSourceDocumentToShipment({ sourceDocumentId: child.document_id, shipmentId: f.shipmentId,
      evidence: { type: 'automatic_tracking_group', shipmentTrackingId: tracking.id, matchedAlias: 'TRACKB001' } });
    expect(f.db.prepare('SELECT id FROM shipment_product_links WHERE product_id=?').get(f.children[0])).toEqual({ id: f.linkId });
    const before = snapshotDependencies(); expect(() => cancelTransformation({ productId: f.children[0] })).toThrow('后续海运匹配');
    expect(snapshotDependencies()).toEqual(before);
  });

  it.each(['hidden', 'inbound', 'provenance', 'legacy'])('blocks %s dependency on existing child rows', kind => {
    const f = splitFixture();
    if (kind === 'hidden') f.db.prepare('UPDATE shipment_product_links SET is_manually_hidden=1 WHERE id=?').run(f.linkId);
    if (kind === 'inbound') f.db.prepare(`UPDATE shipment_product_links SET restock_target_receiving_id=? WHERE product_id=?`)
      .run(f.receivingId, f.children[1]);
    if (kind === 'provenance') f.db.prepare(`UPDATE receiving_records SET candidate_source='manual_product_assignment' WHERE id=?`).run(f.receivingId);
    if (kind === 'legacy') {
      const product = f.db.prepare('SELECT order_id FROM products WHERE id=?').get(f.children[0]) as { order_id: number };
      const tracking = f.db.prepare('SELECT id FROM shipment_tracking_items WHERE shipment_id=?').get(f.shipmentId) as { id: number };
      const pull = Number(f.db.prepare(`INSERT INTO shipment_manual_order_pulls (shipment_id, target_tracking_id,
        target_tracking_raw, source_pdf_tracking_raw, source_pdf_tracking_normalized, order_id)
        VALUES (?, ?, 'fixture', 'fixture', 'fixture', ?)`).run(f.shipmentId, tracking.id, product.order_id).lastInsertRowid);
      f.db.prepare(`INSERT INTO shipment_manual_order_pull_products (pull_id, shipment_id, target_tracking_id, product_id)
        VALUES (?, ?, ?, ?)`).run(pull, f.shipmentId, tracking.id, f.children[0]);
    }
    const before = snapshotDependencies(); expect(() => cancelTransformation({ productId: f.children[0] })).toThrow('无法安全取消');
    expect(snapshotDependencies()).toEqual(before);
  });
});
