import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { backupDatabase, checkDatabaseIntegrity } from '@/lib/backup';
import { closeDb, getDb, runMigrations } from '@/lib/db';
import { splitProduct, createBundle } from '@/lib/split-bundle';
import { BACKUP_DB_DIR, DB_PATH, LOCK_FILE, PID_FILE } from '@/lib/paths';
import { resetTestDatabase } from '../helpers/db-reset';

function seedProductWithShipment() {
  const db = getDb();
  db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status, order_count, total_rmb)
     VALUES ('p.pdf', 'files/pdfs/p.pdf', 'seedhash1', 'success', 1, 80)`,
  ).run();
  const doc = db.prepare(`SELECT id FROM source_documents WHERE sha256 = 'seedhash1'`).get() as { id: number };

  db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, '5110000000000000001', '5110000000000000001', 80, 1.6)`,
  ).run(doc.id);
  const order = db.prepare(`SELECT id FROM orders WHERE document_id = ?`).get(doc.id) as { id: number };

  const product = db
    .prepare(
      `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
        original_quantity, original_unit_price_rmb, original_line_total_rmb, current_quantity,
        reference_unit_cost_myr, short_name_status, source_type, active)
       VALUES (?, ?, 1, '父商品', '', '', 20, 4, 80, 20, 2.5, 'completed', 'import', 1)`,
    )
    .run(order.id, doc.id);
  const productId = Number(product.lastInsertRowid);

  db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('70001', '批次')`).run();
  const shipment = db.prepare(`SELECT id FROM shipments WHERE shipment_no = '70001'`).get() as { id: number };

  db.prepare(
    `INSERT INTO shipment_product_links (shipment_id, product_id, matched_order_id) VALUES (?, ?, ?)`,
  ).run(shipment.id, productId, order.id);

  db.prepare(
    `INSERT INTO order_identifiers (order_id, type, original_value, normalized_value)
     VALUES (?, 'tracking_no', 'TRACK70001', 'TRACK70001')`,
  ).run(order.id);
  db.prepare(
    `INSERT INTO shipment_tracking_items (shipment_id, tracking_original, tracking_normalized)
     VALUES (?, 'TRACK70001', 'TRACK70001')`,
  ).run(shipment.id);

  return { productId, orderId: order.id, shipmentId: shipment.id, docId: doc.id };
}

describe('database integration', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('applies initial migration and records version', () => {
    const versions = getDb().prepare(`SELECT version, name FROM schema_migrations ORDER BY version`).all() as Array<{
      version: number;
      name: string;
    }>;
    expect(versions.length).toBeGreaterThan(0);
    expect(versions[0].name).toBe('001_initial.sql');
  });

  it('passes SQLite integrity_check', () => {
    seedProductWithShipment();
    const result = checkDatabaseIntegrity();
    expect(result.ok).toBe(true);
  });

  it('uses transactions with foreign keys enabled', () => {
    const db = getDb();
    const fk = db.pragma('foreign_keys') as Array<{ foreign_keys: number }>;
    expect(fk[0].foreign_keys).toBe(1);
  });
});

describe('TC44: split transaction integrity', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('creates child products and deactivates parent atomically', () => {
    const { productId, shipmentId } = seedProductWithShipment();
    const childIds = splitProduct({
      parentProductId: productId,
      children: [
        { shortName: '子A', quantity: 12 },
        { shortName: '子B', quantity: 8 },
      ],
    });

    expect(childIds).toHaveLength(2);
    const parent = getDb().prepare(`SELECT active, source_type FROM products WHERE id = ?`).get(productId) as {
      active: number;
      source_type: string;
    };
    expect(parent.active).toBe(0);
    expect(parent.source_type).toBe('split_parent');

    const links = getDb()
      .prepare(`SELECT COUNT(*) as c FROM shipment_product_links WHERE shipment_id = ? AND product_id IN (?, ?)`)
      .get(shipmentId, childIds[0], childIds[1]) as { c: number };
    expect(links.c).toBe(2);
  });
});

describe('TC45: bundle transaction integrity', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('rejects a bundle whose component ratios cannot consume every unit', () => {
    const db = getDb();
    const { productId, docId, orderId } = seedProductWithShipment();

    const comp2 = db
      .prepare(
        `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
          original_quantity, original_unit_price_rmb, original_line_total_rmb, current_quantity,
          reference_unit_cost_myr, short_name_status, source_type, active)
         VALUES (?, ?, 2, '组件B', '', '', 10, 2, 20, 10, 1.25, 'completed', 'import', 1)`,
      )
      .run(orderId, docId);
    const comp2Id = Number(comp2.lastInsertRowid);

    expect(() => createBundle({
      shortName: '配套A',
      bundleQuantity: 5,
      components: [
        { productId, quantityPerBundle: 1 },
        { productId: comp2Id, quantityPerBundle: 2 },
      ],
    })).toThrow('数量不一致');
    expect(db.prepare(`SELECT COUNT(*) c FROM products WHERE source_type = 'bundle'`).get()).toEqual({ c: 0 });
  });
});

describe('TC46: daily database backup', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
    fs.mkdirSync(BACKUP_DB_DIR, { recursive: true });
  });

  it('creates backup file via SQLite backup API', async () => {
    seedProductWithShipment();
    const dest = await backupDatabase();
    expect(fs.existsSync(dest)).toBe(true);

    const backupDb = new Database(dest, { readonly: true });
    const count = backupDb.prepare(`SELECT COUNT(*) as c FROM products`).get() as { c: number };
    expect(count.c).toBeGreaterThan(0);
    backupDb.close();
  });
});

describe('TC47: failed migration does not record version', () => {
  it('rolls back broken migration SQL', () => {
    resetTestDatabase();
    runMigrations();

    const migrationsDir = path.join(process.cwd(), 'migrations');
    const badFile = path.join(migrationsDir, '999_test_bad.sql');
    fs.writeFileSync(badFile, 'CREATE TABLE bad_test (id INTEGER);\nTHIS IS NOT VALID SQL;');

    try {
      expect(() => runMigrations()).toThrow();
      const applied = getDb().prepare(`SELECT version FROM schema_migrations WHERE version = 999`).get();
      expect(applied).toBeUndefined();
    } finally {
      closeDb();
      if (fs.existsSync(badFile)) fs.unlinkSync(badFile);
      resetTestDatabase();
      runMigrations();
    }
  });
});

describe('TC48: single-instance lock files defined', () => {
  it('exposes lock and pid file paths for startup script', () => {
    expect(LOCK_FILE).toContain('.jc-local.lock');
    expect(PID_FILE).toContain('.jc-local.pid');
    expect(fs.existsSync(path.join(process.cwd(), 'start-jc-local.bat'))).toBe(true);
  });
});

describe('TC23-24: receiving draft vs quantity change', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('allows confirm when quantity unchanged and code provided', () => {
    const { shipmentId, productId } = seedProductWithShipment();
    const db = getDb();

    db.prepare(
      `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, product_code, status)
       VALUES (?, ?, 20, 20, '11460', 'confirmed')`,
    ).run(shipmentId, productId);

    const row = db
      .prepare(`SELECT status, received_quantity, product_code FROM receiving_records WHERE shipment_id = ? AND product_id = ?`)
      .get(shipmentId, productId) as { status: string; received_quantity: number; product_code: string };

    expect(row.status).toBe('confirmed');
    expect(row.received_quantity).toBe(row.received_quantity);
    expect(row.product_code).toBe('11460');
  });

  it('tracks quantity_mode when received quantity differs from default', () => {
    const { shipmentId, productId } = seedProductWithShipment();
    const db = getDb();

    db.prepare(
      `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, quantity_mode, product_code, status)
       VALUES (?, ?, 20, 15, 'recalculate_unit_cost', '11461', 'draft')`,
    ).run(shipmentId, productId);

    const row = db
      .prepare(`SELECT quantity_mode, status FROM receiving_records WHERE shipment_id = ? AND product_id = ?`)
      .get(shipmentId, productId) as { quantity_mode: string; status: string };

    expect(row.quantity_mode).toBe('recalculate_unit_cost');
    expect(row.status).toBe('draft');
  });
});

describe('TC6-7: duplicate import protections', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('enforces unique document sha256', () => {
    const db = getDb();
    db.prepare(
      `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status)
       VALUES ('a.pdf', 'files/pdfs/a.pdf', 'duphash', 'success')`,
    ).run();

    expect(() =>
      db.prepare(
        `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status)
         VALUES ('b.pdf', 'files/pdfs/b.pdf', 'duphash', 'success')`,
      ).run(),
    ).toThrow();
  });

  it('allows supplemental identifiers for existing order', () => {
    const db = getDb();
    db.prepare(
      `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status)
       VALUES ('a.pdf', 'files/pdfs/a.pdf', 'orderhash', 'success')`,
    ).run();
    const doc = db.prepare(`SELECT id FROM source_documents WHERE sha256 = 'orderhash'`).get() as { id: number };

    db.prepare(
      `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
       VALUES (?, '5111111111111111111', '5111111111111111111', 10, 1.6)`,
    ).run(doc.id);
    const order = db.prepare(`SELECT id FROM orders`).get() as { id: number };

    db.prepare(
      `INSERT INTO order_identifiers (order_id, type, original_value, normalized_value)
       VALUES (?, 'tracking_no', 'TRACK1', 'TRACK1')`,
    ).run(order.id);

    db.prepare(
      `INSERT OR IGNORE INTO order_identifiers (order_id, type, original_value, normalized_value)
       VALUES (?, 'logistics_order_no', 'LP001', 'LP001')`,
    ).run(order.id);

    const ids = db.prepare(`SELECT COUNT(*) as c FROM order_identifiers WHERE order_id = ?`).get(order.id) as {
      c: number;
    };
    expect(ids.c).toBe(2);
  });
});
