import fs from 'fs';
import { getDb, getSetting, setSetting } from './db';
import { resolveDataPath } from './paths';
import { logger } from './logger';
import { productImageStorageIsShared } from './source-image-reconciliation';

function addNaturalMonths(date: Date, months: number): Date {
  const d = new Date(date);
  d.setMonth(d.getMonth() + months);
  return d;
}

export function getRetentionMonths(): number {
  const v = parseInt(getSetting('image_retention_months', '3'), 10);
  if (v === 0) return -1; // permanent
  return [1, 3, 6].includes(v) ? v : 3;
}

export function cleanupExpiredImages(): number {
  const months = getRetentionMonths();
  if (months < 0) return 0;

  const db = getDb();
  const now = new Date();
  let deleted = 0;

  const images = db
    .prepare(
      `SELECT id, stored_path, imported_at FROM product_images WHERE status = 'active' AND active = 1`,
    )
    .all() as Array<{ id: number; stored_path: string; imported_at: string }>;

  const txn = db.transaction(() => {
    for (const img of images) {
      const imported = new Date(img.imported_at);
      const expires = addNaturalMonths(imported, months);
      if (now < expires) continue;

      try {
        const abs = resolveDataPath(img.stored_path);
        if (!productImageStorageIsShared(db, img.stored_path, img.id) && fs.existsSync(abs)) {
          fs.unlinkSync(abs);
        }
      } catch {
        // path error — still mark deleted
      }

      db.prepare(
        `UPDATE product_images SET status = 'expired_deleted', deleted_at = datetime('now'), active = 0 WHERE id = ?`,
      ).run(img.id);
      deleted += 1;
    }
  });
  txn();

  setSetting('last_image_cleanup_at', new Date().toISOString());
  setSetting('last_image_cleanup_count', String(deleted));
  logger.info('Image cleanup completed', { deleted });
  return deleted;
}

export function runDailyImageCleanupIfNeeded(): void {
  const today = new Date().toISOString().slice(0, 10);
  const last = getSetting('last_daily_maintenance_date', '');
  if (last === today) {
    const cleanupLast = getSetting('last_image_cleanup_at', '').slice(0, 10);
    if (cleanupLast === today) return;
  }
  cleanupExpiredImages();
}
