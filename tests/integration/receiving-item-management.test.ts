import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, runMigrations } from '@/lib/db';
import { resetTestDatabase } from '../helpers/db-reset';
import { createBundle } from '@/lib/product-transformation';
import { uploadProductImage, getActiveImageRow } from '@/lib/product-image-service';
import {
  getBundleImageCandidates,
  setBundleMainImageFromCandidate,
  registerBundleImageCandidates,
} from '@/lib/bundle-images';
import { createManualReceivingProduct, computeManualUnitCost } from '@/lib/manual-receiving';
import { cancelTransformation } from '@/lib/transformation-cancel';
import { IMAGE_DIR } from '@/lib/paths';
import { POST as addReceiving } from '@/app/api/receiving/add/route';

function seedBundleComponentsWithImages() {
  const db = getDb();
  db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status)
     VALUES ('a.pdf', 'files/pdfs/a.pdf', 'bundle-img-hash', 'success')`,
  ).run();
  const doc = db.prepare(`SELECT id FROM source_documents`).get() as { id: number };
  db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, '5111111111111111111', '5111111111111111111', 100, 1.6)`,
  ).run(doc.id);
  const order = db.prepare(`SELECT id FROM orders`).get() as { id: number };

  const p1 = db
    .prepare(
      `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_quantity, current_quantity,
        original_unit_price_rmb, original_line_total_rmb, reference_unit_cost_myr, short_name, short_name_status, source_type, active)
       VALUES (?, ?, 1, '组件A', 10, 10, 10, 100, 5, '组件A', 'completed', 'import', 1)`,
    )
    .run(order.id, doc.id);
  const p2 = db
    .prepare(
      `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_quantity, current_quantity,
        original_unit_price_rmb, original_line_total_rmb, reference_unit_cost_myr, short_name, short_name_status, source_type, active)
       VALUES (?, ?, 2, '组件B', 10, 10, 10, 100, 3, '组件B', 'completed', 'import', 1)`,
    )
    .run(order.id, doc.id);

  const productA = Number(p1.lastInsertRowid);
  const productB = Number(p2.lastInsertRowid);
  uploadProductImage(productA, Buffer.from('img-a'), 'a.jpg');
  uploadProductImage(productB, Buffer.from('img-b'), 'b.jpg');

  db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('60978115', '测试')`).run();
  const shipment = db.prepare(`SELECT id FROM shipments`).get() as { id: number };

  db.prepare(
    `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, status)
     VALUES (?, ?, 10, 10, 'draft')`,
  ).run(shipment.id, productA);
  db.prepare(
    `INSERT INTO receiving_records (shipment_id, product_id, default_quantity, received_quantity, status)
     VALUES (?, ?, 10, 10, 'draft')`,
  ).run(shipment.id, productB);

  return { productA, productB, shipmentId: shipment.id };
}

describe('bundle image candidates', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
    for (const f of fs.readdirSync(IMAGE_DIR)) {
      fs.unlinkSync(path.join(IMAGE_DIR, f));
    }
  });

  it('registers component images as bundle candidates', () => {
    const { productA, productB } = seedBundleComponentsWithImages();
    const bundleId = createBundle({
      scope: 'global_product_transformation',
      shortName: '测试配套',
      components: [
        { productId: productA, quantityPerBundle: 1 },
        { productId: productB, quantityPerBundle: 1 },
      ],
    });

    const { candidates } = getBundleImageCandidates(bundleId);
    expect(candidates.length).toBeGreaterThanOrEqual(2);
    expect(candidates.some((c) => c.sourceProductId === productA)).toBe(true);
    expect(candidates.some((c) => c.sourceProductId === productB)).toBe(true);
  });

  it('sets bundle main image from candidate without copying physical file', () => {
    const { productA, productB } = seedBundleComponentsWithImages();
    const bundleId = createBundle({
      scope: 'global_product_transformation',
      shortName: '测试配套',
      components: [
        { productId: productA, quantityPerBundle: 1 },
        { productId: productB, quantityPerBundle: 1 },
      ],
      selectedSourceProductId: productB,
    });

    const sourceB = getActiveImageRow(getDb(), productB)!;
    const bundleImage = getActiveImageRow(getDb(), bundleId)!;
    expect(bundleImage.stored_path).toBe(sourceB.stored_path);
    expect(getActiveImageRow(getDb(), productB)?.stored_path).toBe(sourceB.stored_path);

    const { candidates } = getBundleImageCandidates(bundleId);
    const other = candidates.find((c) => c.sourceProductId === productA);
    expect(other).toBeTruthy();
    setBundleMainImageFromCandidate(bundleId, other!.imageId);
    const bundleImage2 = getActiveImageRow(getDb(), bundleId)!;
    const sourceA = getActiveImageRow(getDb(), productA)!;
    expect(bundleImage2.stored_path).toBe(sourceA.stored_path);
  });

  it('cancel bundle deactivates bundle image but keeps component images', () => {
    const { productA, productB } = seedBundleComponentsWithImages();
    const bundleId = createBundle({
      scope: 'global_product_transformation',
      shortName: '测试配套',
      components: [
        { productId: productA, quantityPerBundle: 1 },
        { productId: productB, quantityPerBundle: 1 },
      ],
      selectedSourceProductId: productA,
    });

    cancelTransformation({ productId: bundleId });
    expect(getActiveImageRow(getDb(), bundleId)).toBeFalsy();
    expect(getActiveImageRow(getDb(), productA)).toBeTruthy();
    expect(getActiveImageRow(getDb(), productB)).toBeTruthy();
  });

  it('deleting bundle image association does not remove source product image', () => {
    const { productA, productB } = seedBundleComponentsWithImages();
    const bundleId = createBundle({
      scope: 'global_product_transformation',
      shortName: '测试配套',
      components: [
        { productId: productA, quantityPerBundle: 1 },
        { productId: productB, quantityPerBundle: 1 },
      ],
    });
    registerBundleImageCandidates(getDb(), bundleId, [productA, productB]);
    const imgA = getActiveImageRow(getDb(), productA)!;
    setBundleMainImageFromCandidate(bundleId, imgA.id);
    const db = getDb();
    db.prepare(
      `UPDATE product_images SET active = 0, status = 'inactive' WHERE product_id = ? AND active = 1`,
    ).run(bundleId);
    expect(getActiveImageRow(db, productA)).toBeTruthy();
  });
});

describe('manual receiving product', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
  });

  it('computes unit and total price modes', () => {
    expect(computeManualUnitCost(10, 'unit', 2.5)).toBe(2.5);
    expect(computeManualUnitCost(5, 'total', 20)).toBe(4);
  });

  it('creates product, shipment link, and draft receiving record', () => {
    const db = getDb();
    db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('60978115', '测试')`).run();
    const shipment = db.prepare(`SELECT id FROM shipments`).get() as { id: number };

    const result = createManualReceivingProduct({
      shipmentId: shipment.id,
      shortName: '手动测试商品A',
      quantity: 10,
      priceMode: 'unit',
      amount: 2.5,
    });

    const product = db
      .prepare(`SELECT original_name, short_name, source_type, reference_unit_cost_myr FROM products WHERE id = ?`)
      .get(result.productId) as {
      original_name: string;
      short_name: string;
      source_type: string;
      reference_unit_cost_myr: number;
    };
    expect(product.original_name).toBe('手动测试商品A');
    expect(product.short_name).toBe('手动测试商品A');
    expect(product.source_type).toBe('manual_receiving');
    expect(product.reference_unit_cost_myr).toBe(2.5);

    const receiving = db
      .prepare(`SELECT status, product_code, received_quantity FROM receiving_records WHERE id = ?`)
      .get(result.receivingRecordId) as { status: string; product_code: string | null; received_quantity: number };
    expect(receiving.status).toBe('draft');
    expect(receiving.product_code).toBeNull();
    expect(receiving.received_quantity).toBe(10);

    const link = db
      .prepare(`SELECT COUNT(*) as c FROM shipment_product_links WHERE shipment_id = ? AND product_id = ?`)
      .get(shipment.id, result.productId) as { c: number };
    expect(link.c).toBe(1);
  });

  it('accepts manual add via API with optional image', async () => {
    const db = getDb();
    db.prepare(`INSERT INTO shipments (shipment_no, display_name) VALUES ('60978115', '测试')`).run();
    const shipment = db.prepare(`SELECT id FROM shipments`).get() as { id: number };

    const form = new FormData();
    form.append('shipmentId', String(shipment.id));
    form.append('shortName', '手动测试商品B');
    form.append('quantity', '5');
    form.append('priceMode', 'total');
    form.append('amount', '20');
    form.append('image', new File([Buffer.from('test-img')], 'photo.jpg', { type: 'image/jpeg' }));

    const res = await addReceiving(
      new Request('http://localhost/api/receiving/add', { method: 'POST', body: form }),
    );
    const body = await res.json();
    expect(body.error).toBeUndefined();
    expect(body.unitCost).toBe(4);
    expect(getActiveImageRow(db, body.productId)).toBeTruthy();
  });
});
