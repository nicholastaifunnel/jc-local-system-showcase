import { ensureAppReady } from '@/lib/startup';
import { createBundle, type BundleComponentInput } from '@/lib/product-transformation';
import {
  COMPLETED_SHIPMENT_WRITE_ERROR,
  assertShipmentWritable,
} from '@/lib/shipment-workflow';
import { jsonError, jsonOk } from '@/lib/api-utils';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  ensureAppReady();
  const body = (await request.json()) as {
    shortName?: string;
    bundleQuantity?: number;
    components?: BundleComponentInput[];
    notes?: string;
    scope?: 'global_product_transformation' | 'shipment_scoped_transformation';
    shipmentId?: number;
    selectedSourceProductId?: number | null;
    requestId?: string;
  };

  if (!body.components?.length) {
    return jsonError('缺少配套参数');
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
    const bundleId = createBundle({
      shortName: body.shortName,
      bundleQuantity: body.bundleQuantity,
      components: body.components,
      notes: body.notes,
      scope: body.scope ?? 'global_product_transformation',
      shipmentId: body.shipmentId,
      selectedSourceProductId: body.selectedSourceProductId ?? null,
      requestId: body.requestId,
    });
    return jsonOk({ bundleId });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : String(err));
  }
}
