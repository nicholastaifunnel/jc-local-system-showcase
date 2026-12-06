import { beforeEach, describe, expect, it } from 'vitest';
import { GET as getProducts } from '@/app/api/products/route';
import { calculateMaxBundleQuantity } from '@/lib/bundle-quantity';
import { getDb, runMigrations } from '@/lib/db';
import { createBundle } from '@/lib/product-transformation';
import { resetTestDatabase } from '../helpers/db-reset';

function seedProducts(quantities: number[]) {
  const db = getDb();
  const doc = db
    .prepare(`INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status) VALUES ('bundle.pdf', 'files/pdfs/bundle.pdf', 'bundle-search-hash', 'success')`)
    .run();
  const documentId = Number(doc.lastInsertRowid);
  const order = db
    .prepare(`INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot) VALUES (?, 'BUNDLE-ORDER', 'BUNDLE-ORDER', 100, 1.6)`)
    .run(documentId);
  const orderId = Number(order.lastInsertRowid);

  return quantities.map((quantity, index) => {
    const row = db
      .prepare(
        `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
          original_quantity, original_unit_price_rmb, original_line_total_rmb, short_name, short_name_status,
          current_quantity, reference_unit_cost_myr, source_type, active)
         VALUES (?, ?, ?, ?, '红色', '规格A', ?, 1, ?, ?, 'completed', ?, ?, 'import', 1)`,
      )
      .run(orderId, documentId, index + 1, `原始商品${index + 1}`, quantity, quantity, `直播短名${index + 1}`, quantity, index + 1);
    return Number(row.lastInsertRowid);
  });
}

function components(ids: number[]) {
  return ids.map((productId) => ({ productId, quantityPerBundle: 1 }));
}

describe('bundle quantity, atomicity, visibility, and product search', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('automatically creates every possible equal-quantity bundle and retains zero components in all history', async () => {
    const ids = seedProducts([15, 15, 15, 15, 15]);
    expect(calculateMaxBundleQuantity(ids.map(() => ({ availableQuantity: 15, unitsPerBundle: 1 })))).toBe(15);

    const bundleId = createBundle({ scope: 'global_product_transformation', components: components(ids) });
    const db = getDb();
    expect(db.prepare(`SELECT current_quantity FROM products WHERE id = ?`).get(bundleId)).toEqual({ current_quantity: 15 });
    expect(
      db.prepare(`SELECT COUNT(*) AS count FROM products WHERE id IN (${ids.map(() => '?').join(',')}) AND current_quantity = 0 AND active = 0`).get(...ids),
    ).toEqual({ count: 5 });

    const pool = await getProducts(new Request('http://localhost/api/products?filter=pool')).then((response) => response.json());
    expect(pool.items.map((item: { id: number }) => item.id)).toContain(bundleId);
    expect(pool.items.map((item: { id: number }) => item.id)).not.toContain(ids[0]);
    const all = await getProducts(new Request('http://localhost/api/products?filter=all')).then((response) => response.json());
    expect(all.items.map((item: { id: number }) => item.id)).toEqual([bundleId]);
  });

  it('rejects unequal component quantities instead of creating residual products', () => {
    const ids = seedProducts([15, 15, 14, 15, 15]);
    expect(calculateMaxBundleQuantity([15, 15, 14, 15, 15].map((availableQuantity) => ({ availableQuantity, unitsPerBundle: 1 })))).toBe(14);

    expect(() => createBundle({ scope: 'global_product_transformation', components: components(ids) }))
      .toThrow('数量不一致');
    const db = getDb();
    expect(db.prepare(`SELECT COUNT(*) AS count FROM products WHERE source_type = 'bundle'`).get()).toEqual({ count: 0 });
  });

  it('rolls back an invalid creation and makes a repeated request idempotent', () => {
    const ids = seedProducts([15, 15, 15, 15, 15]);
    const db = getDb();
    expect(() => createBundle({ scope: 'global_product_transformation', bundleQuantity: 16, components: components(ids) })).toThrow('全部可用数量');
    expect(db.prepare(`SELECT COUNT(*) AS count FROM products WHERE source_type = 'bundle'`).get()).toEqual({ count: 0 });
    expect(db.prepare(`SELECT MIN(current_quantity) AS minimum FROM products WHERE id IN (${ids.map(() => '?').join(',')})`).get(...ids)).toEqual({ minimum: 15 });

    const input = { scope: 'global_product_transformation' as const, components: components(ids), requestId: 'retry-once' };
    const first = createBundle(input);
    const second = createBundle(input);
    expect(second).toBe(first);
    expect(db.prepare(`SELECT COUNT(*) AS count FROM products WHERE source_type = 'bundle'`).get()).toEqual({ count: 1 });
    expect(db.prepare(`SELECT MIN(current_quantity) AS minimum FROM products WHERE id IN (${ids.map(() => '?').join(',')})`).get(...ids)).toEqual({ minimum: 0 });
  });

  it('finds original, live, and bundle names in the appropriate tabs', async () => {
    const ids = seedProducts([2, 2]);
    const bundleId = createBundle({ scope: 'global_product_transformation', shortName: '配套商品名称', components: components(ids) });
    const db = getDb();
    db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('BUNDLE-SHIP', '配套海运')`).run();
    const shipmentId = (db.prepare(`SELECT id FROM shipments WHERE shipment_no = 'BUNDLE-SHIP'`).get() as { id: number }).id;
    db.prepare(`INSERT INTO shipment_product_links (shipment_id, product_id) VALUES (?, ?)`).run(shipmentId, bundleId);

    const pool = await getProducts(new Request('http://localhost/api/products?filter=pool&search=%20原始商品1%20')).then((response) => response.json());
    expect(pool.items.map((item: { id: number }) => item.id)).not.toContain(ids[0]);
    const shipped = await getProducts(new Request('http://localhost/api/products?filter=in_shipment&search=%E9%85%8D%E5%A5%97%E5%95%86%E5%93%81%E5%90%8D')).then((response) => response.json());
    expect(shipped.items.map((item: { id: number }) => item.id)).toContain(bundleId);
    const all = await getProducts(new Request('http://localhost/api/products?filter=all&search=%E7%9B%B4%E6%92%AD%E7%9F%AD%E5%90%8D1')).then((response) => response.json());
    expect(all.items.map((item: { id: number }) => item.id)).not.toContain(ids[0]);
  });
});
