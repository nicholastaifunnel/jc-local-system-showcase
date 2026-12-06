import { beforeEach, describe, expect, it } from 'vitest';
import { GET as getProductDetail } from '@/app/api/products/[id]/route';
import { GET as getReceiving } from '@/app/api/receiving/route';
import { getDb, runMigrations } from '@/lib/db';
import { createManualReceivingProduct } from '@/lib/manual-receiving';
import { createBundle, splitProduct } from '@/lib/product-transformation';
import { resetTestDatabase } from '../helpers/db-reset';

function seedDocument() {
  const db = getDb();
  db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status)
     VALUES ('orders.pdf', 'files/pdfs/orders.pdf', 'order-display-hash', 'success')`,
  ).run();
  return (db.prepare(`SELECT id FROM source_documents`).get() as { id: number }).id;
}

function seedOrder(docId: number, orderNo: string, tracking: string) {
  const db = getDb();
  db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, ?, ?, 100, 1.6)`,
  ).run(docId, orderNo, orderNo);
  const orderId = (db.prepare(`SELECT id FROM orders WHERE order_no_original = ?`).get(orderNo) as { id: number }).id;
  db.prepare(
    `INSERT INTO order_identifiers (order_id, type, original_value, normalized_value)
     VALUES (?, 'order_no', ?, ?),
            (?, 'tracking_no', ?, ?)`,
  ).run(orderId, orderNo, orderNo, orderId, tracking, tracking);
  return orderId;
}

function seedProduct(orderId: number, docId: number, name: string, quantity = 10) {
  const db = getDb();
  const result = db
    .prepare(
      `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_quantity, current_quantity,
        original_unit_price_rmb, original_line_total_rmb, reference_unit_cost_myr, short_name, short_name_status, source_type, active)
       VALUES (?, ?, 1, ?, ?, ?, 5, 50, 2.5, ?, 'completed', 'import', 1)`,
    )
    .run(orderId, docId, name, quantity, quantity, name);
  return Number(result.lastInsertRowid);
}

function seedShipment(trackings: string[]) {
  const db = getDb();
  db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('60978115', '订单编号测试')`).run();
  const shipmentId = (db.prepare(`SELECT id FROM shipments`).get() as { id: number }).id;
  const insert = db.prepare(
    `INSERT INTO shipment_tracking_items (shipment_id, tracking_original, tracking_normalized, item_name)
     VALUES (?, ?, ?, '')`,
  );
  for (const tracking of trackings) insert.run(shipmentId, tracking, tracking);
  return shipmentId;
}

async function receivingItems(shipmentId: number) {
  const res = await getReceiving(new Request(`http://localhost/api/receiving?shipmentId=${shipmentId}`));
  const body = await res.json();
  expect(body.error).toBeUndefined();
  return body.items as Array<{
    productId: number;
    sourceType: string;
    orderNumbers: string[];
    orderNumberLabel: string;
    trackingValues: string[];
  }>;
}

describe('receiving order number display data', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('returns order number labels for ordinary products and keeps tracking searchable', async () => {
    const docId = seedDocument();
    const orderId = seedOrder(docId, '5111111111111111111', 'TRACK-A-001');
    const productId = seedProduct(orderId, docId, '普通商品');
    const shipmentId = seedShipment(['TRACK-A-001']);
    getDb()
      .prepare(
        `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, status)
         VALUES (?, ?, 10, 10, 'draft')`,
      )
      .run(shipmentId, productId);

    const item = (await receivingItems(shipmentId)).find((entry) => entry.productId === productId)!;
    expect(item.orderNumbers).toEqual(['5111111111111111111']);
    expect(item.orderNumberLabel).toBe('5111111111111111111');
    expect(item.orderNumberLabel).not.toContain('*');
    expect(item.trackingValues).toContain('TRACK-A-001');
  });

  it('inherits the parent order number for split children', async () => {
    const docId = seedDocument();
    const orderId = seedOrder(docId, '5222222222222222222', 'TRACK-SPLIT-001');
    const parentId = seedProduct(orderId, docId, '待拆商品', 10);
    const shipmentId = seedShipment(['TRACK-SPLIT-001']);

    const childIds = splitProduct({
      parentProductId: parentId,
      scope: 'global_product_transformation',
      children: [
        { shortName: '拆分A', quantity: 4 },
        { shortName: '拆分B', quantity: 6 },
      ],
    });

    const child = (await receivingItems(shipmentId)).find((entry) => entry.productId === childIds[0])!;
    expect(child.sourceType).toBe('split_child');
    expect(child.orderNumbers).toEqual(['5222222222222222222']);
    expect(child.orderNumberLabel).toBe('5222222222222222222');
    expect(child.orderNumberLabel).not.toContain('*');
  });

  it('shows a unique order number for single-order bundles', async () => {
    const docId = seedDocument();
    const orderId = seedOrder(docId, '5333333333333333333', 'TRACK-BUNDLE-ONE');
    const productA = seedProduct(orderId, docId, '组件A');
    const productB = seedProduct(orderId, docId, '组件B');
    const shipmentId = seedShipment(['TRACK-BUNDLE-ONE']);

    const bundleId = createBundle({
      scope: 'global_product_transformation',
      shortName: '单订单配套',
      components: [
        { productId: productA, quantityPerBundle: 1 },
        { productId: productB, quantityPerBundle: 1 },
      ],
    });

    const bundle = (await receivingItems(shipmentId)).find((entry) => entry.productId === bundleId)!;
    expect(bundle.sourceType).toBe('bundle');
    expect(bundle.orderNumbers).toEqual(['5333333333333333333']);
    expect(bundle.orderNumberLabel).toBe('5333333333333333333');
    expect(bundle.orderNumberLabel).not.toContain('*');
  });

  it('summarizes multi-order bundles and exposes all source orders in detail', async () => {
    const docId = seedDocument();
    const orderA = seedOrder(docId, '5444444444444444444', 'TRACK-BUNDLE-A');
    const orderB = seedOrder(docId, '5555555555555555555', 'TRACK-BUNDLE-B');
    const productA = seedProduct(orderA, docId, '多单组件A');
    const productB = seedProduct(orderB, docId, '多单组件B');
    const shipmentId = seedShipment(['TRACK-BUNDLE-A', 'TRACK-BUNDLE-B']);

    const bundleId = createBundle({
      scope: 'global_product_transformation',
      shortName: '多订单配套',
      components: [
        { productId: productA, quantityPerBundle: 1 },
        { productId: productB, quantityPerBundle: 1 },
      ],
    });

    const bundle = (await receivingItems(shipmentId)).find((entry) => entry.productId === bundleId)!;
    expect(bundle.orderNumbers).toEqual(['5444444444444444444', '5555555555555555555']);
    expect(bundle.orderNumberLabel).toBe('2个来源订单');

    const detailRes = await getProductDetail(
      new Request(`http://localhost/api/products/${bundleId}`),
      { params: Promise.resolve({ id: String(bundleId) }) },
    );
    const detail = await detailRes.json();
    expect(detail.sourceOrderNumbers).toEqual(['5444444444444444444', '5555555555555555555']);
  });

  it('uses no order number for manual receiving products', async () => {
    const shipmentId = seedShipment([]);
    const result = createManualReceivingProduct({
      shipmentId,
      shortName: '手动点货商品',
      quantity: 3,
      priceMode: 'unit',
      amount: 2,
    });

    const manual = (await receivingItems(shipmentId)).find((entry) => entry.productId === result.productId)!;
    expect(manual.sourceType).toBe('manual_receiving');
    expect(manual.orderNumbers).toEqual([]);
    expect(manual.orderNumberLabel).toBe('无');
  });
});
