import { ensureAppReady } from '@/lib/startup';
import { jsonError, jsonOk } from '@/lib/api-utils';
import {
  setReceivingManualVisibility,
  type ReceivingVisibilityAction,
} from '@/lib/receiving-visibility';
import { COMPLETED_SHIPMENT_WRITE_ERROR } from '@/lib/shipment-workflow';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  ensureAppReady();
  const body = (await request.json().catch(() => null)) as {
    shipmentId?: unknown;
    receivingIds?: unknown;
    action?: unknown;
  } | null;
  const shipmentId = Number(body?.shipmentId);
  const receivingIds = Array.isArray(body?.receivingIds) ? body.receivingIds.map(Number) : [];
  const action = body?.action as ReceivingVisibilityAction;

  try {
    return jsonOk(setReceivingManualVisibility({ shipmentId, receivingIds, action }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return jsonError(message, message === COMPLETED_SHIPMENT_WRITE_ERROR ? 409 : 400);
  }
}
