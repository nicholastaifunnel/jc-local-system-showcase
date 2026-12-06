import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import {
  buildProductionOrderTimePlan,
  executeProductionOrderTimeBackfill,
  type ValidatedOrderTimeTarget,
} from '@/lib/order-time-production-backfill';

function setup(): Database.Database {
  const db = new Database(':memory:');
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY);
    INSERT INTO schema_migrations(version) VALUES (17);
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER NOT NULL,
      order_no_original TEXT NOT NULL,
      order_no_normalized TEXT NOT NULL,
      ordered_at TEXT,
      shipped_at TEXT,
      original_total_rmb REAL NOT NULL DEFAULT 0,
      domestic_freight_rmb REAL NOT NULL DEFAULT 0,
      discount_rmb REAL NOT NULL DEFAULT 0,
      exchange_rate_snapshot REAL NOT NULL DEFAULT 1.6,
      UNIQUE(document_id, order_no_normalized)
    );
    CREATE TABLE products (
      id INTEGER PRIMARY KEY,
      order_id INTEGER NOT NULL,
      short_name TEXT
    );
    CREATE TABLE export_runs (
      id INTEGER PRIMARY KEY,
      status TEXT NOT NULL
    );
    INSERT INTO orders
      (id, document_id, order_no_original, order_no_normalized, ordered_at,
       original_total_rmb, domestic_freight_rmb, discount_rmb)
    VALUES
      (1, 1, 'A', 'A', '2026-07-18', 10, 1, 0),
      (2, 2, 'B', 'B', NULL, 20, 2, 1),
      (3, 3, '__manual__', '__manual__', NULL, 0, 0, 0);
    INSERT INTO products(id, order_id, short_name) VALUES (1, 1, 'one'), (2, 2, 'two');
    INSERT INTO export_runs(id, status) VALUES (1, 'completed');
  `);
  return db;
}

const targets: ValidatedOrderTimeTarget[] = [
  {
    orderId: 1,
    orderNumber: 'A',
    recoveredOrderedAt: '2026-07-18 21:28:20',
    classification: 'RECOVERABLE_EXACT',
    recoveredSource: 'files/pdfs/a.pdf',
  },
  {
    orderId: 2,
    orderNumber: 'B',
    recoveredOrderedAt: '2026-07-19 08:10:00',
    classification: 'RECOVERABLE_EXACT',
    recoveredSource: 'files/pdfs/b.pdf',
  },
];

describe('production order time backfill transaction', () => {
  it('updates only ordered_at and becomes idempotent', () => {
    const db = setup();
    const beforeOtherFields = db.prepare(
      `SELECT id, document_id, order_no_original, shipped_at, original_total_rmb,
              domestic_freight_rmb, discount_rmb, exchange_rate_snapshot
         FROM orders ORDER BY id`,
    ).all();
    const execution = executeProductionOrderTimeBackfill(db, targets);

    expect(execution.committed).toBe(true);
    expect(execution.counts.UPDATED_FROM_DATE_ONLY).toBe(1);
    expect(execution.counts.UPDATED_FROM_NULL).toBe(1);
    expect(execution.updatedCount).toBe(2);
    expect(db.prepare(`SELECT id, ordered_at FROM orders ORDER BY id`).all()).toEqual([
      { id: 1, ordered_at: '2026-07-18 21:28:20' },
      { id: 2, ordered_at: '2026-07-19 08:10:00' },
      { id: 3, ordered_at: null },
    ]);
    expect(db.prepare(
      `SELECT id, document_id, order_no_original, shipped_at, original_total_rmb,
              domestic_freight_rmb, discount_rmb, exchange_rate_snapshot
         FROM orders ORDER BY id`,
    ).all()).toEqual(beforeOtherFields);

    const second = buildProductionOrderTimePlan(db, targets);
    expect(second.counts.ALREADY_EXACT).toBe(2);
    expect(second.counts.UPDATED_FROM_NULL).toBe(0);
    expect(second.counts.UPDATED_FROM_DATE_ONLY).toBe(0);
    db.close();
  });

  it('rolls back every row when one target conflicts', () => {
    const db = setup();
    db.prepare(`UPDATE orders SET ordered_at = ? WHERE id = 2`)
      .run('2026-07-20 09:00:00');
    const before = db.prepare(`SELECT id, ordered_at FROM orders ORDER BY id`).all();

    expect(() => executeProductionOrderTimeBackfill(db, targets))
      .toThrow('ORDER_TIME_EXISTING_VALUE_CONFLICT');
    expect(db.prepare(`SELECT id, ordered_at FROM orders ORDER BY id`).all()).toEqual(before);
    expect(db.inTransaction).toBe(false);
    db.close();
  });

  it('rolls back when an expected order is missing', () => {
    const db = setup();
    db.prepare(`DELETE FROM orders WHERE id = 2`).run();
    const before = db.prepare(`SELECT id, ordered_at FROM orders ORDER BY id`).all();

    expect(() => executeProductionOrderTimeBackfill(db, targets))
      .toThrow('ORDER_TIME_TARGET_MISSING');
    expect(db.prepare(`SELECT id, ordered_at FROM orders ORDER BY id`).all()).toEqual(before);
    db.close();
  });
});
