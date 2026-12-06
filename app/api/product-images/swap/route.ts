import { ensureAppReady } from '@/lib/startup';
import { jsonError, jsonOk } from '@/lib/api-utils';
import { swapProductImages } from '@/lib/product-image-service';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    ensureAppReady();
    const body = (await request.json()) as Record<string, unknown>;

    if (body.action !== 'swap_product_images') {
      return jsonError('未知操作');
    }

    const sourceProductId = parseInt(String(body.sourceProductId ?? ''), 10);
    const targetProductId = parseInt(String(body.targetProductId ?? ''), 10);

    if (!Number.isFinite(sourceProductId) || !Number.isFinite(targetProductId)) {
      return jsonError('无效商品 ID');
    }

    const result = swapProductImages(sourceProductId, targetProductId);
    return jsonOk({ success: true, ...result });
  } catch (err) {
    const message = err instanceof Error ? err.message : '图片交换失败';
    return jsonError(message, 400);
  }
}
