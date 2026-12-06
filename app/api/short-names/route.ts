import { ensureAppReady } from '@/lib/startup';
import { getDb } from '@/lib/db';
import { jsonOk } from '@/lib/api-utils';
import { getActiveBatch, listEligiblePendingProducts } from '@/lib/short-name-batch';

export const runtime = 'nodejs';

const SHORT_NAME_FAILURE_MESSAGES: Record<string, string> = {
  SHORT_NAME_EXPLICIT_FACT_REPLACED: '关键规格未通过检查',
  SHORT_NAME_MISSING_EXPLICIT_FACT: '关键规格未通过检查',
  SHORT_NAME_MODEL_CONTRADICTION: '关键规格未通过检查',
  SHORT_NAME_SALES_UNIT_REVIEW: '采购包装/销售数量无法安全确认',
  SHORT_NAME_OUTPUT_SALES_UNIT_VIOLATION: '采购包装/销售数量无法安全确认',
  SHORT_NAME_OUTPUT_ROLE_NOT_EVIDENCED: '候选加入了原始资料没有的角色',
  SHORT_NAME_INPUT_INCOMPLETE: '原始商品资料不完整',
  SHORT_NAME_FRAGMENT_USED: '原始商品资料不完整',
};

function friendlyShortNameFailure(errorCode: string | null | undefined): string | null {
  if (!errorCode) return null;
  return SHORT_NAME_FAILURE_MESSAGES[errorCode] ?? '短名生成未通过安全检查';
}

export async function GET() {
  ensureAppReady();
  const db = getDb();

  const eligibleIds = listEligiblePendingProducts(db).map((item) => item.id);
  const items = eligibleIds.length
    ? db.prepare(`
        SELECT p.id, p.original_name, p.original_color, p.original_spec,
          latest.batch_id AS latest_batch_id,
          latest.status AS latest_batch_status,
          latest.error_code AS latest_error_code,
          CASE WHEN latest.status = 'final_failed' THEN latest.error_code ELSE NULL END AS latest_final_error_code
        FROM products p
        LEFT JOIN (
          SELECT i.product_id, i.batch_id, i.status, i.error_code
          FROM short_name_batch_items i
          INNER JOIN (
            SELECT product_id, MAX(id) AS latest_id
            FROM short_name_batch_items
            GROUP BY product_id
          ) newest ON newest.latest_id = i.id
        ) latest ON latest.product_id = p.id
        WHERE p.id IN (${eligibleIds.map(() => '?').join(',')}) ORDER BY p.id
      `).all(...eligibleIds)
    : [];

  const visibleItems = (items as Array<Record<string, unknown>>).map((item) => ({
    ...item,
    short_name_error: item.latest_batch_status === 'final_failed'
      ? friendlyShortNameFailure(String(item.latest_error_code ?? ''))
      : null,
  }));

  return jsonOk({ items: visibleItems, count: visibleItems.length, activeBatch: getActiveBatch(db) });
}
