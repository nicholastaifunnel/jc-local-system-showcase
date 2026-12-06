import { ensureAppReady } from '@/lib/startup';
import { getDb } from '@/lib/db';
import { jsonError, jsonOk, parseId } from '@/lib/api-utils';
import {
  composeLiveDisplayName,
  LiveNameSuffixValidationError,
  normalizeLiveNameSuffix,
} from '@/lib/live-display-name';

export const runtime = 'nodejs';

type RouteContext = { params: Promise<{ id: string }> };

function getProductInShipment(productId: number, shipmentId: number) {
  const db = getDb();
  const product = db
    .prepare(`SELECT id, short_name, original_name, live_name_suffix FROM products WHERE id = ?`)
    .get(productId) as { id: number; short_name: string; original_name: string; live_name_suffix: string } | undefined;
  if (!product) return { error: jsonError('商品不存在', 404) };
  const shipment = db
    .prepare(`SELECT id, workflow_status FROM shipments WHERE id = ?`)
    .get(shipmentId) as { id: number; workflow_status: string } | undefined;
  if (!shipment) return { error: jsonError('海运单不存在', 404) };
  const belongs = db.prepare(
    `SELECT 1 AS ok FROM shipment_product_links WHERE shipment_id = ? AND product_id = ? LIMIT 1`,
  ).get(shipmentId, productId) as { ok: number } | undefined;
  if (!belongs) return { error: jsonError('商品不属于当前海运批次', 404) };
  return { product, shipment };
}

export async function GET(request: Request, context: RouteContext) {
  ensureAppReady();
  const productId = parseId((await context.params).id);
  const shipmentId = Number(new URL(request.url).searchParams.get('shipmentId'));
  if (!productId || !Number.isInteger(shipmentId) || shipmentId <= 0) return jsonError('缺少有效 ID', 400);
  const result = getProductInShipment(productId, shipmentId);
  if ('error' in result) return result.error;
  const baseName = result.product.short_name.trim() || result.product.original_name;
  return jsonOk({
    productId,
    liveNameSuffix: result.product.live_name_suffix,
    displayLiveName: composeLiveDisplayName(baseName, result.product.live_name_suffix),
  });
}

export async function PATCH(request: Request, context: RouteContext) {
  ensureAppReady();
  const productId = parseId((await context.params).id);
  if (!productId) return jsonError('无效 ID', 400);

  const body = (await request.json().catch(() => null)) as
    | { shipmentId?: unknown; liveNameSuffix?: unknown }
    | null;
  const shipmentId = typeof body?.shipmentId === 'number' ? body.shipmentId : Number(body?.shipmentId);
  if (!Number.isInteger(shipmentId) || shipmentId <= 0) return jsonError('缺少 shipmentId', 400);
  if (!body || typeof body.liveNameSuffix !== 'string') return jsonError('缺少 liveNameSuffix', 400);

  let liveNameSuffix: string;
  try {
    liveNameSuffix = normalizeLiveNameSuffix(body.liveNameSuffix);
  } catch (err) {
    if (err instanceof LiveNameSuffixValidationError) return jsonError(err.message, 400);
    return jsonError('直播名称补充格式错误', 400);
  }

  const result = getProductInShipment(productId, shipmentId);
  if ('error' in result) return result.error;
  if (result.shipment.workflow_status === 'completed') {
    return jsonError('该海运批次已完成，不能修改直播名称。', 409);
  }
  const db = getDb();

  // Keep short_name and short_name_revision untouched so batch generation's optimistic lock is unaffected.
  db.prepare(`UPDATE products SET live_name_suffix = ?, updated_at = datetime('now') WHERE id = ?`).run(
    liveNameSuffix,
    productId,
  );

  const baseName = result.product.short_name.trim() || result.product.original_name;
  return jsonOk({
    productId,
    liveNameSuffix,
    displayLiveName: composeLiveDisplayName(baseName, liveNameSuffix),
  });
}
