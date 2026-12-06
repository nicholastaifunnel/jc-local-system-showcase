import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { getDb } from './db';
import { IMAGE_DIR, relativeDataPath, resolveDataPath } from './paths';
import { productImageStorageIsShared, safeUploadBasename } from './source-image-reconciliation';

const ALLOWED_EXT = ['jpg', 'jpeg', 'png', 'webp'];

export interface ProductImageInfo {
  productId: number;
  hasImage: boolean;
  imageUrl: string | null;
}

type ImageRow = {
  id: number;
  product_id: number;
  stored_path: string;
  original_filename: string;
};

function extFromFilename(filename: string): string {
  const ext = path.extname(safeUploadBasename(filename)).slice(1).toLowerCase();
  if (!ALLOWED_EXT.includes(ext)) {
    throw new Error('仅支持 jpg、jpeg、png、webp 图片');
  }
  return ext === 'jpeg' ? '.jpg' : `.${ext}`;
}

function mimeFromExt(ext: string): string {
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  return 'image/jpeg';
}

export function getActiveImageRow(db: Database.Database, productId: number): ImageRow | undefined {
  return db
    .prepare(
      `SELECT id, product_id, stored_path, original_filename
       FROM product_images WHERE product_id = ? AND active = 1 AND status = 'active' LIMIT 1`,
    )
    .get(productId) as ImageRow | undefined;
}

export function toProductImageInfo(productId: number, row?: ImageRow): ProductImageInfo {
  return {
    productId,
    hasImage: !!row,
    imageUrl: row ? `/api/product-images/${productId}` : null,
  };
}

export function getProductImageInfo(productId: number): ProductImageInfo {
  const db = getDb();
  return toProductImageInfo(productId, getActiveImageRow(db, productId));
}

function assertProductExists(db: Database.Database, productId: number): void {
  const row = db.prepare(`SELECT id FROM products WHERE id = ? AND active = 1`).get(productId);
  if (!row) throw new Error('商品不存在');
}

export function swapProductImages(
  sourceProductId: number,
  targetProductId: number,
): { source: ProductImageInfo; target: ProductImageInfo } {
  if (sourceProductId === targetProductId) {
    const info = getProductImageInfo(sourceProductId);
    return { source: info, target: info };
  }

  const db = getDb();
  assertProductExists(db, sourceProductId);
  assertProductExists(db, targetProductId);

  const sourceImg = getActiveImageRow(db, sourceProductId);
  if (!sourceImg) throw new Error('来源商品没有图片，无法拖动');

  const targetImg = getActiveImageRow(db, targetProductId);

  db.transaction(() => {
    if (targetImg) {
      db.prepare(
        `UPDATE product_images SET product_id = CASE id WHEN ? THEN ? WHEN ? THEN ? END
         WHERE id IN (?, ?)`,
      ).run(sourceImg.id, targetProductId, targetImg.id, sourceProductId, sourceImg.id, targetImg.id);
    } else {
      db.prepare(`UPDATE product_images SET product_id = ? WHERE id = ?`).run(targetProductId, sourceImg.id);
    }
  })();

  return {
    source: getProductImageInfo(sourceProductId),
    target: getProductImageInfo(targetProductId),
  };
}

export function uploadProductImage(
  productId: number,
  buffer: Buffer,
  originalFilename: string,
): ProductImageInfo {
  const db = getDb();
  assertProductExists(db, productId);

  const ext = extFromFilename(originalFilename);
  const storedName = `${productId}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`;
  const absPath = path.join(IMAGE_DIR, storedName);
  const oldImg = getActiveImageRow(db, productId);

  try {
    fs.writeFileSync(absPath, buffer);
    const hash = crypto.createHash('sha256').update(buffer).digest('hex');

    db.transaction(() => {
      if (oldImg) {
        db.prepare(
          `UPDATE product_images SET active = 0, status = 'replaced', deleted_at = datetime('now') WHERE id = ?`,
        ).run(oldImg.id);
      }
      db.prepare(
        `INSERT INTO product_images (product_id, stored_path, original_filename, sha256, status)
         VALUES (?, ?, ?, ?, 'active')`,
      ).run(productId, relativeDataPath(absPath), safeUploadBasename(originalFilename), hash);
    })();

    if (oldImg) {
      try {
        const oldPath = resolveDataPath(oldImg.stored_path);
        if (!productImageStorageIsShared(db, oldImg.stored_path, oldImg.id) && fs.existsSync(oldPath)) {
          fs.unlinkSync(oldPath);
        }
      } catch {
        // best-effort cleanup
      }
    }

    return getProductImageInfo(productId);
  } catch (err) {
    try {
      if (fs.existsSync(absPath)) fs.unlinkSync(absPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

export function deleteProductImage(productId: number): ProductImageInfo {
  const db = getDb();
  assertProductExists(db, productId);

  const img = getActiveImageRow(db, productId);
  if (!img) return getProductImageInfo(productId);

  db.prepare(
    `UPDATE product_images SET active = 0, status = 'deleted', deleted_at = datetime('now') WHERE id = ?`,
  ).run(img.id);

  try {
    const absPath = resolveDataPath(img.stored_path);
    if (!productImageStorageIsShared(db, img.stored_path, img.id) && fs.existsSync(absPath)) {
      fs.unlinkSync(absPath);
    }
  } catch {
    // best-effort
  }

  return getProductImageInfo(productId);
}

export { mimeFromExt };
