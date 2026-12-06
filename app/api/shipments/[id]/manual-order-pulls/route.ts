import { ensureAppReady } from '@/lib/startup';
import { jsonError, jsonOk, parseId } from '@/lib/api-utils';
import { pullWholeOrders } from '@/lib/manual-whole-order-pull';

export const runtime = 'nodejs';
type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  ensureAppReady();
  const shipmentId = parseId((await context.params).id);
  if (!shipmentId) return jsonError('无效 ID', 400);
  const body = (await request.json()) as { targetTrackingId?: unknown; sourcePdfTracking?: unknown; orderIds?: unknown };
  const targetTrackingId = Number(body.targetTrackingId);
  const orderIds = Array.isArray(body.orderIds) ? body.orderIds.map(Number) : [];
  if (!Number.isInteger(targetTrackingId) || typeof body.sourcePdfTracking !== 'string') return jsonError('整单拉入参数无效', 400);
  try { return jsonOk(pullWholeOrders({ shipmentId, targetTrackingId, sourcePdfTracking: body.sourcePdfTracking, orderIds })); }
  catch (err) { return jsonError(err instanceof Error ? err.message : String(err), 409); }
}
