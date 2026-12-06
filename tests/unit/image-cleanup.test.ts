import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb, runMigrations, setSetting } from '@/lib/db';
import { cleanupExpiredImages } from '@/lib/image-cleanup';
import { IMAGE_DIR, PDF_DIR } from '@/lib/paths';
import { resetTestDatabase } from '../helpers/db-reset';

function seedImage(importedAt: string, relPath: string) {
  const db = getDb();
  db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status)
     VALUES ('doc.pdf', 'files/pdfs/doc.pdf', ?, 'success')`,
  ).run(`hash-${relPath}`);

  const doc = db.prepare(`SELECT id FROM source_documents WHERE sha256 = ?`).get(`hash-${relPath}`) as {
    id: number;
  };

  db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
     VALUES (?, 'order1', 'order1', 10, 1.6)`,
  ).run(doc.id);
  const order = db.prepare(`SELECT id FROM orders WHERE document_id = ?`).get(doc.id) as { id: number };

  db.prepare(
    `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
      original_quantity, original_unit_price_rmb, original_line_total_rmb, current_quantity, short_name_status, source_type, active)
     VALUES (?, ?, 1, '商品', '', '', 1, 1, 1, 1, 'pending', 'import', 1)`,
  ).run(order.id, doc.id);

  const product = db.prepare(`SELECT id FROM products WHERE order_id = ?`).get(order.id) as { id: number };

  const absPath = path.join(IMAGE_DIR, relPath);
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, 'fake-image');

  db.prepare(
    `INSERT INTO product_images (product_id, stored_path, original_filename, imported_at, status, active)
     VALUES (?, ?, ?, ?, 'active', 1)`,
  ).run(product.id, `files/images/${relPath}`, '1.jpg', importedAt);

  return { productId: product.id, absPath };
}

describe('image retention cleanup', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
    setSetting('image_retention_months', '3');
    fs.mkdirSync(IMAGE_DIR, { recursive: true });
    fs.mkdirSync(PDF_DIR, { recursive: true });
  });

  describe('TC41: images older than 3 natural months are deleted', () => {
    it('marks expired images and removes files', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-10-16T12:00:00Z'));

      const { absPath } = seedImage('2026-07-15T10:00:00Z', 'old.jpg');
      expect(fs.existsSync(absPath)).toBe(true);

      const deleted = cleanupExpiredImages();
      expect(deleted).toBe(1);
      expect(fs.existsSync(absPath)).toBe(false);

      const row = getDb()
        .prepare(`SELECT status FROM product_images WHERE original_filename = '1.jpg'`)
        .get() as { status: string };
      expect(row.status).toBe('expired_deleted');

      vi.useRealTimers();
    });
  });

  describe('TC42: images within 3 months are kept', () => {
    it('does not delete recent images', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-09-01T12:00:00Z'));

      const { absPath } = seedImage('2026-07-15T10:00:00Z', 'recent.jpg');
      const deleted = cleanupExpiredImages();
      expect(deleted).toBe(0);
      expect(fs.existsSync(absPath)).toBe(true);

      vi.useRealTimers();
    });
  });

  describe('TC43: PDF files are never deleted by image cleanup', () => {
    it('only touches product_images records', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));

      const pdfPath = path.join(PDF_DIR, 'keep.pdf');
      fs.writeFileSync(pdfPath, '%PDF-1.4');
      seedImage('2025-01-01T10:00:00Z', 'expire.jpg');

      cleanupExpiredImages();
      expect(fs.existsSync(pdfPath)).toBe(true);

      vi.useRealTimers();
    });
  });
});
