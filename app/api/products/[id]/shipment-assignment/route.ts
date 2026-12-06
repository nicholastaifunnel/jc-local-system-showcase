import { jsonOk } from '@/lib/api-utils';
import { ensureAppReady } from '@/lib/startup';
import {
  assertManualAssignmentId,
  assignProductToShipmentManually,
  listAssignableShipments,
  ManualShipmentAssignmentError,
  removeManualProductFromShipment,
} from '@/lib/manual-product-shipment-assignment';

export const runtime = 'nodejs';
type RouteContext = { params: Promise<{ id: string }> };

async function productIdFrom(context: RouteContext): Promise<number> {
  const raw = (await context.params).id;
  if (!/^[1-9]\d*$/.test(raw)) throw new ManualShipmentAssignmentError('INVALID_ID', '无效的商品 ID', 400);
  const id = Number(raw);
  assertManualAssignmentId(id);
  return id;
}

async function shipmentIdFrom(request: Request): Promise<number> {
  let body: unknown;
  try { body = await request.json(); } catch {
    throw new ManualShipmentAssignmentError('INVALID_BODY', '请求必须是有效的 JSON', 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.keys(body).length !== 1 || !('shipmentId' in body) || typeof body.shipmentId !== 'number') {
    throw new ManualShipmentAssignmentError('INVALID_BODY', '请只提供有效的海运批次 ID', 400);
  }
  assertManualAssignmentId(body.shipmentId);
  return body.shipmentId;
}

function failure(error: unknown): Response {
  if (error instanceof ManualShipmentAssignmentError) {
    return jsonOk({ success: false, status: error.code, error: error.message }, error.httpStatus);
  }
  return jsonOk({ success: false, status: 'INTERNAL_ERROR', error: '海运批次操作失败，请刷新后重试。' }, 500);
}

export async function GET(_request: Request, context: RouteContext) {
  try {
    const productId = await productIdFrom(context);
    ensureAppReady();
    return jsonOk(listAssignableShipments(productId));
  } catch (error) { return failure(error); }
}

async function mutate(request: Request, context: RouteContext, remove: boolean) {
  try {
    const productId = await productIdFrom(context);
    const shipmentId = await shipmentIdFrom(request);
    ensureAppReady();
    const result = remove
      ? removeManualProductFromShipment(productId, shipmentId)
      : assignProductToShipmentManually(productId, shipmentId);
    return jsonOk({ success: true, ...result });
  } catch (error) { return failure(error); }
}

export async function POST(request: Request, context: RouteContext) {
  return mutate(request, context, false);
}

export async function DELETE(request: Request, context: RouteContext) {
  return mutate(request, context, true);
}
