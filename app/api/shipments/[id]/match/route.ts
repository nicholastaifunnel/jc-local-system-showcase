import { ensureAppReady } from '@/lib/startup';
import { executeShipmentMatching } from '@/lib/matching';
import {
  COMPLETED_SHIPMENT_MATCH_ERROR,
  getShipmentWorkflow,
} from '@/lib/shipment-workflow';
import { jsonError, jsonOk, parseId } from '@/lib/api-utils';

export const runtime = 'nodejs';

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  ensureAppReady();
  const id = parseId((await context.params).id);
  if (!id) return jsonError('无效 ID', 400);
  const body = await request.json().catch(() => null) as { confirm?: unknown; shipmentId?: unknown } | null;
  if (body?.confirm !== true || (body.shipmentId != null && Number(body.shipmentId) !== id)) {
    return jsonError('请确认当前海运批次后再重新匹配', 400);
  }

  const shipment = getShipmentWorkflow(id);
  if (!shipment) return jsonError('海运单不存在', 404);
  if (shipment.workflow_status === 'completed') {
    return jsonError(COMPLETED_SHIPMENT_MATCH_ERROR, 409);
  }

  const summary = executeShipmentMatching(id);
  return jsonOk(summary);
}
