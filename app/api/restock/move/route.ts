import { ensureAppReady } from '@/lib/startup';
import { jsonError, jsonOk } from '@/lib/api-utils';
import { moveReceivingToRestock } from '@/lib/restock';
import { COMPLETED_SHIPMENT_WRITE_ERROR } from '@/lib/shipment-workflow';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  ensureAppReady();
  const body = await request.json().catch(() => null) as { shipmentId?: unknown; receivingIds?: unknown } | null;
  try {
    return jsonOk(moveReceivingToRestock({
      shipmentId: Number(body?.shipmentId),
      receivingIds: Array.isArray(body?.receivingIds) ? body.receivingIds.map(Number) : [],
    }));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return jsonError(message, message === COMPLETED_SHIPMENT_WRITE_ERROR ? 409 : 400);
  }
}
