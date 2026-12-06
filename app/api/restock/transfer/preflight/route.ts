import { ensureAppReady } from '@/lib/startup';
import { jsonError, jsonOk } from '@/lib/api-utils';
import { preflightRestockTransfer } from '@/lib/restock';
import { COMPLETED_SHIPMENT_WRITE_ERROR } from '@/lib/shipment-workflow';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  ensureAppReady();
  const body = await request.json().catch(() => null) as { linkIds?: unknown; targetShipmentId?: unknown } | null;
  try {
    return jsonOk(preflightRestockTransfer({
      linkIds: Array.isArray(body?.linkIds) ? body.linkIds.map(Number) : [],
      targetShipmentId: Number(body?.targetShipmentId),
    }));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return jsonError(message, message === COMPLETED_SHIPMENT_WRITE_ERROR ? 409 : 400);
  }
}
