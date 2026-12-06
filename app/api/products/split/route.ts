import { ensureAppReady } from '@/lib/startup';
import { splitProduct, type SplitChildInput } from '@/lib/product-transformation';
import {
  COMPLETED_SHIPMENT_WRITE_ERROR,
  assertShipmentWritable,
} from '@/lib/shipment-workflow';
import { jsonError, jsonOk } from '@/lib/api-utils';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  ensureAppReady();
  const body = (await request.json()) as {
    parentProductId?: number;
    children?: SplitChildInput[];
    scope?: 'global_product_transformation' | 'shipment_scoped_transformation';
    shipmentId?: number;
  };

  if (!body.parentProductId || !body.children?.length) {
    return jsonError('缺少拆分参数');
  }

  if (body.scope === 'shipment_scoped_transformation' || body.shipmentId) {
    if (!body.shipmentId) return jsonError('缺少 shipmentId');
    try {
      assertShipmentWritable(body.shipmentId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === COMPLETED_SHIPMENT_WRITE_ERROR) return jsonError(message, 409);
      return jsonError(message);
    }
  }

  try {
    const childIds = splitProduct({
      parentProductId: body.parentProductId,
      children: body.children,
      scope: body.scope ?? 'global_product_transformation',
      shipmentId: body.shipmentId,
    });
    return jsonOk({ childIds });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : String(err));
  }
}
