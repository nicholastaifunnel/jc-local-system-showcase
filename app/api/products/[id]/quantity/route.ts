import { ensureAppReady } from '@/lib/startup';
import { applyQuantityUpdate, previewQuantityUpdate, type QuantityCostMode } from '@/lib/product-quantity';
import { jsonError, jsonOk, parseId } from '@/lib/api-utils';

export const runtime = 'nodejs';

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  ensureAppReady();
  const id = parseId((await context.params).id);
  if (!id) return jsonError('无效 ID', 400);

  const { searchParams } = new URL(request.url);
  const newQuantity = parseFloat(searchParams.get('newQuantity') ?? '');
  const costMode = (searchParams.get('costMode') ?? 'keep_unit_cost') as QuantityCostMode;
  if (!Number.isFinite(newQuantity)) return jsonError('无效数量');

  try {
    return jsonOk(previewQuantityUpdate(id, newQuantity, costMode));
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : String(err));
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  ensureAppReady();
  const id = parseId((await context.params).id);
  if (!id) return jsonError('无效 ID', 400);

  const body = (await request.json()) as { newQuantity?: number; costMode?: QuantityCostMode };
  if (typeof body.newQuantity !== 'number') return jsonError('缺少 newQuantity');
  const costMode = body.costMode ?? 'keep_unit_cost';

  try {
    const preview = applyQuantityUpdate({ productId: id, newQuantity: body.newQuantity, costMode });
    return jsonOk(preview);
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : String(err));
  }
}
