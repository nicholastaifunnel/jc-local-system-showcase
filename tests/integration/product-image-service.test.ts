import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetTestDatabase } from '../helpers/db-reset';
import { runMigrations, getDb } from '@/lib/db';
import { IMAGE_DIR } from '@/lib/paths';
import {
  deleteProductImage,
  getActiveImageRow,
  swapProductImages,
  uploadProductImage,
} from '@/lib/product-image-service';

function seedTwoProducts() {
  const db = getDb();
  db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status, order_count, total_rmb)
     VALUES ('p.pdf', 'files/pdfs/p.pdf', 'hash-img', 'success', 1, 10)`,
  ).run();
  const doc = db.prepare(`SELECT id FROM source_documents LIMIT 1`).get() as { id: number };
  db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, '5110000000000000001', '5110000000000000001', 10, 1.6)`,
  ).run(doc.id);
  const order = db.prepare(`SELECT id FROM orders LIMIT 1`).get() as { id: number };

  const p1 = db
    .prepare(
      `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
        original_quantity, original_unit_price_rmb, original_line_total_rmb, current_quantity, short_name_status, source_type, active)
       VALUES (?, ?, 1, '商品A', '', '', 1, 1, 1, 1, 'pending', 'import', 1)`,
    )
    .run(order.id, doc.id);
  const p2 = db
    .prepare(
      `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
        original_quantity, original_unit_price_rmb, original_line_total_rmb, current_quantity, short_name_status, source_type, active)
       VALUES (?, ?, 2, '商品B', '', '', 1, 1, 1, 1, 'pending', 'import', 1)`,
    )
    .run(order.id, doc.id);

  return { productA: Number(p1.lastInsertRowid), productB: Number(p2.lastInsertRowid) };
}

describe('product-image-service', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
    for (const f of fs.readdirSync(IMAGE_DIR)) {
      fs.unlinkSync(path.join(IMAGE_DIR, f));
    }
  });

  it('uploads image for product without picture', () => {
    const { productA } = seedTwoProducts();
    const info = uploadProductImage(productA, Buffer.from('img-a'), 'photo.jpg');
    expect(info.hasImage).toBe(true);
    expect(getActiveImageRow(getDb(), productA)).toBeTruthy();
  });

  it('swaps images between two products without moving files', () => {
    const { productA, productB } = seedTwoProducts();
    uploadProductImage(productA, Buffer.from('img-a'), 'a.jpg');
    uploadProductImage(productB, Buffer.from('img-b'), 'b.jpg');

    const rowA = getActiveImageRow(getDb(), productA)!;
    const rowB = getActiveImageRow(getDb(), productB)!;
    const pathA = rowA.stored_path;
    const pathB = rowB.stored_path;

    const result = swapProductImages(productA, productB);
    expect(result.source.hasImage).toBe(true);
    expect(result.target.hasImage).toBe(true);

    const newA = getActiveImageRow(getDb(), productA)!;
    const newB = getActiveImageRow(getDb(), productB)!;
    expect(newA.stored_path).toBe(pathB);
    expect(newB.stored_path).toBe(pathA);
  });

  it('moves image from product with picture to empty product', () => {
    const { productA, productB } = seedTwoProducts();
    uploadProductImage(productA, Buffer.from('img-a'), 'a.jpg');

    const pathA = getActiveImageRow(getDb(), productA)!.stored_path;
    const result = swapProductImages(productA, productB);

    expect(result.source.hasImage).toBe(false);
    expect(result.target.hasImage).toBe(true);
    expect(getActiveImageRow(getDb(), productB)!.stored_path).toBe(pathA);
    expect(getActiveImageRow(getDb(), productA)).toBeUndefined();
  });

  it('no-ops when swapping same product', () => {
    const { productA } = seedTwoProducts();
    uploadProductImage(productA, Buffer.from('img-a'), 'a.jpg');
    const before = getActiveImageRow(getDb(), productA)!.stored_path;
    swapProductImages(productA, productA);
    expect(getActiveImageRow(getDb(), productA)!.stored_path).toBe(before);
  });

  it('deletes image without deleting product', () => {
    const { productA } = seedTwoProducts();
    uploadProductImage(productA, Buffer.from('img-a'), 'a.jpg');
    const info = deleteProductImage(productA);
    expect(info.hasImage).toBe(false);
    expect(getDb().prepare(`SELECT id FROM products WHERE id = ?`).get(productA)).toBeTruthy();
    expect(getActiveImageRow(getDb(), productA)).toBeUndefined();
  });

  it('keeps at most one active image per product after replace', () => {
    const { productA } = seedTwoProducts();
    uploadProductImage(productA, Buffer.from('img-a'), 'a.jpg');
    uploadProductImage(productA, Buffer.from('img-b'), 'b.jpg');
    const active = getDb()
      .prepare(
        `SELECT COUNT(*) as c FROM product_images WHERE product_id = ? AND active = 1 AND status = 'active'`,
      )
      .get(productA) as { c: number };
    expect(active.c).toBe(1);
  });
});
