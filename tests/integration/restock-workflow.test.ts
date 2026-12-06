import crypto from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { GET as getReceiving } from '@/app/api/receiving/route';
import { POST as postRestockTransfer } from '@/app/api/restock/transfer/route';
import { getDb, runMigrations } from '@/lib/db';
import { getExportPreview } from '@/lib/export';
import { createBundle, splitProduct } from '@/lib/product-transformation';
import { cancelTransformation } from '@/lib/transformation-cancel';
import { linkProductToShipment } from '@/lib/shipment-auto-link';
import { computeCompletionSummary } from '@/lib/shipment-workflow';
import {
  listRestockItems,
  moveReceivingToRestock,
  preflightRestockTransfer,
  setRestockStatus,
  transferRestockItems,
} from '@/lib/restock';
import { resetTestDatabase } from '../helpers/db-reset';

interface Context {
  documentId: number;
  orderId: number;
  sourceShipmentId: number;
  targetShipmentId: number;
  completedShipmentId: number;
  index: number;
}

function seedContext(): Context {
  const db = getDb();
  const documentId = Number(db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status)
     VALUES ('restock.pdf', 'files/pdfs/restock.pdf', 'restock-test-hash', 'success')`,
  ).run().lastInsertRowid);
  const orderId = Number(db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, 'RESTOCK-ORDER', 'RESTOCK-ORDER', 100, 1.6)`,
  ).run(documentId).lastInsertRowid);
  const sourceShipmentId = Number(db.prepare(
    `INSERT INTO shipments (shipment_no, display_name) VALUES ('RESTOCK-SOURCE', '补货来源')`,
  ).run().lastInsertRowid);
  const targetShipmentId = Number(db.prepare(
    `INSERT INTO shipments (shipment_no, display_name) VALUES ('RESTOCK-TARGET', '补货目标')`,
  ).run().lastInsertRowid);
  const completedShipmentId = Number(db.prepare(
    `INSERT INTO shipments (shipment_no, display_name, workflow_status, completed_at)
     VALUES ('RESTOCK-DONE', '已完成目标', 'completed', '2026-07-16 10:00:00')`,
  ).run().lastInsertRowid);
  return { documentId, orderId, sourceShipmentId, targetShipmentId, completedShipmentId, index: 1 };
}

function addProduct(context: Context, options: { status?: string; code?: string | null; quantity?: number; cost?: number } = {}) {
  const db = getDb();
  const quantity = options.quantity ?? 8;
  const cost = options.cost ?? 2.5;
  const index = context.index++;
  const productId = Number(db.prepare(
    `INSERT INTO products
       (order_id, document_id, pdf_item_index, original_name, original_quantity, current_quantity,
        original_unit_price_rmb, original_line_total_rmb, short_name, short_name_status,
        reference_unit_cost_myr, source_type, active)
     VALUES (?, ?, ?, ?, ?, ?, 4, ?, ?, 'completed', ?, 'import', 1)`,
  ).run(context.orderId, context.documentId, index, `Restock Product ${index}`, quantity, quantity,
    quantity * 4, `补货商品 ${index}`, cost).lastInsertRowid);
  const linkId = Number(db.prepare(
    `INSERT INTO shipment_product_links (shipment_id, product_id, matched_order_id)
     VALUES (?, ?, ?)`,
  ).run(context.sourceShipmentId, productId, context.orderId).lastInsertRowid);
  const status = options.status ?? 'draft';
  const receivingId = Number(db.prepare(
    `INSERT INTO receiving_records
       (shipment_id, product_id, default_quantity, received_quantity, reference_unit_cost_myr,
        product_code, status, confirmed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(context.sourceShipmentId, productId, quantity, quantity, cost, options.code ?? null, status,
    status === 'confirmed' ? '2026-07-16 11:00:00' : null).lastInsertRowid);
  return { productId, linkId, receivingId, quantity, cost };
}

function hashRows(sql: string) {
  return crypto.createHash('sha256').update(JSON.stringify(getDb().prepare(sql).all())).digest('hex');
}

async function receivingIds(shipmentId: number) {
  const response = await getReceiving(new Request(`http://localhost/api/receiving?shipmentId=${shipmentId}`));
  const body = await response.json();
  return body.items.map((item: { id: number }) => item.id) as number[];
}

describe('restock workflow', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('applies migration 016 with constrained defaults and keeps existing links at none', () => {
    const context = seedContext();
    const row = addProduct(context);
    const db = getDb();
    expect(db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get()).toEqual({ version: 17 });
    expect(db.prepare(
      `SELECT restock_status, restock_target_shipment_id, restock_target_receiving_id
       FROM shipment_product_links WHERE id = ?`,
    ).get(row.linkId)).toEqual({
      restock_status: 'none', restock_target_shipment_id: null, restock_target_receiving_id: null,
    });
    expect(() => db.prepare(`UPDATE shipment_product_links SET restock_status = 'invalid' WHERE id = ?`).run(row.linkId))
      .toThrow();
  });

  it('moves only valid draft rows, remains idempotent, and preserves source business fields', async () => {
    const context = seedContext();
    const row = addProduct(context);
    const db = getDb();
    const before = db.prepare('SELECT * FROM receiving_records WHERE id = ?').get(row.receivingId);
    const first = moveReceivingToRestock({ shipmentId: context.sourceShipmentId, receivingIds: [row.receivingId] });
    const second = moveReceivingToRestock({ shipmentId: context.sourceShipmentId, receivingIds: [row.receivingId] });
    expect(first.succeeded).toHaveLength(1);
    expect(second.skipped[0].reason).toContain('待补货');
    expect(db.prepare('SELECT * FROM receiving_records WHERE id = ?').get(row.receivingId)).toEqual(before);
    expect(await receivingIds(context.sourceShipmentId)).not.toContain(row.receivingId);
    expect(listRestockItems('pending').items.map((item) => item.linkId)).toEqual([row.linkId]);
  });

  it('rejects completed, confirmed, manually hidden, transformed, wrong-shipment, and inactive sources', () => {
    const context = seedContext();
    const confirmed = addProduct(context, { status: 'confirmed', code: 'R100' });
    expect(moveReceivingToRestock({ shipmentId: context.sourceShipmentId, receivingIds: [confirmed.receivingId] }).failed[0].reason)
      .toContain('待点货');

    const hidden = addProduct(context);
    getDb().prepare('UPDATE shipment_product_links SET is_manually_hidden = 1 WHERE id = ?').run(hidden.linkId);
    expect(moveReceivingToRestock({ shipmentId: context.sourceShipmentId, receivingIds: [hidden.receivingId] }).failed[0].reason)
      .toContain('手动隐藏');

    const transformed = addProduct(context);
    getDb().prepare('UPDATE receiving_records SET is_hidden = 1 WHERE id = ?').run(transformed.receivingId);
    expect(moveReceivingToRestock({ shipmentId: context.sourceShipmentId, receivingIds: [transformed.receivingId] }).failed[0].reason)
      .toContain('形态隐藏');

    const inactive = addProduct(context);
    getDb().prepare('UPDATE products SET active = 0 WHERE id = ?').run(inactive.productId);
    expect(moveReceivingToRestock({ shipmentId: context.sourceShipmentId, receivingIds: [inactive.receivingId] }).failed[0].reason)
      .toContain('有效商品形态');

    const wrong = addProduct(context);
    expect(moveReceivingToRestock({ shipmentId: context.targetShipmentId, receivingIds: [wrong.receivingId] }).failed[0].reason)
      .toContain('不属于');

    getDb().prepare(`UPDATE shipments SET workflow_status='completed', completed_at=datetime('now') WHERE id=?`)
      .run(context.sourceShipmentId);
    expect(() => moveReceivingToRestock({ shipmentId: context.sourceShipmentId, receivingIds: [wrong.receivingId] }))
      .toThrow('海运批次已完成');
  });

  it('does not partially move a mixed eligible and ineligible Receiving selection', () => {
    const context = seedContext();
    const valid = addProduct(context);
    const confirmed = addProduct(context, { status: 'confirmed', code: 'R101' });
    const result = moveReceivingToRestock({
      shipmentId: context.sourceShipmentId,
      receivingIds: [valid.receivingId, confirmed.receivingId],
    });
    expect(result.succeeded).toHaveLength(0);
    expect(result.failed).toHaveLength(2);
    expect(getDb().prepare(
      `SELECT COUNT(*) AS count FROM shipment_product_links
       WHERE id IN (?, ?) AND restock_status = 'none'`,
    ).get(valid.linkId, confirmed.linkId)).toEqual({ count: 2 });
  });

  it('refunds and cancels refund without touching Receiving and converges repeated requests', () => {
    const context = seedContext();
    const row = addProduct(context);
    moveReceivingToRestock({ shipmentId: context.sourceShipmentId, receivingIds: [row.receivingId] });
    const receivingBefore = hashRows('SELECT * FROM receiving_records ORDER BY id');
    expect(setRestockStatus({ linkIds: [row.linkId], action: 'refund' }).succeeded).toHaveLength(1);
    expect(setRestockStatus({ linkIds: [row.linkId], action: 'refund' }).skipped).toHaveLength(1);
    expect(listRestockItems('refunded').items).toHaveLength(1);
    expect(setRestockStatus({ linkIds: [row.linkId], action: 'cancel_refund' }).succeeded).toHaveLength(1);
    expect(setRestockStatus({ linkIds: [row.linkId], action: 'cancel_refund' }).skipped).toHaveLength(1);
    expect(hashRows('SELECT * FROM receiving_records ORDER BY id')).toBe(receivingBefore);
  });

  it('preflights explicit targets and transfers with independent draft Receiving and no match evidence', () => {
    const context = seedContext();
    const row = addProduct(context, { quantity: 12, cost: 3.75 });
    const db = getDb();
    moveReceivingToRestock({ shipmentId: context.sourceShipmentId, receivingIds: [row.receivingId] });
    db.prepare('UPDATE products SET reference_unit_cost_myr = 4.125 WHERE id = ?').run(row.productId);

    const preflight = preflightRestockTransfer({ linkIds: [row.linkId], targetShipmentId: context.targetShipmentId });
    expect(preflight.succeeded).toHaveLength(1);
    const applied = transferRestockItems({ linkIds: [row.linkId], targetShipmentId: context.targetShipmentId });
    expect(applied.succeeded).toHaveLength(1);
    const targetReceivingId = applied.succeeded[0].targetReceivingId!;
    expect(db.prepare(
      `SELECT shipment_id, product_id, default_quantity, received_quantity, reference_unit_cost_myr,
              product_code, status, confirmed_at
       FROM receiving_records WHERE id = ?`,
    ).get(targetReceivingId)).toEqual({
      shipment_id: context.targetShipmentId,
      product_id: row.productId,
      default_quantity: 12,
      received_quantity: 12,
      reference_unit_cost_myr: 4.125,
      product_code: null,
      status: 'draft',
      confirmed_at: null,
    });
    expect(db.prepare(
      `SELECT matched_order_id, matched_identifier_id, restock_status
       FROM shipment_product_links WHERE shipment_id = ? AND product_id = ?`,
    ).get(context.targetShipmentId, row.productId)).toEqual({
      matched_order_id: null, matched_identifier_id: null, restock_status: 'none',
    });
    expect(db.prepare(
      `SELECT restock_status, restock_target_shipment_id, restock_target_receiving_id
       FROM shipment_product_links WHERE id = ?`,
    ).get(row.linkId)).toEqual({
      restock_status: 'transferred',
      restock_target_shipment_id: context.targetShipmentId,
      restock_target_receiving_id: targetReceivingId,
    });
    expect(transferRestockItems({ linkIds: [row.linkId], targetShipmentId: context.targetShipmentId }).skipped)
      .toHaveLength(1);
  });

  it('classifies self, completed, existing draft/confirmed/hidden, and link-only target duplicates', () => {
    const reasons = (setup: (context: Context, row: ReturnType<typeof addProduct>) => number) => {
      resetTestDatabase(); runMigrations();
      const context = seedContext();
      const row = addProduct(context);
      moveReceivingToRestock({ shipmentId: context.sourceShipmentId, receivingIds: [row.receivingId] });
      const target = setup(context, row);
      try {
        return preflightRestockTransfer({ linkIds: [row.linkId], targetShipmentId: target }).skipped[0]?.reason ?? '';
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    };
    expect(reasons((context) => context.sourceShipmentId)).toContain('来源相同');
    expect(reasons((context) => context.completedShipmentId)).toContain('已完成');
    expect(reasons((context, row) => {
      getDb().prepare(`INSERT INTO shipment_product_links (shipment_id, product_id) VALUES (?, ?)`).run(context.targetShipmentId, row.productId);
      getDb().prepare(`INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, status) VALUES (?, ?, 8, 8, 'draft')`).run(context.targetShipmentId, row.productId);
      return context.targetShipmentId;
    })).toContain('待点货');
    expect(reasons((context, row) => {
      getDb().prepare(`INSERT INTO shipment_product_links (shipment_id, product_id) VALUES (?, ?)`).run(context.targetShipmentId, row.productId);
      getDb().prepare(`INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, status) VALUES (?, ?, 8, 8, 'confirmed')`).run(context.targetShipmentId, row.productId);
      return context.targetShipmentId;
    })).toContain('已确认');
    expect(reasons((context, row) => {
      getDb().prepare(`INSERT INTO shipment_product_links (shipment_id, product_id, is_manually_hidden) VALUES (?, ?, 1)`).run(context.targetShipmentId, row.productId);
      getDb().prepare(`INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity) VALUES (?, ?, 8, 8)`).run(context.targetShipmentId, row.productId);
      return context.targetShipmentId;
    })).toContain('手动隐藏');
    expect(reasons((context, row) => {
      getDb().prepare(`INSERT INTO shipment_product_links (shipment_id, product_id) VALUES (?, ?)`).run(context.targetShipmentId, row.productId);
      return context.targetShipmentId;
    })).toContain('缺少Receiving');
    expect(reasons((context, row) => {
      getDb().prepare(`INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity) VALUES (?, ?, 8, 8)`).run(context.targetShipmentId, row.productId);
      return context.targetShipmentId;
    })).toContain('缺少Link');
    expect(reasons((context, row) => {
      getDb().prepare(`INSERT INTO shipment_product_links (shipment_id, product_id, restock_status) VALUES (?, ?, 'pending')`).run(context.targetShipmentId, row.productId);
      getDb().prepare(`INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity) VALUES (?, ?, 8, 8)`).run(context.targetShipmentId, row.productId);
      return context.targetShipmentId;
    })).toContain('补货状态');
  });

  it('commits valid candidates together while retaining known duplicate skips as pending', () => {
    const context = seedContext();
    const duplicate = addProduct(context);
    const valid = addProduct(context, { quantity: 6, cost: 1.75 });
    const db = getDb();
    moveReceivingToRestock({
      shipmentId: context.sourceShipmentId,
      receivingIds: [duplicate.receivingId, valid.receivingId],
    });
    db.prepare(`INSERT INTO shipment_product_links (shipment_id, product_id) VALUES (?, ?)`)
      .run(context.targetShipmentId, duplicate.productId);
    db.prepare(`INSERT INTO receiving_records
      (shipment_id, product_id, default_quantity, received_quantity, status)
      VALUES (?, ?, 8, 8, 'draft')`).run(context.targetShipmentId, duplicate.productId);
    const productCountBefore = (db.prepare('SELECT COUNT(*) AS count FROM products').get() as { count: number }).count;
    const result = transferRestockItems({
      linkIds: [duplicate.linkId, valid.linkId], targetShipmentId: context.targetShipmentId,
    });
    expect(result.succeeded.map((item) => item.linkId)).toEqual([valid.linkId]);
    expect(result.skipped[0].reason).toContain('待点货');
    expect(db.prepare('SELECT restock_status FROM shipment_product_links WHERE id = ?').get(duplicate.linkId))
      .toEqual({ restock_status: 'pending' });
    expect(db.prepare('SELECT restock_status FROM shipment_product_links WHERE id = ?').get(valid.linkId))
      .toEqual({ restock_status: 'transferred' });
    expect(db.prepare('SELECT COUNT(*) AS count FROM products').get()).toEqual({ count: productCountBefore });
  });

  it('excludes restock rows from source completion and future export without changing history', () => {
    const context = seedContext();
    const row = addProduct(context, { status: 'confirmed', code: 'R200' });
    const db = getDb();
    const exportRunId = Number(db.prepare(
      `INSERT INTO export_runs (shipment_id, item_count, summary_json) VALUES (?, 1, '{"locked":true}')`,
    ).run(context.sourceShipmentId).lastInsertRowid);
    db.prepare(
      `INSERT INTO export_items
       (export_run_id, product_id, product_code, short_name, quantity, unit_cost_myr, has_image, snapshot_json)
       VALUES (?, ?, 'R200', '历史补货商品', 8, 2.5, 0, '{"locked":true}')`,
    ).run(exportRunId, row.productId);
    const historyBefore = {
      runs: hashRows('SELECT * FROM export_runs ORDER BY id'),
      items: hashRows('SELECT * FROM export_items ORDER BY id'),
    };
    expect(getExportPreview(context.sourceShipmentId).items).toHaveLength(1);
    db.prepare(`UPDATE receiving_records SET status='draft', product_code=NULL, confirmed_at=NULL WHERE id=?`).run(row.receivingId);
    moveReceivingToRestock({ shipmentId: context.sourceShipmentId, receivingIds: [row.receivingId] });
    expect(computeCompletionSummary(context.sourceShipmentId).totalProducts).toBe(0);
    expect(getExportPreview(context.sourceShipmentId).items).toHaveLength(0);
    expect({
      runs: hashRows('SELECT * FROM export_runs ORDER BY id'),
      items: hashRows('SELECT * FROM export_items ORDER BY id'),
    }).toEqual(historyBefore);
  });

  it('keeps auto-matching semantics and rolls an unknown transfer failure back completely', () => {
    const context = seedContext();
    const first = addProduct(context);
    const second = addProduct(context);
    const db = getDb();
    const identifierId = Number(db.prepare(
      `INSERT INTO order_identifiers (order_id, type, original_value, normalized_value)
       VALUES (?, 'tracking_no', 'RESTOCK-MATCH', 'RESTOCKMATCH')`,
    ).run(context.orderId).lastInsertRowid);
    linkProductToShipment(db, context.targetShipmentId, first.productId, 8, 2.5, {
      shipmentId: context.targetShipmentId,
      matchedOrderId: context.orderId,
      matchedIdentifierId: identifierId,
    });
    expect(db.prepare(
      `SELECT matched_order_id, matched_identifier_id FROM shipment_product_links
       WHERE shipment_id = ? AND product_id = ?`,
    ).get(context.targetShipmentId, first.productId)).toEqual({
      matched_order_id: context.orderId, matched_identifier_id: identifierId,
    });

    moveReceivingToRestock({ shipmentId: context.sourceShipmentId, receivingIds: [first.receivingId, second.receivingId] });
    db.prepare('DELETE FROM receiving_records WHERE shipment_id = ? AND product_id = ?').run(context.targetShipmentId, first.productId);
    db.prepare('DELETE FROM shipment_product_links WHERE shipment_id = ? AND product_id = ?').run(context.targetShipmentId, first.productId);
    db.exec(
      `CREATE TEMP TRIGGER fail_restock_transfer
       BEFORE INSERT ON receiving_records
       WHEN NEW.shipment_id = ${context.targetShipmentId} AND NEW.product_id = ${second.productId}
       BEGIN SELECT RAISE(ABORT, 'forced restock failure'); END`,
    );
    expect(() => transferRestockItems({
      linkIds: [first.linkId, second.linkId], targetShipmentId: context.targetShipmentId,
    })).toThrow('forced restock failure');
    expect(db.prepare(
      `SELECT COUNT(*) AS count FROM shipment_product_links WHERE shipment_id = ? AND product_id IN (?, ?)`,
    ).get(context.targetShipmentId, first.productId, second.productId)).toEqual({ count: 0 });
    expect(db.prepare(
      `SELECT COUNT(*) AS count FROM receiving_records WHERE shipment_id = ? AND product_id IN (?, ?)`,
    ).get(context.targetShipmentId, first.productId, second.productId)).toEqual({ count: 0 });
    expect(db.prepare(
      `SELECT COUNT(*) AS count FROM shipment_product_links WHERE id IN (?, ?) AND restock_status = 'pending'`,
    ).get(first.linkId, second.linkId)).toEqual({ count: 2 });
  });

  it('matching, manual hide, Bundle, Split, and Undo do not reset restock state', async () => {
    const context = seedContext();
    const first = addProduct(context);
    const second = addProduct(context);
    const splitParent = addProduct(context, { quantity: 10 });
    const db = getDb();
    moveReceivingToRestock({
      shipmentId: context.sourceShipmentId,
      receivingIds: [first.receivingId, second.receivingId],
    });
    const identifierId = Number(db.prepare(
      `INSERT INTO order_identifiers (order_id, type, original_value, normalized_value)
       VALUES (?, 'tracking_no', 'RESTOCK-RELINK', 'RESTOCKRELINK')`,
    ).run(context.orderId).lastInsertRowid);
    linkProductToShipment(db, context.sourceShipmentId, first.productId, first.quantity, first.cost, {
      shipmentId: context.sourceShipmentId,
      matchedOrderId: context.orderId,
      matchedIdentifierId: identifierId,
    });
    db.prepare('UPDATE shipment_product_links SET is_manually_hidden = 1 WHERE id = ?').run(first.linkId);
    expect(db.prepare('SELECT restock_status FROM shipment_product_links WHERE id = ?').get(first.linkId))
      .toEqual({ restock_status: 'pending' });

    const bundleId = createBundle({
      scope: 'shipment_scoped_transformation', shipmentId: context.sourceShipmentId,
      bundleQuantity: 8,
      components: [first, second].map((item) => ({ productId: item.productId, quantityPerBundle: 1 })),
      requestId: 'restock-bundle-state',
    });
    expect(db.prepare(
      `SELECT COUNT(*) AS count FROM shipment_product_links
       WHERE id IN (?, ?) AND restock_status = 'pending'`,
    ).get(first.linkId, second.linkId)).toEqual({ count: 2 });
    cancelTransformation({ productId: bundleId, scope: 'shipment_scoped_transformation', shipmentId: context.sourceShipmentId });
    expect(await receivingIds(context.sourceShipmentId)).not.toContain(first.receivingId);

    const firstChildIds = splitProduct({
      parentProductId: splitParent.productId,
      scope: 'shipment_scoped_transformation', shipmentId: context.sourceShipmentId,
      children: [{ shortName: '补货拆分 A', quantity: 4 }, { shortName: '补货拆分 B', quantity: 6 }],
    });
    cancelTransformation({ productId: firstChildIds[0], scope: 'shipment_scoped_transformation', shipmentId: context.sourceShipmentId });
    expect(db.prepare(
      `SELECT COUNT(*) AS count FROM shipment_product_links
       WHERE id IN (?, ?) AND restock_status = 'pending'`,
    ).get(first.linkId, second.linkId)).toEqual({ count: 2 });

    const childIds = splitProduct({
      parentProductId: splitParent.productId,
      scope: 'shipment_scoped_transformation', shipmentId: context.sourceShipmentId,
      children: [{ shortName: '补货拆分 C', quantity: 4 }, { shortName: '补货拆分 D', quantity: 6 }],
    });
    const child = db.prepare(
      `SELECT current_quantity, reference_unit_cost_myr FROM products WHERE id = ?`,
    ).get(childIds[0]) as { current_quantity: number; reference_unit_cost_myr: number | null };
    linkProductToShipment(db, context.sourceShipmentId, childIds[0], child.current_quantity, child.reference_unit_cost_myr, {
      shipmentId: context.sourceShipmentId,
      matchedOrderId: context.orderId,
      matchedIdentifierId: identifierId,
    });
    const childReceiving = db.prepare(
      `SELECT rr.id FROM receiving_records rr WHERE rr.shipment_id = ? AND rr.product_id = ?`,
    ).get(context.sourceShipmentId, childIds[0]) as { id: number };
    expect(moveReceivingToRestock({
      shipmentId: context.sourceShipmentId, receivingIds: [childReceiving.id],
    }).succeeded).toHaveLength(1);
    const childLink = db.prepare(
      `SELECT id FROM shipment_product_links WHERE shipment_id = ? AND product_id = ?`,
    ).get(context.sourceShipmentId, childIds[0]) as { id: number };
    expect(db.prepare('SELECT restock_status FROM shipment_product_links WHERE id = ?').get(childLink.id))
      .toEqual({ restock_status: 'pending' });
    expect(await receivingIds(context.sourceShipmentId)).not.toContain(childReceiving.id);
  });

  it('keeps warm Receiving and restock GET reads free of database writes', async () => {
    const context = seedContext();
    const row = addProduct(context);
    moveReceivingToRestock({ shipmentId: context.sourceShipmentId, receivingIds: [row.receivingId] });
    const db = getDb();
    const beforeChanges = (db.prepare('SELECT total_changes() AS count').get() as { count: number }).count;
    const beforeHash = hashRows('SELECT * FROM shipment_product_links ORDER BY id');
    await receivingIds(context.sourceShipmentId);
    listRestockItems('pending');
    expect((db.prepare('SELECT total_changes() AS count').get() as { count: number }).count).toBe(beforeChanges);
    expect(hashRows('SELECT * FROM shipment_product_links ORDER BY id')).toBe(beforeHash);
  });

  it('converges concurrent repeated transfer API requests to one target pair', async () => {
    const context = seedContext();
    const row = addProduct(context);
    moveReceivingToRestock({ shipmentId: context.sourceShipmentId, receivingIds: [row.receivingId] });
    const request = () => new Request('http://localhost/api/restock/transfer', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ linkIds: [row.linkId], targetShipmentId: context.targetShipmentId }),
    });
    const responses = await Promise.all([postRestockTransfer(request()), postRestockTransfer(request())]);
    const results = await Promise.all(responses.map((response) => response.json()));
    expect(results.flatMap((result) => result.succeeded)).toHaveLength(1);
    expect(results.flatMap((result) => result.skipped)).toHaveLength(1);
    expect(getDb().prepare(
      `SELECT COUNT(*) AS count FROM shipment_product_links WHERE shipment_id = ? AND product_id = ?`,
    ).get(context.targetShipmentId, row.productId)).toEqual({ count: 1 });
    expect(getDb().prepare(
      `SELECT COUNT(*) AS count FROM receiving_records WHERE shipment_id = ? AND product_id = ?`,
    ).get(context.targetShipmentId, row.productId)).toEqual({ count: 1 });
  });
});
