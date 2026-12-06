import { jsonError } from '@/lib/api-utils';
import {
  buildSelectedOrderProductExcel,
  getOrderProductExcelMimeType,
} from '@/lib/order-product-excel';
import { ensureAppReady } from '@/lib/startup';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  ensureAppReady();
  let body: { orderDate?: unknown; orderIds?: unknown };
  try {
    body = await request.json() as { orderDate?: unknown; orderIds?: unknown };
  } catch {
    return jsonError('请求内容无效');
  }
  try {
    const result = await buildSelectedOrderProductExcel(body.orderDate as string, body.orderIds);
    const bodyBytes = new Uint8Array(result.buffer.byteLength);
    bodyBytes.set(result.buffer);
    return new Response(bodyBytes, {
      headers: {
        'Content-Type': getOrderProductExcelMimeType(),
        'Content-Length': String(result.buffer.length),
        'Content-Disposition': `attachment; filename="order-products.xlsx"; filename*=UTF-8''${encodeURIComponent(result.filename)}`,
      },
    });
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : '生成产品资料 Excel 失败');
  }
}
