import { ensureAppReady } from '@/lib/startup';
import { getShipmentWorkflow } from '@/lib/shipment-workflow';
import { jsonError, jsonOk, parseId } from '@/lib/api-utils';
import { getManualPullUnmatchedTrackings } from '@/lib/manual-whole-order-pull';

export const runtime = 'nodejs';
type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  ensureAppReady();
  const shipmentId = parseId((await context.params).id);
  if (!shipmentId) return jsonError('无效 ID', 400);
  const shipment = getShipmentWorkflow(shipmentId);
  if (!shipment) return jsonError('海运单不存在', 404);
  return jsonOk({ items: getManualPullUnmatchedTrackings(shipmentId, new URL(request.url).searchParams.get('search') ?? '') });
}
