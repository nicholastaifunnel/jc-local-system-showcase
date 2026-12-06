import { ensureAppReady } from '@/lib/startup';
import { getDb } from '@/lib/db';
import { jsonOk } from '@/lib/api-utils';
import { getManualPullUnmatchedTrackings } from '@/lib/manual-whole-order-pull';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  ensureAppReady();
  const shipmentId = Number(new URL(request.url).searchParams.get('shipmentId'));
  if (Number.isInteger(shipmentId) && shipmentId > 0) {
    return jsonOk({ items: getManualPullUnmatchedTrackings(shipmentId, new URL(request.url).searchParams.get('search') ?? '') });
  }
  const db = getDb();
  const rows = db.prepare(
    `SELECT s.id, s.shipment_no, s.display_name, COUNT(sti.id) AS unmatched_count
     FROM shipments s JOIN shipment_tracking_items sti ON sti.shipment_id = s.id
     WHERE s.workflow_status = 'in_progress'
       AND NOT EXISTS (SELECT 1 FROM order_identifiers oi WHERE oi.normalized_value = sti.tracking_normalized)
       AND NOT EXISTS (SELECT 1 FROM shipment_manual_order_pulls mp WHERE mp.shipment_id = sti.shipment_id AND mp.target_tracking_id = sti.id AND mp.status = 'active')
     GROUP BY s.id ORDER BY s.imported_at DESC`,
  ).all() as Array<{ id: number; shipment_no: string; display_name: string; unmatched_count: number }>;
  return jsonOk({ items: rows.map((row) => ({ id: row.id, shipmentNo: row.shipment_no, displayName: row.display_name, unmatchedCount: row.unmatched_count })) });
}
