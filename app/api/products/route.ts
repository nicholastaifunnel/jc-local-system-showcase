import { ensureAppReady } from '@/lib/startup';
import { getDb } from '@/lib/db';
import { jsonOk } from '@/lib/api-utils';
import { composeLiveDisplayName } from '@/lib/live-display-name';
import { activeProductShapePredicate } from '@/lib/active-product-shape';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  ensureAppReady();
  const { searchParams } = new URL(request.url);
  const filter = searchParams.get('filter') ?? 'all';
  const search = (searchParams.get('search') ?? '').trim();
  const shipmentIdRaw = searchParams.get('shipmentId');
  const shipmentId =
    shipmentIdRaw && Number.isFinite(parseInt(shipmentIdRaw, 10)) && parseInt(shipmentIdRaw, 10) > 0
      ? parseInt(shipmentIdRaw, 10)
      : null;
  const db = getDb();

  const receivingSelect =
    shipmentId != null
      ? `,
           (SELECT rr.product_code
            FROM receiving_records rr
            WHERE rr.product_id = p.id
              AND rr.shipment_id = ?
              AND rr.is_hidden = 0
            ORDER BY rr.id DESC
            LIMIT 1) as receiving_product_code,
           (SELECT rr.status
            FROM receiving_records rr
            WHERE rr.product_id = p.id
              AND rr.shipment_id = ?
              AND rr.is_hidden = 0
            ORDER BY rr.id DESC
            LIMIT 1) as receiving_status`
      : `,
           NULL as receiving_product_code,
           NULL as receiving_status`;

  let sql = `
    SELECT p.id, p.original_name, p.original_color, p.original_spec,
           p.short_name, p.live_name_suffix, p.short_name_status, p.current_quantity,
           p.reference_unit_cost_myr, p.selling_price_myr, p.source_type, p.notes, p.active,
           o.order_no_original,
           pi.id as image_id
           ${receivingSelect}
    FROM products p
    LEFT JOIN orders o ON o.id = p.order_id
    LEFT JOIN product_images pi ON pi.product_id = p.id AND pi.active = 1 AND pi.status = 'active'
    WHERE ${activeProductShapePredicate('p')}
  `;
  const params: unknown[] = [];
  if (shipmentId != null) {
    params.push(shipmentId, shipmentId);
  }

  if (filter === 'pool') {
    sql += ` AND p.current_quantity > 0
      AND NOT EXISTS (SELECT 1 FROM shipment_product_links spl WHERE spl.product_id = p.id)`;
  } else if (filter === 'in_shipment' || filter === 'shipment') {
    sql += ``;
    if (shipmentId != null) {
      sql += ` AND EXISTS (SELECT 1 FROM shipment_product_links spl WHERE spl.product_id = p.id AND spl.shipment_id = ?)`;
      params.push(shipmentId);
    } else {
      sql += ` AND EXISTS (SELECT 1 FROM shipment_product_links spl WHERE spl.product_id = p.id)`;
    }
  }

  if (search) {
    sql += ` AND (
      LOWER(p.original_name) LIKE LOWER(?)
      OR LOWER(p.short_name) LIKE LOWER(?)
      OR LOWER(p.original_spec) LIKE LOWER(?)
      OR LOWER(p.original_color) LIKE LOWER(?)
    )`;
    const pattern = `%${search}%`;
    params.push(pattern, pattern, pattern, pattern);
  }

  sql += ` ORDER BY p.id DESC`;

  const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;

  const items = rows.map((row) => ({
    id: row.id,
    originalName: row.original_name,
    originalColor: row.original_color,
    originalSpec: row.original_spec,
    shortName: row.short_name,
    liveNameSuffix: row.live_name_suffix,
    displayLiveName: composeLiveDisplayName(
      (row.short_name as string) || (row.original_name as string),
      row.live_name_suffix,
    ),
    shortNameStatus: row.short_name_status,
    currentQuantity: row.current_quantity,
    referenceUnitCostMyr: row.reference_unit_cost_myr,
    sellingPriceMyr: row.selling_price_myr ?? null,
    sourceType: row.source_type,
    notes: row.notes,
    orderNo: row.order_no_original,
    hasImage: !!row.image_id,
    imageUrl: row.image_id ? `/api/product-images/${row.id}` : null,
    receivingProductCode: (row.receiving_product_code as string | null) ?? null,
    receivingStatus: (row.receiving_status as string | null) ?? null,
  }));

  return jsonOk({ items, count: items.length });
}
