import { ensureAppReady } from '@/lib/startup';
import { jsonError, jsonOk } from '@/lib/api-utils';
import { deleteManualReceivingProduct } from '@/lib/manual-receiving-deletion';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  ensureAppReady();

  try {
    const body = (await request.json()) as Record<string, unknown>;
    const productId = Number(body.productId);
    const shipmentId = Number(body.shipmentId);

    // Client hints are never trusted for authorization.
    void body.canDelete;
    void body.isManual;
    void body.source;
    void body.sourceType;
    void body.orderId;

    if (!Number.isFinite(productId) || productId <= 0) {
      return jsonError('无效的商品 ID', 400);
    }
    if (!Number.isFinite(shipmentId) || shipmentId <= 0) {
      return jsonError('无效的海运批次 ID', 400);
    }

    const result = deleteManualReceivingProduct(productId, shipmentId);
    return jsonOk({
      success: true,
      ...result,
      retainedSharedFile: result.imageCleanup.retainedSharedFiles.length > 0,
      cleanupWarning:
        result.imageCleanup.warnings.length > 0 ? result.imageCleanup.warnings.join('；') : null,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const reasonCode =
      err && typeof err === 'object' && 'reasonCode' in err
        ? String((err as { reasonCode?: string }).reasonCode)
        : undefined;
    const status =
      err && typeof err === 'object' && 'status' in err && typeof (err as { status?: number }).status === 'number'
        ? (err as { status: number }).status
        : message.includes('不存在')
          ? 404
          : 409;
    return jsonError(message, status, reasonCode);
  }
}
