import { ensureAppReady } from '@/lib/startup';
import { getDb, getSetting } from '@/lib/db';
import { jsonOk } from '@/lib/api-utils';
import { readPersistedShipmentMatchSummaries } from '@/lib/shipment-match-summary';

export const runtime = 'nodejs';

export async function GET() {
  ensureAppReady();
  const db = getDb();

  const pendingShortNames = (
    db
      .prepare(
        `SELECT COUNT(*) as c FROM products WHERE active = 1 AND short_name_status = 'pending' AND source_type != 'split_parent'`,
      )
      .get() as { c: number }
  ).c;

  const productsNotInShipment = (
    db
      .prepare(
        `SELECT COUNT(*) as c FROM products p
         WHERE p.active = 1 AND p.source_type != 'split_parent'
         AND NOT EXISTS (SELECT 1 FROM shipment_product_links spl WHERE spl.product_id = p.id)`,
      )
      .get() as { c: number }
  ).c;

  const shipmentCount = (db.prepare(`SELECT COUNT(*) as c FROM shipments`).get() as { c: number }).c;

  const shipmentIds = (db.prepare(`SELECT id FROM shipments`).all() as Array<{ id: number }>).map((shipment) => shipment.id);
  const unmatchedTracking = [...readPersistedShipmentMatchSummaries(shipmentIds, db).values()]
    .reduce((sum, summary) => sum + summary.unmatchedTrackingCount, 0);

  const draftReceiving = (
    db.prepare(`SELECT COUNT(*) as c FROM receiving_records WHERE status = 'draft'`).get() as { c: number }
  ).c;

  const confirmedExportable = (
    db
      .prepare(
        `SELECT COUNT(*) as c FROM receiving_records rr
         JOIN products p ON p.id = rr.product_id
         WHERE rr.status = 'confirmed' AND rr.product_code IS NOT NULL AND rr.product_code != '' AND p.active = 1`,
      )
      .get() as { c: number }
  ).c;

  return jsonOk({
    pendingShortNames,
    productsNotInShipment,
    shipmentCount,
    unmatchedTracking,
    draftReceiving,
    confirmedExportable,
    lastBackup: getSetting('last_db_backup_at', ''),
    lastImageCleanup: getSetting('last_image_cleanup_at', ''),
    lastImageCleanupCount: getSetting('last_image_cleanup_count', '0'),
  });
}
