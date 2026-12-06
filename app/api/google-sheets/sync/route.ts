import { jsonError, jsonOk } from '@/lib/api-utils';
import { validateSelectedOrderIds } from '@/lib/order-product-excel';
import { executeGoogleSheetsSync } from '@/lib/google-sheets/sync-engine';
import { hasGoogleSheetsAuth } from '@/lib/google-sheets/auth';
import { ensureAppReady } from '@/lib/startup';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  ensureAppReady();
  if (!hasGoogleSheetsAuth()) return jsonError('Google 尚未连接', 400);
  let body: {
    orderDate?: unknown;
    orderIds?: unknown;
    updateOrderIds?: unknown;
    previewId?: unknown;
    planFingerprint?: unknown;
    confirmationRequestId?: unknown;
  };
  try {
    body = await request.json() as typeof body;
  } catch {
    return jsonError('请求内容无效');
  }
  try {
    const orderIds = validateSelectedOrderIds(body.orderIds);
    const updateOrderIds = Array.isArray(body.updateOrderIds)
      ? body.updateOrderIds.map(Number).filter((id) => Number.isInteger(id) && id > 0)
      : [];
    const result = await executeGoogleSheetsSync({
      orderDate: String(body.orderDate ?? ''),
      orderIds,
      updateOrderIds,
      previewId: String(body.previewId ?? ''),
      planFingerprint: String(body.planFingerprint ?? ''),
      confirmationRequestId: String(body.confirmationRequestId ?? ''),
    });
    return jsonOk(result);
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : '同步失败');
  }
}
