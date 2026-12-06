import { ensureAppReady } from '@/lib/startup';
import {
  cancelTransformation,
  TransformationCancellationConflict,
} from '@/lib/transformation-cancel';
import { jsonError, jsonOk } from '@/lib/api-utils';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  ensureAppReady();

  const body = (await request.json()) as {
    productId?: number;
    scope?: 'global_product_transformation' | 'shipment_scoped_transformation';
    shipmentId?: number;
    reason?: string;
  };

  if (!body.productId || !Number.isFinite(body.productId)) {
    return jsonError('缺少 productId');
  }

  try {
    const result = cancelTransformation({
      productId: body.productId,
      scope: body.scope,
      shipmentId: body.shipmentId,
      reason: body.reason,
    });
    return jsonOk(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof TransformationCancellationConflict) return jsonError(message, 409);
    return jsonError(message, 500);
  }
}
