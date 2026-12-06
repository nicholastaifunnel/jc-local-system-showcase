import { beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from '../helpers/db-reset';
import { runMigrations, getDb } from '@/lib/db';
import { GET } from '@/app/api/products/route';

function seedProduct(inShipment: boolean) {
  const db = getDb();
  db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status, order_count, total_rmb)
     VALUES ('p.pdf', 'files/pdfs/p.pdf', ?, 'success', 1, 10)`,
  ).run(`hash-${inShipment ? 'ship' : 'pool'}-${Date.now()}`);
  const doc = db.prepare(`SELECT id FROM source_documents ORDER BY id DESC LIMIT 1`).get() as { id: number };
  db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, '5110000000000000001', '5110000000000000001', 10, 1.6)`,
  ).run(doc.id);
  const order = db.prepare(`SELECT id FROM orders WHERE document_id = ?`).get(doc.id) as { id: number };
  const product = db
    .prepare(
      `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
        original_quantity, original_unit_price_rmb, original_line_total_rmb, current_quantity,
        reference_unit_cost_myr, short_name_status, source_type, active)
       VALUES (?, ?, 1, '测试商品', '红色', '大号', 1, 1, 1, 5, 1.25, 'completed', 'import', 1)`,
    )
    .run(order.id, doc.id);
  const productId = Number(product.lastInsertRowid);

  if (inShipment) {
    db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('90001', '测试批次')`).run();
    const shipment = db.prepare(`SELECT id FROM shipments WHERE shipment_no = '90001'`).get() as { id: number };
    db.prepare(`INSERT INTO shipment_product_links (shipment_id, product_id, matched_order_id) VALUES (?, ?, ?)`).run(
      shipment.id,
      productId,
      order.id,
    );
  }

  return productId;
}

describe('products API filters', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('pool filter excludes shipment-linked products', async () => {
    seedProduct(true);
    seedProduct(false);

    const res = await GET(new Request('http://localhost/api/products?filter=pool'));
    const body = await res.json();
    expect(body.count).toBe(1);
  });

  it('in_shipment filter includes linked products', async () => {
    seedProduct(true);
    seedProduct(false);

    const res = await GET(new Request('http://localhost/api/products?filter=in_shipment'));
    const body = await res.json();
    expect(body.count).toBe(1);
  });
});
