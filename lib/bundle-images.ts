import type Database from 'better-sqlite3';
import { getDb } from './db';
import { getActiveImageRow, toProductImageInfo } from './product-image-service';

export interface BundleImageCandidate {
  imageId: number;
  sourceProductId: number;
  sourceProductName: string;
  imageUrl: string;
  isCurrentBundleImage: boolean;
}

export function registerBundleImageCandidates(
  db: Database.Database,
  bundleProductId: number,
  componentProductIds: number[],
) {
  const insert = db.prepare(
    `INSERT OR IGNORE INTO bundle_image_candidates (bundle_product_id, source_product_id, source_image_id)
     VALUES (?, ?, ?)`,
  );
  for (const componentId of componentProductIds) {
    const images = db
      .prepare(
        `SELECT id FROM product_images WHERE product_id = ? AND active = 1 AND status = 'active'`,
      )
      .all(componentId) as Array<{ id: number }>;
    for (const img of images) {
      insert.run(bundleProductId, componentId, img.id);
    }
  }
}

export function getBundleImageCandidates(bundleProductId: number): {
  currentImage: { hasImage: boolean; imageUrl: string | null };
  candidates: BundleImageCandidate[];
} {
  const db = getDb();
  const currentRow = getActiveImageRow(db, bundleProductId);
  const currentImage = toProductImageInfo(bundleProductId, currentRow);

  const rows = db
    .prepare(
      `SELECT bic.source_image_id, bic.source_product_id, pi.stored_path,
              p.short_name, p.original_name,
              CASE WHEN pi.id = ? THEN 1 ELSE 0 END as is_current
       FROM bundle_image_candidates bic
       JOIN product_images pi ON pi.id = bic.source_image_id
       JOIN products p ON p.id = bic.source_product_id
       WHERE bic.bundle_product_id = ?
         AND pi.active = 1 AND pi.status = 'active'
       ORDER BY bic.id`,
    )
    .all(currentRow?.id ?? -1, bundleProductId) as Array<{
    source_image_id: number;
    source_product_id: number;
    short_name: string;
    original_name: string;
    is_current: number;
  }>;

  const seen = new Set<number>();
  const candidates: BundleImageCandidate[] = [];
  for (const row of rows) {
    if (seen.has(row.source_image_id)) continue;
    seen.add(row.source_image_id);
    candidates.push({
      imageId: row.source_image_id,
      sourceProductId: row.source_product_id,
      sourceProductName: row.short_name || row.original_name,
      imageUrl: `/api/product-images/${row.source_product_id}?imageId=${row.source_image_id}`,
      isCurrentBundleImage: row.is_current === 1,
    });
  }

  return { currentImage, candidates };
}

export function setBundleMainImageFromCandidateInTx(
  db: Database.Database,
  bundleProductId: number,
  sourceImageId: number,
) {
  const source = db
    .prepare(`SELECT * FROM product_images WHERE id = ? AND active = 1`)
    .get(sourceImageId) as
    | {
        id: number;
        stored_path: string;
        original_filename: string;
        sha256: string | null;
      }
    | undefined;
  if (!source) throw new Error('来源图片不存在');

  const candidate = db
    .prepare(
      `SELECT 1 FROM bundle_image_candidates WHERE bundle_product_id = ? AND source_image_id = ?`,
    )
    .get(bundleProductId, sourceImageId);
  if (!candidate) throw new Error('该图片不是此配套的候选图片');

  const old = getActiveImageRow(db, bundleProductId);
  if (old) {
    db.prepare(
      `UPDATE product_images SET active = 0, status = 'inactive', deleted_at = datetime('now') WHERE id = ?`,
    ).run(old.id);
  }
  db.prepare(
    `INSERT INTO product_images (product_id, stored_path, original_filename, sha256, status)
     VALUES (?, ?, ?, ?, 'active')`,
  ).run(bundleProductId, source.stored_path, source.original_filename, source.sha256);
}

export function setBundleMainImageFromCandidate(bundleProductId: number, sourceImageId: number) {
  const db = getDb();
  db.transaction(() => {
    setBundleMainImageFromCandidateInTx(db, bundleProductId, sourceImageId);
  })();
  return toProductImageInfo(bundleProductId, getActiveImageRow(db, bundleProductId));
}

export function deactivateBundleMainImage(bundleProductId: number) {
  const db = getDb();
  const img = getActiveImageRow(db, bundleProductId);
  if (!img) return toProductImageInfo(bundleProductId);

  db.prepare(
    `UPDATE product_images SET active = 0, status = 'inactive', deleted_at = datetime('now') WHERE id = ?`,
  ).run(img.id);

  return toProductImageInfo(bundleProductId);
}
