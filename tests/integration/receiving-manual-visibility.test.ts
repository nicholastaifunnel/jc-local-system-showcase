import crypto from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { GET as getReceiving } from '@/app/api/receiving/route';
import { POST as postVisibility } from '@/app/api/receiving/visibility/route';
import { getDb, runMigrations } from '@/lib/db';
import { getExportPreview } from '@/lib/export';
import { createBundle, splitProduct } from '@/lib/product-transformation';
import { cancelTransformation } from '@/lib/transformation-cancel';
import { linkProductToShipment } from '@/lib/shipment-auto-link';
import { computeCompletionSummary } from '@/lib/shipment-workflow';
import { setReceivingManualVisibility } from '@/lib/receiving-visibility';
import { resetTestDatabase } from '../helpers/db-reset';

interface SeedContext {
  documentId: number;
  orderId: number;
  shipmentId: number;
  otherShipmentId: number;
  nextIndex: number;
}

function seedContext(): SeedContext {
  const db = getDb();
  const documentId = Number(db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status)
     VALUES ('manual-visibility.pdf', 'files/pdfs/manual-visibility.pdf', 'manual-visibility-hash', 'success')`,
  ).run().lastInsertRowid);
  const orderId = Number(db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, 'VISIBILITY-ORDER', 'VISIBILITY-ORDER', 100, 1.6)`,
  ).run(documentId).lastInsertRowid);
  const shipmentId = Number(db.prepare(
    `INSERT INTO shipments (shipment_no, display_name) VALUES ('VIS-A', 'Visibility A')`,
  ).run().lastInsertRowid);
  const otherShipmentId = Number(db.prepare(
    `INSERT INTO shipments (shipment_no, display_name) VALUES ('VIS-B', 'Visibility B')`,
  ).run().lastInsertRowid);
  return { documentId, orderId, shipmentId, otherShipmentId, nextIndex: 1 };
}

function addProduct(
  context: SeedContext,
  options: { shipmentId?: number; status?: string; code?: string | null; active?: number; quantity?: number } = {},
) {
  const db = getDb();
  const quantity = options.quantity ?? 10;
  const index = context.nextIndex++;
  const productId = Number(db.prepare(
    `INSERT INTO products
       (order_id, document_id, pdf_item_index, original_name, original_quantity, current_quantity,
        original_unit_price_rmb, original_line_total_rmb, short_name, short_name_status,
        reference_unit_cost_myr, source_type, active)
     VALUES (?, ?, ?, ?, ?, ?, 2, ?, ?, 'completed', 1.25, 'import', ?)`,
  ).run(
    context.orderId,
    context.documentId,
    index,
    `Visibility Product ${index}`,
    quantity,
    quantity,
    quantity * 2,
    `Visibility ${index}`,
    options.active ?? 1,
  ).lastInsertRowid);
  const shipmentId = options.shipmentId ?? context.shipmentId;
  const linkId = Number(db.prepare(
    `INSERT INTO shipment_product_links (shipment_id, product_id, matched_order_id) VALUES (?, ?, ?)`,
  ).run(shipmentId, productId, context.orderId).lastInsertRowid);
  const status = options.status ?? 'draft';
  const confirmedAt = status === 'confirmed' ? '2026-07-16 01:02:03' : null;
  const receivingId = Number(db.prepare(
    `INSERT INTO receiving_records
       (shipment_id, product_id, default_quantity, received_quantity, reference_unit_cost_myr,
        product_code, status, confirmed_at)
     VALUES (?, ?, ?, ?, 1.25, ?, ?, ?)`,
  ).run(shipmentId, productId, quantity, quantity, options.code ?? null, status, confirmedAt).lastInsertRowid);
  return { productId, linkId, receivingId, shipmentId };
}

async function receivingBody(shipmentId: number) {
  return (await getReceiving(new Request(`http://localhost/api/receiving?shipmentId=${shipmentId}`))).json();
}

function stableHash(value: unknown) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

describe('shipment-scoped receiving manual visibility', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('hides and unhides draft and confirmed rows without changing Receiving business data', async () => {
    const context = seedContext();
    const draft = addProduct(context);
    const confirmed = addProduct(context, { status: 'confirmed', code: 'A100' });
    const other = addProduct(context, { shipmentId: context.otherShipmentId, status: 'confirmed', code: 'B100' });
    const db = getDb();
    const beforeRows = db.prepare(
      `SELECT * FROM receiving_records WHERE id IN (?, ?) ORDER BY id`,
    ).all(draft.receivingId, confirmed.receivingId);

    const hidden = setReceivingManualVisibility({
      shipmentId: context.shipmentId,
      receivingIds: [draft.receivingId, confirmed.receivingId],
      action: 'hide',
    });
    expect(hidden.succeeded).toHaveLength(2);
    expect(hidden.failed).toHaveLength(0);
    expect(db.prepare(
      `SELECT product_id, is_manually_hidden FROM shipment_product_links WHERE id IN (?, ?) ORDER BY id`,
    ).all(draft.linkId, confirmed.linkId)).toEqual([
      { product_id: draft.productId, is_manually_hidden: 1 },
      { product_id: confirmed.productId, is_manually_hidden: 1 },
    ]);
    expect(db.prepare('SELECT is_manually_hidden FROM shipment_product_links WHERE id = ?').get(other.linkId))
      .toEqual({ is_manually_hidden: 0 });
    expect(db.prepare(`SELECT * FROM receiving_records WHERE id IN (?, ?) ORDER BY id`).all(
      draft.receivingId,
      confirmed.receivingId,
    )).toEqual(beforeRows);

    const body = await receivingBody(context.shipmentId);
    expect(body.items.find((item: { id: number }) => item.id === draft.receivingId).isManuallyHidden).toBe(true);
    expect(body.items.find((item: { id: number }) => item.id === confirmed.receivingId).isManuallyHidden).toBe(true);

    const unhidden = setReceivingManualVisibility({
      shipmentId: context.shipmentId,
      receivingIds: [draft.receivingId, confirmed.receivingId],
      action: 'unhide',
    });
    expect(unhidden.succeeded).toHaveLength(2);
    expect(db.prepare(
      `SELECT COUNT(*) AS count FROM shipment_product_links WHERE id IN (?, ?) AND is_manually_hidden = 0`,
    ).get(draft.linkId, confirmed.linkId)).toEqual({ count: 2 });
    expect(db.prepare(`SELECT * FROM receiving_records WHERE id IN (?, ?) ORDER BY id`).all(
      draft.receivingId,
      confirmed.receivingId,
    )).toEqual(beforeRows);
  });

  it('is idempotent for repeated hide and unhide requests', () => {
    const context = seedContext();
    const row = addProduct(context);
    const firstHide = setReceivingManualVisibility({ shipmentId: context.shipmentId, receivingIds: [row.receivingId], action: 'hide' });
    const secondHide = setReceivingManualVisibility({ shipmentId: context.shipmentId, receivingIds: [row.receivingId], action: 'hide' });
    expect(firstHide.succeeded).toHaveLength(1);
    expect(secondHide.skipped[0].reason).toBe('商品已隐藏');
    const firstUnhide = setReceivingManualVisibility({ shipmentId: context.shipmentId, receivingIds: [row.receivingId], action: 'unhide' });
    const secondUnhide = setReceivingManualVisibility({ shipmentId: context.shipmentId, receivingIds: [row.receivingId], action: 'unhide' });
    expect(firstUnhide.succeeded).toHaveLength(1);
    expect(secondUnhide.skipped[0].reason).toBe('商品未隐藏');
  });

  it('preserves completed Shipment write protection and workflow fields', () => {
    const context = seedContext();
    const row = addProduct(context);
    const db = getDb();
    db.prepare(
      `UPDATE shipments SET workflow_status = 'completed', completed_at = '2026-07-16 02:03:04' WHERE id = ?`,
    ).run(context.shipmentId);
    const before = db.prepare('SELECT workflow_status, completed_at FROM shipments WHERE id = ?').get(context.shipmentId);
    expect(() => setReceivingManualVisibility({
      shipmentId: context.shipmentId,
      receivingIds: [row.receivingId],
      action: 'hide',
    })).toThrow('海运批次已完成');
    expect(db.prepare('SELECT workflow_status, completed_at FROM shipments WHERE id = ?').get(context.shipmentId))
      .toEqual(before);
    expect(db.prepare('SELECT is_manually_hidden FROM shipment_product_links WHERE id = ?').get(row.linkId))
      .toEqual({ is_manually_hidden: 0 });
  });

  it('rejects duplicate ids, wrong shipment, missing link, transformation-hidden, and invalid shapes', () => {
    const context = seedContext();
    const valid = addProduct(context);
    expect(() => setReceivingManualVisibility({
      shipmentId: context.shipmentId,
      receivingIds: [valid.receivingId, valid.receivingId],
      action: 'hide',
    })).toThrow('不得重复');

    const wrongShipment = setReceivingManualVisibility({
      shipmentId: context.otherShipmentId,
      receivingIds: [valid.receivingId],
      action: 'hide',
    });
    expect(wrongShipment.failed[0].reason).toBe('Receiving不属于当前Shipment');

    const db = getDb();
    const missingLink = addProduct(context);
    db.prepare('DELETE FROM shipment_product_links WHERE id = ?').run(missingLink.linkId);
    expect(setReceivingManualVisibility({
      shipmentId: context.shipmentId,
      receivingIds: [missingLink.receivingId],
      action: 'hide',
    }).failed[0].reason).toBe('对应Shipment Product关系不存在');

    const transformed = addProduct(context);
    db.prepare(`UPDATE receiving_records SET is_hidden = 1, hidden_reason = 'consumed_by_bundle' WHERE id = ?`)
      .run(transformed.receivingId);
    expect(setReceivingManualVisibility({
      shipmentId: context.shipmentId,
      receivingIds: [transformed.receivingId],
      action: 'hide',
    }).failed[0].reason).toContain('形态隐藏');

    const invalid = addProduct(context, { active: 0 });
    expect(setReceivingManualVisibility({
      shipmentId: context.shipmentId,
      receivingIds: [invalid.receivingId],
      action: 'hide',
    }).failed[0].reason).toContain('不是当前有效商品形态');
  });

  it('excludes hidden confirmed rows from shared Preview and restores them after unhide without changing history', () => {
    const context = seedContext();
    const visible = addProduct(context, { status: 'confirmed', code: 'A200' });
    const hidden = addProduct(context, { status: 'confirmed', code: 'A201' });
    const db = getDb();
    const exportRunId = Number(db.prepare(
      `INSERT INTO export_runs (shipment_id, item_count, summary_json) VALUES (?, 1, '{"locked":true}')`,
    ).run(context.shipmentId).lastInsertRowid);
    db.prepare(
      `INSERT INTO export_items
       (export_run_id, product_id, product_code, short_name, quantity, unit_cost_myr, has_image, snapshot_json)
       VALUES (?, ?, 'OLD', 'Historical', 10, 9.99, 0, '{"locked":true}')`,
    ).run(exportRunId, hidden.productId);
    const historyBefore = {
      runs: stableHash(db.prepare('SELECT * FROM export_runs ORDER BY id').all()),
      items: stableHash(db.prepare('SELECT * FROM export_items ORDER BY id').all()),
    };

    expect(getExportPreview(context.shipmentId).items.map((item) => item.productId)).toEqual([
      visible.productId,
      hidden.productId,
    ]);
    setReceivingManualVisibility({ shipmentId: context.shipmentId, receivingIds: [hidden.receivingId], action: 'hide' });
    expect(getExportPreview(context.shipmentId).items.map((item) => item.productId)).toEqual([visible.productId]);
    setReceivingManualVisibility({ shipmentId: context.shipmentId, receivingIds: [hidden.receivingId], action: 'unhide' });
    expect(getExportPreview(context.shipmentId).items.map((item) => item.productId)).toEqual([
      visible.productId,
      hidden.productId,
    ]);
    expect({
      runs: stableHash(db.prepare('SELECT * FROM export_runs ORDER BY id').all()),
      items: stableHash(db.prepare('SELECT * FROM export_items ORDER BY id').all()),
    }).toEqual(historyBefore);
  });

  it('does not let matching bootstrap reset manual hidden state or duplicate rows', () => {
    const context = seedContext();
    const row = addProduct(context);
    const db = getDb();
    const identifierId = Number(db.prepare(
      `INSERT INTO order_identifiers (order_id, type, original_value, normalized_value)
       VALUES (?, 'tracking_no', 'MATCH-1', 'MATCH1')`,
    ).run(context.orderId).lastInsertRowid);
    setReceivingManualVisibility({ shipmentId: context.shipmentId, receivingIds: [row.receivingId], action: 'hide' });

    linkProductToShipment(db, context.shipmentId, row.productId, 10, 1.25, {
      shipmentId: context.shipmentId,
      matchedOrderId: context.orderId,
      matchedIdentifierId: identifierId,
    });

    expect(db.prepare('SELECT is_manually_hidden FROM shipment_product_links WHERE id = ?').get(row.linkId))
      .toEqual({ is_manually_hidden: 1 });
    expect(db.prepare('SELECT COUNT(*) AS count FROM shipment_product_links WHERE shipment_id = ? AND product_id = ?')
      .get(context.shipmentId, row.productId)).toEqual({ count: 1 });
    expect(db.prepare('SELECT COUNT(*) AS count FROM receiving_records WHERE shipment_id = ? AND product_id = ?')
      .get(context.shipmentId, row.productId)).toEqual({ count: 1 });
  });

  it('preserves the link manual-hidden flag through Bundle, Split, and Undo', () => {
    const context = seedContext();
    const first = addProduct(context);
    const second = addProduct(context);
    const db = getDb();
    setReceivingManualVisibility({ shipmentId: context.shipmentId, receivingIds: [first.receivingId], action: 'hide' });

    const bundleId = createBundle({
      scope: 'shipment_scoped_transformation',
      shipmentId: context.shipmentId,
      bundleQuantity: 10,
      components: [first, second].map((item) => ({ productId: item.productId, quantityPerBundle: 1 })),
      requestId: 'manual-hidden-bundle-test',
    });
    expect(db.prepare('SELECT is_manually_hidden FROM shipment_product_links WHERE id = ?').get(first.linkId))
      .toEqual({ is_manually_hidden: 1 });
    cancelTransformation({ productId: bundleId, scope: 'shipment_scoped_transformation', shipmentId: context.shipmentId });
    expect(db.prepare('SELECT is_manually_hidden FROM shipment_product_links WHERE id = ?').get(first.linkId))
      .toEqual({ is_manually_hidden: 1 });

    const parent = addProduct(context);
    setReceivingManualVisibility({ shipmentId: context.shipmentId, receivingIds: [parent.receivingId], action: 'hide' });
    const childIds = splitProduct({
      parentProductId: parent.productId,
      scope: 'shipment_scoped_transformation',
      shipmentId: context.shipmentId,
      children: [
        { shortName: 'Visibility Split A', quantity: 4 },
        { shortName: 'Visibility Split B', quantity: 6 },
      ],
    });
    expect(db.prepare('SELECT is_manually_hidden FROM shipment_product_links WHERE id = ?').get(parent.linkId))
      .toEqual({ is_manually_hidden: 1 });
    cancelTransformation({ productId: childIds[0], scope: 'shipment_scoped_transformation', shipmentId: context.shipmentId });
    expect(db.prepare('SELECT is_manually_hidden FROM shipment_product_links WHERE id = ?').get(parent.linkId))
      .toEqual({ is_manually_hidden: 1 });
  });

  it('does not release product codes or alter Shipment completion summary, and warm GET remains read-only', async () => {
    const context = seedContext();
    const row = addProduct(context, { status: 'confirmed', code: 'A300' });
    const db = getDb();
    const summaryBefore = computeCompletionSummary(context.shipmentId);
    const bodyBefore = await receivingBody(context.shipmentId);
    setReceivingManualVisibility({ shipmentId: context.shipmentId, receivingIds: [row.receivingId], action: 'hide' });
    const changesBeforeGet = (db.prepare('SELECT total_changes() AS count').get() as { count: number }).count;
    const dataBeforeGet = stableHash({
      receiving: db.prepare('SELECT * FROM receiving_records ORDER BY id').all(),
      links: db.prepare('SELECT * FROM shipment_product_links ORDER BY id').all(),
    });
    const bodyAfter = await receivingBody(context.shipmentId);
    expect((db.prepare('SELECT total_changes() AS count').get() as { count: number }).count).toBe(changesBeforeGet);
    expect(stableHash({
      receiving: db.prepare('SELECT * FROM receiving_records ORDER BY id').all(),
      links: db.prepare('SELECT * FROM shipment_product_links ORDER BY id').all(),
    })).toBe(dataBeforeGet);
    expect(bodyAfter.suggestedCode).toBe(bodyBefore.suggestedCode);
    expect(computeCompletionSummary(context.shipmentId)).toEqual(summaryBefore);
    expect(db.prepare('SELECT product_code, status, confirmed_at FROM receiving_records WHERE id = ?').get(row.receivingId))
      .toEqual({ product_code: 'A300', status: 'confirmed', confirmed_at: '2026-07-16 01:02:03' });
  });

  it('rolls the whole batch back on an unknown database error', () => {
    const context = seedContext();
    const first = addProduct(context);
    const second = addProduct(context);
    const db = getDb();
    db.exec(
      `CREATE TEMP TRIGGER fail_second_manual_hide
       BEFORE UPDATE OF is_manually_hidden ON shipment_product_links
       WHEN NEW.product_id = ${second.productId}
       BEGIN SELECT RAISE(ABORT, 'forced visibility failure'); END`,
    );
    expect(() => setReceivingManualVisibility({
      shipmentId: context.shipmentId,
      receivingIds: [first.receivingId, second.receivingId],
      action: 'hide',
    })).toThrow('forced visibility failure');
    expect(db.prepare(
      `SELECT COUNT(*) AS count FROM shipment_product_links
       WHERE product_id IN (?, ?) AND is_manually_hidden = 1`,
    ).get(first.productId, second.productId)).toEqual({ count: 0 });
  });

  it('converges repeated API requests without toggling state', async () => {
    const context = seedContext();
    const row = addProduct(context);
    const request = () => new Request('http://localhost/api/receiving/visibility', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shipmentId: context.shipmentId, receivingIds: [row.receivingId], action: 'hide' }),
    });
    const [first, second] = await Promise.all([postVisibility(request()), postVisibility(request())]);
    const results = await Promise.all([first.json(), second.json()]);
    expect(results.flatMap((result) => result.succeeded)).toHaveLength(1);
    expect(results.flatMap((result) => result.skipped)).toHaveLength(1);
    expect(getDb().prepare('SELECT is_manually_hidden FROM shipment_product_links WHERE id = ?').get(row.linkId))
      .toEqual({ is_manually_hidden: 1 });
  });
});
