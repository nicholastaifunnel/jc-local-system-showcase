import { beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from '../helpers/db-reset';
import { getDb, runMigrations } from '@/lib/db';
import { classifyOrderImportCompletion } from '@/lib/order-import-completion';
import {
  OrderImportLockError,
  resetOrderImportLocksForTests,
  withOrderImportLocks,
} from '@/lib/order-import-lock';
import { cancelTransformation } from '@/lib/transformation-cancel';
import { createBundle, splitProduct } from '@/lib/product-transformation';

const LONG_ORDER = '5126656575001006438';
const NEAR_ORDER = '5126656575001006439';

function seedCompletedOrder(orderNo: string, productCount = 4) {
  const db = getDb();
  const doc = db
    .prepare(
      `INSERT INTO source_documents (original_filename, stored_path, sha256, source_subfolder, parse_status, order_count)
       VALUES (?, ?, ?, ?, 'success', 1)`,
    )
    .run(`${orderNo}.pdf`, `files/pdfs/${orderNo}.pdf`, `hash-${orderNo}`, '系统订单 101');
  const documentId = Number(doc.lastInsertRowid);
  const order = db
    .prepare(
      `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
       VALUES (?, ?, ?, 100, 1.6)`,
    )
    .run(documentId, orderNo, orderNo);
  const orderId = Number(order.lastInsertRowid);
  for (let i = 1; i <= productCount; i += 1) {
    db.prepare(
      `INSERT INTO products
       (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
        original_quantity, original_unit_price_rmb, original_line_total_rmb, current_quantity,
        short_name_status, source_type, active)
       VALUES (?, ?, ?, ?, ?, '', 1, 1, 1, 1, 'pending', 'import', 1)`,
    ).run(orderId, documentId, i, `商品${i}`, `规格${i}`);
  }
  return { documentId, orderId };
}

describe('order import completion SoT', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
    resetOrderImportLocksForTests();
  });

  it('keeps long 1688 order ids as exact strings and does not confuse near ids', () => {
    seedCompletedOrder(LONG_ORDER, 4);
    const completed = classifyOrderImportCompletion(LONG_ORDER, getDb());
    const missing = classifyOrderImportCompletion(NEAR_ORDER, getDb());
    expect(completed.normalizedOrderNo).toBe(LONG_ORDER);
    expect(completed.state).toBe('IMPORT_COMPLETED');
    expect(missing.state).toBe('NOT_FOUND');
    // Demonstrates why Number() is forbidden: nearby 19-digit ids can collide.
    expect(Number(LONG_ORDER)).toBe(Number(NEAR_ORDER));
    expect(completed.normalizedOrderNo).not.toBe(String(Number(LONG_ORDER)));
  });

  it('stays IMPORT_COMPLETED after source products are deactivated by a bundle', () => {
    const { orderId, documentId } = seedCompletedOrder(LONG_ORDER, 4);
    const db = getDb();
    const bundle = db
      .prepare(
        `INSERT INTO products
         (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
          original_quantity, original_unit_price_rmb, original_line_total_rmb, current_quantity,
          short_name, short_name_status, source_type, active)
         VALUES (?, ?, 0, '夜光小海豹摆件-4个', '', '', 1, 0, 0, 1, '夜光小海豹摆件-4个', 'completed', 'bundle', 1)`,
      )
      .run(orderId, documentId);
    const bundleId = Number(bundle.lastInsertRowid);
    const components = db
      .prepare(`SELECT id FROM products WHERE order_id = ? AND source_type = 'import'`)
      .all(orderId) as Array<{ id: number }>;
    for (const component of components) {
      db.prepare(`UPDATE products SET active = 0, current_quantity = 0 WHERE id = ?`).run(component.id);
      db.prepare(
        `INSERT INTO bundle_components (bundle_product_id, component_product_id, quantity_per_bundle, bundle_quantity, total_quantity_consumed)
         VALUES (?, ?, 1, 1, 1)`,
      ).run(bundleId, component.id);
    }

    const fact = classifyOrderImportCompletion(LONG_ORDER, db);
    expect(fact.state).toBe('IMPORT_COMPLETED');
    expect(fact.importProductCount).toBe(4);
    expect(fact.activeImportProductCount).toBe(0);
    expect(fact.reasonCode).toBe('ORDER_ALREADY_IMPORTED_SKIP');
  });

  it('classifies order-with-zero-products as IMPORT_PARTIAL', () => {
    const db = getDb();
    const doc = db
      .prepare(
        `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status, order_count)
         VALUES ('t.pdf', 'files/pdfs/t.pdf', 'hash-partial', 'success', 1)`,
      )
      .run();
    db.prepare(
      `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
       VALUES (?, '5129000000000000001', '5129000000000000001', 10, 1.6)`,
    ).run(Number(doc.lastInsertRowid));
    expect(classifyOrderImportCompletion('5129000000000000001', db).state).toBe('IMPORT_PARTIAL');
  });

  it('keeps one original import fact after the whole product is split', () => {
    const { orderId } = seedCompletedOrder(LONG_ORDER, 1);
    const db = getDb();
    const parentId = (db.prepare(`SELECT id FROM products WHERE order_id = ?`).get(orderId) as { id: number }).id;
    db.prepare(`UPDATE products SET original_quantity = 4, current_quantity = 4 WHERE id = ?`).run(parentId);
    const children = splitProduct({
      parentProductId: parentId,
      scope: 'global_product_transformation',
      children: [{ shortName: '拆一', quantity: 2 }, { shortName: '拆二', quantity: 2 }],
    });

    const fact = classifyOrderImportCompletion(LONG_ORDER, db);
    expect(children).toHaveLength(2);
    expect(fact).toMatchObject({ state: 'IMPORT_COMPLETED', importProductCount: 1, activeImportProductCount: 0 });
    cancelTransformation({ productId: children[0] });
    expect(classifyOrderImportCompletion(LONG_ORDER, db)).toMatchObject({
      state: 'IMPORT_COMPLETED',
      importProductCount: 1,
      activeImportProductCount: 1,
    });
  });

  it('does not double count inherited PDF indexes when one or all products are split', () => {
    const { orderId } = seedCompletedOrder(LONG_ORDER, 3);
    const db = getDb();
    const parents = db.prepare(`SELECT id FROM products WHERE order_id = ? ORDER BY id`).all(orderId) as Array<{ id: number }>;
    splitProduct({
      parentProductId: parents[0].id,
      scope: 'global_product_transformation',
      children: [{ shortName: '一A', quantity: 0.5 }, { shortName: '一B', quantity: 0.5 }],
    });
    expect(classifyOrderImportCompletion(LONG_ORDER, db)).toMatchObject({ state: 'IMPORT_COMPLETED', importProductCount: 3 });

    for (const [index, parent] of parents.slice(1).entries()) {
      splitProduct({
        parentProductId: parent.id,
        scope: 'global_product_transformation',
        children: [
          { shortName: `${index}A`, quantity: 0.5 },
          { shortName: `${index}B`, quantity: 0.5 },
        ],
      });
    }
    expect(classifyOrderImportCompletion(LONG_ORDER, db)).toMatchObject({ state: 'IMPORT_COMPLETED', importProductCount: 3 });
  });

  it('preserves one import fact through split, bundle, split again, and cancellation of the latest transform', () => {
    const { orderId } = seedCompletedOrder(LONG_ORDER, 1);
    const db = getDb();
    const parentId = (db.prepare(`SELECT id FROM products WHERE order_id = ?`).get(orderId) as { id: number }).id;
    db.prepare(`UPDATE products SET original_quantity = 4, current_quantity = 4 WHERE id = ?`).run(parentId);
    const children = splitProduct({
      parentProductId: parentId,
      scope: 'global_product_transformation',
      children: [{ shortName: '链一', quantity: 2 }, { shortName: '链二', quantity: 2 }],
    });
    const bundleId = createBundle({
      scope: 'global_product_transformation',
      components: children.map((productId) => ({ productId, quantityPerBundle: 1 })),
    });
    const bundleChildren = splitProduct({
      parentProductId: bundleId,
      scope: 'global_product_transformation',
      children: [{ shortName: '配套拆一', quantity: 1 }, { shortName: '配套拆二', quantity: 1 }],
    });
    expect(classifyOrderImportCompletion(LONG_ORDER, db).importProductCount).toBe(1);

    cancelTransformation({ productId: bundleChildren[0] });
    expect(classifyOrderImportCompletion(LONG_ORDER, db).importProductCount).toBe(1);
  });

  it('does not promote manual or bundle-derived split rows into import evidence', () => {
    const { orderId, documentId } = seedCompletedOrder(LONG_ORDER, 0);
    const db = getDb();
    const manualId = Number(db.prepare(
      `INSERT INTO products
       (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
        original_quantity, original_unit_price_rmb, original_line_total_rmb, current_quantity,
        short_name, short_name_status, source_type, active)
       VALUES (?, ?, 1, '手工', '', '', 2, 0, 0, 2, '手工', 'completed', 'manual_receiving', 1)`,
    ).run(orderId, documentId).lastInsertRowid);
    splitProduct({
      parentProductId: manualId,
      scope: 'global_product_transformation',
      children: [{ shortName: '假一', quantity: 1 }, { shortName: '假二', quantity: 1 }],
    });

    expect(classifyOrderImportCompletion(LONG_ORDER, db)).toMatchObject({
      state: 'IMPORT_PARTIAL',
      importProductCount: 0,
    });
  });

  it('does not let bundle or split-child labels alone impersonate import evidence', () => {
    const { orderId, documentId } = seedCompletedOrder(LONG_ORDER, 0);
    const db = getDb();
    for (const [index, sourceType] of ['bundle', 'split_child'].entries()) {
      db.prepare(
        `INSERT INTO products
         (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
          original_quantity, original_unit_price_rmb, original_line_total_rmb, current_quantity,
          short_name_status, source_type, active)
         VALUES (?, ?, ?, ?, '', '', 1, 0, 0, 1, 'completed', ?, 1)`,
      ).run(orderId, documentId, index + 1, `假证据${index}`, sourceType);
    }
    expect(classifyOrderImportCompletion(LONG_ORDER, db)).toMatchObject({
      state: 'IMPORT_PARTIAL',
      importProductCount: 0,
    });
  });

  it('retains parse-failure and duplicate-order ambiguity gates even with product evidence', () => {
    seedCompletedOrder(LONG_ORDER, 1);
    const db = getDb();
    db.prepare(`UPDATE source_documents SET parse_status = 'parse_failed'`).run();
    expect(classifyOrderImportCompletion(LONG_ORDER, db).state).toBe('UNKNOWN');

    db.prepare(`UPDATE source_documents SET parse_status = 'success'`).run();
    const secondDoc = Number(db.prepare(
      `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status, order_count)
       VALUES ('duplicate.pdf', 'files/pdfs/duplicate.pdf', 'duplicate-hash', 'success', 1)`,
    ).run().lastInsertRowid);
    db.prepare(
      `INSERT INTO orders
       (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
       VALUES (?, ?, ?, 1, 1.6)`,
    ).run(secondDoc, LONG_ORDER, LONG_ORDER);
    expect(classifyOrderImportCompletion(LONG_ORDER, db)).toMatchObject({
      state: 'UNKNOWN',
      orderRowCount: 2,
      reasonCode: 'ORDER_IMPORT_STATE_REQUIRES_REVIEW',
    });
  });

  it('locks the same order across import and repair owners', () => {
    let nested = false;
    expect(() =>
      withOrderImportLocks([LONG_ORDER], 'import', () => {
        withOrderImportLocks([LONG_ORDER], 'repair', () => {
          nested = true;
        });
      }),
    ).toThrow(OrderImportLockError);
    expect(nested).toBe(false);
  });
});
