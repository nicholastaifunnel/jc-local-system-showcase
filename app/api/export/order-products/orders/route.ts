import { jsonError, jsonOk } from '@/lib/api-utils';
import { listOrderProductExportOrders } from '@/lib/order-product-excel';
import { ensureAppReady } from '@/lib/startup';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  ensureAppReady();
  const orderDate = new URL(request.url).searchParams.get('orderDate');
  try {
    return jsonOk({ items: listOrderProductExportOrders(orderDate ?? '') });
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : '下单日期无效');
  }
}
