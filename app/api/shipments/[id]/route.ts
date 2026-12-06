import { ensureAppReady } from '@/lib/startup';
import { getDb } from '@/lib/db';
import { jsonError, jsonOk, parseId } from '@/lib/api-utils';

export const runtime = 'nodejs';

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  ensureAppReady();
  const id = parseId((await context.params).id);
  if (!id) return jsonError('无效 ID', 400);

  const db = getDb();
  const shipment = db
    .prepare(
      `SELECT s.*,
              (SELECT COUNT(*) FROM shipment_tracking_items sti WHERE sti.shipment_id = s.id) as tracking_count,
              (SELECT COUNT(*) FROM shipment_product_links spl WHERE spl.shipment_id = s.id) as linked_count
       FROM shipments s WHERE s.id = ?`,
    )
    .get(id);

  if (!shipment) return jsonError('海运单不存在', 404);
  return jsonOk(shipment);
}

export async function PATCH(request: Request, context: RouteContext) {
  ensureAppReady();
  const id = parseId((await context.params).id);
  if (!id) return jsonError('无效 ID', 400);

  const body = (await request.json()) as { displayName?: string };
  if (typeof body.displayName !== 'string') return jsonError('缺少 displayName');

  const db = getDb();
  const result = db.prepare(`UPDATE shipments SET display_name = ? WHERE id = ?`).run(body.displayName, id);
  if (result.changes === 0) return jsonError('海运单不存在', 404);

  const shipment = db.prepare(`SELECT * FROM shipments WHERE id = ?`).get(id);
  return jsonOk(shipment);
}
