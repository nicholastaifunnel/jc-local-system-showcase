import { ensureAppReady } from '@/lib/startup';
import { getDb } from '@/lib/db';
import { jsonError, jsonOk, parseId } from '@/lib/api-utils';
import { assertSellingPricePayload } from '@/lib/selling-price';

export const runtime = 'nodejs';

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  ensureAppReady();
  const id = parseId((await context.params).id);
  if (!id) return jsonError('无效 ID', 400);

  const db = getDb();
  const existing = db
    .prepare(`SELECT id, selling_price_myr FROM products WHERE id = ?`)
    .get(id) as { id: number; selling_price_myr: number | null } | undefined;
  if (!existing) return jsonError('商品不存在', 404);

  const body = (await request.json()) as { sellingPriceMyr?: unknown };
  if (!('sellingPriceMyr' in body)) {
    return jsonError('缺少 sellingPriceMyr');
  }

  const parsed = assertSellingPricePayload(body.sellingPriceMyr);
  if (!parsed.ok) return jsonError(parsed.error);

  db.prepare(
    `UPDATE products
     SET selling_price_myr = ?, updated_at = datetime('now')
     WHERE id = ?`,
  ).run(parsed.value, id);

  if (parsed.value !== existing.selling_price_myr) {
    db.prepare(
      `INSERT INTO lightweight_audit_logs (action, entity_type, entity_id, detail_json)
       VALUES ('manual_selling_price_edit', 'product', ?, ?)`,
    ).run(
      id,
      JSON.stringify({
        source: 'manual_selling_price_edit',
        productId: id,
        oldSellingPriceMyr: existing.selling_price_myr,
        newSellingPriceMyr: parsed.value,
      }),
    );
  }

  const row = db
    .prepare(`SELECT id, selling_price_myr FROM products WHERE id = ?`)
    .get(id) as { id: number; selling_price_myr: number | null };

  return jsonOk({
    id: row.id,
    sellingPriceMyr: row.selling_price_myr,
  });
}
