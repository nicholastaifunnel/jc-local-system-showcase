import { ensureAppReady } from '@/lib/startup';
import { getUnmatchedTracking } from '@/lib/matching';
import { getDb } from '@/lib/db';
import { jsonError, jsonOk, parseId } from '@/lib/api-utils';

export const runtime = 'nodejs';

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  ensureAppReady();
  const id = parseId((await context.params).id);
  if (!id) return jsonError('无效 ID', 400);

  const exists = getDb().prepare(`SELECT id FROM shipments WHERE id = ?`).get(id);
  if (!exists) return jsonError('海运单不存在', 404);

  const items = getUnmatchedTracking(id);
  return jsonOk({ items, count: items.length });
}
