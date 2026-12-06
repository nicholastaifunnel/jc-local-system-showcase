import { beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from '../helpers/db-reset';
import { getDb, runMigrations } from '@/lib/db';
import { PATCH as patchSellingPrice } from '@/app/api/products/[id]/selling-price/route';
import { GET as getProducts } from '@/app/api/products/route';
import { GET as getReceiving } from '@/app/api/receiving/route';

function seed() {
  const db = getDb();
  const doc = db
    .prepare(
      `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status)
       VALUES ('sp.pdf', 'files/pdfs/sp.pdf', 'sp-hash', 'success')`,
    )
    .run();
  const documentId = Number(doc.lastInsertRowid);
  const orderId = Number(
    db
      .prepare(
        `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
         VALUES (?, 'SP-ORDER', 'SP-ORDER', 10, 1.6)`,
      )
      .run(documentId).lastInsertRowid,
  );
  const productId = Number(
    db
      .prepare(
        `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_quantity,
          current_quantity, original_unit_price_rmb, original_line_total_rmb, short_name, short_name_status,
          reference_unit_cost_myr, source_type, active)
         VALUES (?, ?, 1, '卖价商品', 5, 5, 2, 10, '卖价短名', 'completed', 1.42, 'import', 1)`,
      )
      .run(orderId, documentId).lastInsertRowid,
  );
  const shipmentId = Number(
    db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('SP-SHIP', '卖价海运')`).run()
      .lastInsertRowid,
  );
  db.prepare(
    `INSERT INTO shipment_product_links (shipment_id, product_id, matched_order_id) VALUES (?, ?, ?)`,
  ).run(shipmentId, productId, orderId);
  db.prepare(
    `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity,
      product_code, status, reference_unit_cost_myr)
     VALUES (?, ?, 5, 5, 'A5914', 'confirmed', 1.42)`,
  ).run(shipmentId, productId);
  return { productId, shipmentId };
}

async function patchPrice(productId: number, sellingPriceMyr: number | null) {
  return patchSellingPrice(
    new Request(`http://localhost/api/products/${productId}/selling-price`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sellingPriceMyr }),
    }),
    { params: Promise.resolve({ id: String(productId) }) },
  );
}

describe('product selling price API', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('defaults existing products to NULL selling price', () => {
    const { productId } = seed();
    const row = getDb()
      .prepare(`SELECT selling_price_myr, reference_unit_cost_myr FROM products WHERE id = ?`)
      .get(productId) as { selling_price_myr: number | null; reference_unit_cost_myr: number };
    expect(row.selling_price_myr).toBeNull();
    expect(row.reference_unit_cost_myr).toBe(1.42);
  });

  it('patches selling price without changing cost', async () => {
    const { productId } = seed();
    const res = await patchPrice(productId, 3.9);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.sellingPriceMyr).toBe(3.9);

    const row = getDb()
      .prepare(`SELECT selling_price_myr, reference_unit_cost_myr FROM products WHERE id = ?`)
      .get(productId) as { selling_price_myr: number; reference_unit_cost_myr: number };
    expect(row.selling_price_myr).toBe(3.9);
    expect(row.reference_unit_cost_myr).toBe(1.42);
  });

  it('allows clearing and explicit zero', async () => {
    const { productId } = seed();
    expect((await patchPrice(productId, 0)).status).toBe(200);
    expect(
      (getDb().prepare(`SELECT selling_price_myr FROM products WHERE id = ?`).get(productId) as {
        selling_price_myr: number;
      }).selling_price_myr,
    ).toBe(0);

    expect((await patchPrice(productId, null)).status).toBe(200);
    expect(
      (getDb().prepare(`SELECT selling_price_myr FROM products WHERE id = ?`).get(productId) as {
        selling_price_myr: number | null;
      }).selling_price_myr,
    ).toBeNull();
  });

  it('rejects negative selling price', async () => {
    const { productId } = seed();
    const res = await patchPrice(productId, -1);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(
      (getDb().prepare(`SELECT selling_price_myr FROM products WHERE id = ?`).get(productId) as {
        selling_price_myr: number | null;
      }).selling_price_myr,
    ).toBeNull();
  });

  it('exposes selling price on product pool and receiving APIs', async () => {
    const { productId, shipmentId } = seed();
    await patchPrice(productId, 3.9);

    const productsRes = await getProducts(new Request('http://localhost/api/products?filter=all'));
    const productsBody = await productsRes.json();
    const product = productsBody.items.find((item: { id: number }) => item.id === productId);
    expect(product.sellingPriceMyr).toBe(3.9);
    expect(product.referenceUnitCostMyr).toBe(1.42);

    const receivingRes = await getReceiving(
      new Request(`http://localhost/api/receiving?shipmentId=${shipmentId}`),
    );
    const receivingBody = await receivingRes.json();
    const item = receivingBody.items.find((row: { productId: number }) => row.productId === productId);
    expect(item.sellingPriceMyr).toBe(3.9);
    expect(item.referenceUnitCostMyr).toBe(1.42);
  });
});
