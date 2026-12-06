import { ensureAppReady } from '@/lib/startup';
import { jsonError, jsonOk } from '@/lib/api-utils';
import { findOrdersByPdfTracking } from '@/lib/manual-whole-order-pull';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  ensureAppReady();
  const url = new URL(request.url);
  const shipmentId = Number(url.searchParams.get('shipmentId'));
  const tracking = url.searchParams.get('tracking') ?? '';
  if (!Number.isInteger(shipmentId) || shipmentId <= 0) return jsonError('请选择海运批次', 400);
  try { return jsonOk(findOrdersByPdfTracking(shipmentId, tracking)); }
  catch (err) { return jsonError(err instanceof Error ? err.message : String(err), 400); }
}
