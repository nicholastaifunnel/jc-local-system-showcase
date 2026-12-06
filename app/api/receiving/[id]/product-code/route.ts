import { ensureAppReady } from '@/lib/startup';
import { getDb } from '@/lib/db';
import { jsonError, jsonOk, parseId } from '@/lib/api-utils';
import { activeProductShapePredicate } from '@/lib/active-product-shape';

export const runtime = 'nodejs';

type RouteContext = { params: Promise<{ id: string }> };

/**
 * Updates only a completed receiving record's shipment-scoped product code.
 * This intentionally does not use the normal receiving PATCH route: that route
 * can update quantities, status, and costs and is correctly blocked once a
 * shipment is complete.
 */
export async function PATCH(request: Request, context: RouteContext) {
  ensureAppReady();

  const receivingId = parseId((await context.params).id);
  if (!receivingId) return jsonError('无效 ID', 400);

  const body = (await request.json().catch(() => null)) as {
    shipmentId?: number;
    productId?: number;
    newCode?: string;
    expectedCurrentCode?: string;
  } | null;

  if (!body || !Number.isInteger(body.shipmentId) || !Number.isInteger(body.productId)) {
    return jsonError('缺少商品编号修改所需资料', 400);
  }
  if (typeof body.newCode !== 'string' || typeof body.expectedCurrentCode !== 'string') {
    return jsonError('缺少商品编号资料', 400);
  }

  const newCode = body.newCode.trim();
  const expectedCurrentCode = body.expectedCurrentCode.trim();
  if (!newCode) return jsonError('已完成商品不能清空编号，请输入新的商品编号。', 400);

  const db = getDb();
  try {
    const result = db.transaction(() => {
      const shipment = db.prepare('SELECT id FROM shipments WHERE id = ?').get(body.shipmentId) as
        | { id: number }
        | undefined;
      if (!shipment) throw new Error('海运单不存在');

      const record = db
        .prepare(
          `SELECT rr.id, rr.shipment_id, rr.product_id, rr.product_code
           FROM receiving_records rr
           JOIN products p ON p.id = rr.product_id
           WHERE rr.id = ?
             AND rr.shipment_id = ?
             AND rr.product_id = ?
             AND rr.is_hidden = 0
             AND EXISTS (
               SELECT 1 FROM shipment_product_links spl
               WHERE spl.shipment_id = rr.shipment_id AND spl.product_id = rr.product_id
             )
             AND ${activeProductShapePredicate('p')}`,
        )
        .get(receivingId, body.shipmentId, body.productId) as
        | { id: number; shipment_id: number; product_id: number; product_code: string | null }
        | undefined;
      if (!record) throw new Error('点货记录不存在或商品已失效');

      const currentCode = record.product_code?.trim() ?? '';
      if (currentCode !== expectedCurrentCode) {
        const error = new Error('商品资料已被其他操作更新，请刷新后重试。');
        (error as Error & { status: number }).status = 409;
        throw error;
      }
      if (newCode === currentCode) {
        const error = new Error('商品编号没有变化');
        (error as Error & { status: number }).status = 400;
        throw error;
      }

      const duplicate = db
        .prepare(
          `SELECT 1 FROM receiving_records
           WHERE shipment_id = ? AND product_code = ? AND id != ?
           LIMIT 1`,
        )
        .get(body.shipmentId, newCode, receivingId);
      if (duplicate) {
        const error = new Error(`商品编号 ${newCode} 已被其他商品使用。`);
        (error as Error & { status: number }).status = 409;
        throw error;
      }

      // The partial unique index remains the final duplicate guard.  This WHERE
      // clause is also the optimistic lock, so a second editor cannot overwrite.
      const update = db
        .prepare(
          `UPDATE receiving_records
           SET product_code = ?, updated_at = datetime('now')
           WHERE id = ? AND shipment_id = ? AND product_id = ?
             AND (product_code = ? OR (product_code IS NULL AND ? = ''))`,
        )
        .run(newCode, receivingId, body.shipmentId, body.productId, currentCode, currentCode);
      if (update.changes !== 1) {
        const error = new Error('商品资料已被其他操作更新，请刷新后重试。');
        (error as Error & { status: number }).status = 409;
        throw error;
      }

      const hasExportHistory = !!db
        .prepare('SELECT 1 FROM export_runs WHERE shipment_id = ? LIMIT 1')
        .get(body.shipmentId);
      db.prepare(
        `INSERT INTO lightweight_audit_logs (action, entity_type, entity_id, detail_json)
         VALUES (?, 'receiving_record', ?, ?)`,
      ).run(
        'completed_receiving_code_edit',
        receivingId,
        JSON.stringify({
          shipmentId: body.shipmentId,
          receivingId,
          productId: body.productId,
          oldCode: currentCode,
          newCode,
          source: 'completed_receiving_code_edit',
        }),
      );

      const updated = db
        .prepare(
          `SELECT id, shipment_id, product_id, product_code, received_quantity, status,
                  confirmed_at, updated_at
           FROM receiving_records WHERE id = ?`,
        )
        .get(receivingId);
      return { record: updated, hasExportHistory };
    })();

    return jsonOk({
      ...result,
      message: result.hasExportHistory
        ? '商品编号已修改。之前生成的导出文件仍保留旧编号，请重新导出最新资料。'
        : '商品编号已修改',
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = (err as Error & { status?: number }).status;
    if (message.includes('UNIQUE constraint failed')) return jsonError(`商品编号 ${newCode} 已被其他商品使用。`, 409);
    return jsonError(message, status ?? 400);
  }
}
