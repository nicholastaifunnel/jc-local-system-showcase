import { ensureAppReady } from '@/lib/startup';
import { getDb } from '@/lib/db';
import { jsonOk } from '@/lib/api-utils';

export const runtime = 'nodejs';

export async function GET() {
  ensureAppReady();
  const rows = getDb().prepare(
    `SELECT mp.id, mp.shipment_id, mp.target_tracking_id, mp.target_tracking_raw, mp.source_pdf_tracking_raw, mp.order_id, mp.status, mp.created_at,
            s.shipment_no, s.display_name, o.order_no_original,
            (SELECT COUNT(*) FROM shipment_manual_order_pull_products pp WHERE pp.pull_id = mp.id) AS product_count
     FROM shipment_manual_order_pulls mp JOIN shipments s ON s.id = mp.shipment_id JOIN orders o ON o.id = mp.order_id
     ORDER BY mp.created_at DESC LIMIT 20`,
  ).all();
  return jsonOk({ items: rows });
}
