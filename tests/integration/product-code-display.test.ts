import { beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from '../helpers/db-reset';
import { runMigrations, getDb } from '@/lib/db';
import { GET as getProducts } from '@/app/api/products/route';
import { setShipmentWorkflowStatus } from '@/lib/shipment-workflow';

function seedMultiShipmentProduct() {
  const db = getDb();
  db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status)
     VALUES ('a.pdf', 'files/pdfs/a.pdf', 'codehash', 'success')`,
  ).run();
  const doc = db.prepare(`SELECT id FROM source_documents`).get() as { id: number };
  db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, '5111111111111111111', '5111111111111111111', 10, 1.6)`,
  ).run(doc.id);
  const order = db.prepare(`SELECT id FROM orders`).get() as { id: number };

  db.prepare(
    `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
      original_quantity, current_quantity, original_unit_price_rmb, original_line_total_rmb,
      reference_unit_cost_myr, short_name, short_name_status, source_type, active)
     VALUES (?, ?, 1, '贴纸', '森林村', '颜色：森林村', 1, 1, 5, 5, 2.5, '贴纸', 'manual', 'imported', 1)`,
  ).run(order.id, doc.id);
  const product = db.prepare(`SELECT id FROM products`).get() as { id: number };

  db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('SHIP-A', '批次A')`).run();
  db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('SHIP-B', '批次B')`).run();
  const shipA = db.prepare(`SELECT id FROM shipments WHERE shipment_no = 'SHIP-A'`).get() as { id: number };
  const shipB = db.prepare(`SELECT id FROM shipments WHERE shipment_no = 'SHIP-B'`).get() as { id: number };

  db.prepare(`INSERT INTO shipment_product_links (shipment_id, product_id, matched_order_id) VALUES (?, ?, ?)`).run(
    shipA.id,
    product.id,
    order.id,
  );
  db.prepare(`INSERT INTO shipment_product_links (shipment_id, product_id, matched_order_id) VALUES (?, ?, ?)`).run(
    shipB.id,
    product.id,
    order.id,
  );

  db.prepare(
    `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, product_code, status)
     VALUES (?, ?, 1, 1, '1154', 'confirmed')`,
  ).run(shipA.id, product.id);
  db.prepare(
    `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, product_code, status)
     VALUES (?, ?, 1, 1, '2301', 'confirmed')`,
  ).run(shipB.id, product.id);

  db.prepare(
    `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
      original_quantity, current_quantity, original_unit_price_rmb, original_line_total_rmb,
      reference_unit_cost_myr, short_name, short_name_status, source_type, active)
     VALUES (?, ?, 2, '待点货商品', '蓝', '大', 1, 1, 1, 1, 1, '待点', 'manual', 'imported', 1)`,
  ).run(order.id, doc.id);
  const draftProduct = db.prepare(`SELECT id FROM products ORDER BY id DESC LIMIT 1`).get() as { id: number };
  db.prepare(`INSERT INTO shipment_product_links (shipment_id, product_id, matched_order_id) VALUES (?, ?, ?)`).run(
    shipA.id,
    draftProduct.id,
    order.id,
  );
  db.prepare(
    `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, product_code, status)
     VALUES (?, ?, 1, 1, '9999', 'draft')`,
  ).run(shipA.id, draftProduct.id);

  db.prepare(
    `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
      original_quantity, current_quantity, original_unit_price_rmb, original_line_total_rmb,
      reference_unit_cost_myr, short_name, short_name_status, source_type, active)
     VALUES (?, ?, 3, '池内商品', '绿', '小', 1, 1, 1, 1, 1, '池', 'manual', 'imported', 1)`,
  ).run(order.id, doc.id);

  return { productId: product.id, draftProductId: draftProduct.id, shipA: shipA.id, shipB: shipB.id };
}

describe('products API receiving product code fields', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('returns shipment-scoped confirmed codes and isolates multi-shipment products', async () => {
    const { productId, draftProductId, shipA, shipB } = seedMultiShipmentProduct();

    const a = await getProducts(
      new Request(`http://localhost/api/products?filter=in_shipment&shipmentId=${shipA}`),
    ).then((r) => r.json());
    const confirmedA = a.items.find((i: { id: number }) => i.id === productId);
    const draftA = a.items.find((i: { id: number }) => i.id === draftProductId);
    expect(confirmedA.receivingProductCode).toBe('1154');
    expect(confirmedA.receivingStatus).toBe('confirmed');
    expect(draftA.receivingProductCode).toBe('9999');
    expect(draftA.receivingStatus).toBe('draft');

    const b = await getProducts(
      new Request(`http://localhost/api/products?filter=in_shipment&shipmentId=${shipB}`),
    ).then((r) => r.json());
    const confirmedB = b.items.find((i: { id: number }) => i.id === productId);
    expect(confirmedB.receivingProductCode).toBe('2301');

    setShipmentWorkflowStatus(shipA, 'completed', { force: true });
    const completed = await getProducts(
      new Request(`http://localhost/api/products?filter=in_shipment&shipmentId=${shipA}`),
    ).then((r) => r.json());
    expect(completed.items.find((i: { id: number }) => i.id === productId).receivingProductCode).toBe('1154');
  });

  it('does not attach arbitrary codes for pool or all without shipment context', async () => {
    seedMultiShipmentProduct();

    const pool = await getProducts(new Request('http://localhost/api/products?filter=pool')).then((r) => r.json());
    expect(pool.items.every((i: { receivingProductCode: string | null }) => i.receivingProductCode == null)).toBe(
      true,
    );

    const all = await getProducts(new Request('http://localhost/api/products?filter=all')).then((r) => r.json());
    expect(all.items.every((i: { receivingProductCode: string | null }) => i.receivingProductCode == null)).toBe(
      true,
    );
  });
});
