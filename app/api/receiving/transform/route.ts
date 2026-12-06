import { ensureAppReady } from '@/lib/startup';
import { createBundle, splitProduct } from '@/lib/product-transformation';
import {
  COMPLETED_SHIPMENT_WRITE_ERROR,
  assertShipmentWritable,
} from '@/lib/shipment-workflow';
import { jsonError, jsonOk } from '@/lib/api-utils';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  ensureAppReady();
  const body = (await request.json()) as {
    action?: 'bundle' | 'split';
    shipmentId?: number;
    shortName?: string;
    bundleQuantity?: number;
    components?: Array<{ productId: number; quantityPerBundle: number }>;
    selectedSourceProductId?: number | null;
    requestId?: string;
    parentProductId?: number;
    children?: Array<{ shortName: string; quantity: number; referenceUnitCostMyr?: number | null }>;
  };

  if (!body.shipmentId) return jsonError('缺少 shipmentId');
  if (!body.action) return jsonError('缺少 action');

  try {
    assertShipmentWritable(body.shipmentId);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message === COMPLETED_SHIPMENT_WRITE_ERROR) return jsonError(message, 409);
    return jsonError(message);
  }

  try {
    if (body.action === 'bundle') {
      if (!body.components?.length) return jsonError('缺少配套参数');
      const bundleId = createBundle({
        shortName: body.shortName,
        bundleQuantity: body.bundleQuantity,
        components: body.components,
        scope: 'shipment_scoped_transformation',
        shipmentId: body.shipmentId,
        selectedSourceProductId: body.selectedSourceProductId ?? null,
        requestId: body.requestId,
      });
      return jsonOk({ bundleId });
    }

    if (!body.parentProductId || !body.children?.length) return jsonError('缺少拆分参数');
    const childIds = splitProduct({
      parentProductId: body.parentProductId,
      children: body.children,
      scope: 'shipment_scoped_transformation',
      shipmentId: body.shipmentId,
    });
    return jsonOk({ childIds });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : String(err));
  }
}
