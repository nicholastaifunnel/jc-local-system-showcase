import { jsonError, jsonOk } from '@/lib/api-utils';
import { validateSelectedOrderIds } from '@/lib/order-product-excel';
import { previewGoogleSheetsSync } from '@/lib/google-sheets/sync-engine';
import { hasGoogleSheetsAuth } from '@/lib/google-sheets/auth';
import { ensureAppReady } from '@/lib/startup';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  ensureAppReady();
  if (!hasGoogleSheetsAuth()) return jsonError('Google 尚未连接', 400);
  let body: { orderDate?: unknown; orderIds?: unknown };
  try {
    body = await request.json() as { orderDate?: unknown; orderIds?: unknown };
  } catch {
    return jsonError('请求内容无效');
  }
  try {
    const orderIds = validateSelectedOrderIds(body.orderIds);
    const preview = await previewGoogleSheetsSync({
      orderDate: String(body.orderDate ?? ''),
      orderIds,
    });
    return jsonOk(preview);
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : '预览失败');
  }
}
