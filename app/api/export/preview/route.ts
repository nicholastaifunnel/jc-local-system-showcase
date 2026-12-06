import { ensureAppReady } from '@/lib/startup';
import { getExportPreview } from '@/lib/export';
import { jsonError, jsonOk } from '@/lib/api-utils';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  ensureAppReady();
  const { searchParams } = new URL(request.url);
  const shipmentId = parseInt(searchParams.get('shipmentId') ?? '', 10);

  if (!Number.isFinite(shipmentId) || shipmentId <= 0) {
    return jsonError('缺少 shipmentId');
  }

  const preview = getExportPreview(shipmentId);
  return jsonOk(preview);
}
