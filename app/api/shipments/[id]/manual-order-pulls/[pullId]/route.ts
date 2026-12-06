import { ensureAppReady } from '@/lib/startup';
import { jsonError, jsonOk, parseId } from '@/lib/api-utils';
import { undoWholeOrderPull } from '@/lib/manual-whole-order-pull';

export const runtime = 'nodejs';
type RouteContext = { params: Promise<{ id: string; pullId: string }> };

export async function DELETE(_request: Request, context: RouteContext) {
  ensureAppReady();
  const params = await context.params;
  const shipmentId = parseId(params.id); const pullId = parseId(params.pullId);
  if (!shipmentId || !pullId) return jsonError('无效 ID', 400);
  try { return jsonOk(undoWholeOrderPull(shipmentId, pullId)); }
  catch (err) { return jsonError(err instanceof Error ? err.message : String(err), 409); }
}
