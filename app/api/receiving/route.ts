import { ensureAppReady } from '@/lib/startup';
import { getDb } from '@/lib/db';
import { getNextSuggestedCode } from '@/lib/product-code';
import { jsonError, jsonOk } from '@/lib/api-utils';
import { formatOrderNumberLabel, uniqueOrderNumbers } from '@/lib/order-display';
import { composeLiveDisplayName } from '@/lib/live-display-name';
import { activeProductShapePredicate } from '@/lib/active-product-shape';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  ensureAppReady();
  const { searchParams } = new URL(request.url);
  const shipmentId = parseInt(searchParams.get('shipmentId') ?? '', 10);

  if (!Number.isFinite(shipmentId) || shipmentId <= 0) {
    return jsonError('缺少 shipmentId');
  }

  const db = getDb();
  const shipment = db
    .prepare(
      `SELECT id, shipment_no, display_name, next_product_code, workflow_status, completed_at
       FROM shipments WHERE id = ?`,
    )
    .get(shipmentId) as
    | {
        id: number;
        shipment_no: string;
        display_name: string;
        next_product_code: string | null;
        workflow_status: string;
        completed_at: string | null;
      }
    | undefined;

  if (!shipment) return jsonError('海运单不存在', 404);

  const rows = db
    .prepare(
      `SELECT rr.id, rr.product_id, rr.default_quantity, rr.received_quantity,
              rr.product_code, rr.status, rr.reference_unit_cost_myr, rr.notes,
              p.short_name, p.live_name_suffix, p.original_name, p.original_color, p.original_spec,
              p.selling_price_myr,
              p.order_id, p.source_type, o.order_no_original,
              pi.id as image_id,
              spl.matched_identifier_id,
              COALESCE(spl.is_manually_hidden, 0) AS is_manually_hidden
       FROM receiving_records rr
       JOIN products p ON p.id = rr.product_id
       JOIN orders o ON o.id = p.order_id
       LEFT JOIN shipment_product_links spl
         ON spl.shipment_id = rr.shipment_id AND spl.product_id = rr.product_id
       LEFT JOIN product_images pi ON pi.product_id = p.id AND pi.active = 1 AND pi.status = 'active'
       WHERE rr.shipment_id = ?
         AND rr.is_hidden = 0
         AND COALESCE(spl.restock_status, 'none') = 'none'
         AND ${activeProductShapePredicate('p')}
       ORDER BY rr.id`,
    )
    .all(shipmentId) as Array<Record<string, unknown>>;

  const identifiersByOrder = new Map<
    number,
    Array<{ type: string; original_value: string; normalized_value: string }>
  >();
  const identifierById = new Map<number, { original_value: string; normalized_value: string }>();
  const sourceOrderNumbersByProduct = new Map<number, string[]>();
  const inheritedIdentifiersByProduct = new Map<
    number,
    Array<{ type: string; original_value: string; normalized_value: string }>
  >();

  const orderIds = [...new Set(rows.map((r) => r.order_id as number))];
  if (orderIds.length > 0) {
    const placeholders = orderIds.map(() => '?').join(',');
    const identifierRows = db
      .prepare(
        `SELECT order_id, id, type, original_value, normalized_value
         FROM order_identifiers
         WHERE order_id IN (${placeholders})
         ORDER BY order_id, type, id`,
      )
      .all(...orderIds) as Array<{
      order_id: number;
      id: number;
      type: string;
      original_value: string;
      normalized_value: string;
    }>;

    for (const row of identifierRows) {
      const list = identifiersByOrder.get(row.order_id) ?? [];
      list.push(row);
      identifiersByOrder.set(row.order_id, list);
      identifierById.set(row.id, {
        original_value: row.original_value,
        normalized_value: row.normalized_value,
      });
    }
  }

  const productIds = [...new Set(rows.map((r) => r.product_id as number))];
  if (productIds.length > 0) {
    const placeholders = productIds.map(() => '?').join(',');
    const sourceOrderRows = db
      .prepare(
        `SELECT pso.product_id, o.order_no_original
         FROM product_source_orders pso
         JOIN orders o ON o.id = pso.order_id
         WHERE pso.product_id IN (${placeholders})
         ORDER BY pso.product_id, pso.id`,
      )
      .all(...productIds) as Array<{ product_id: number; order_no_original: string }>;

    for (const row of sourceOrderRows) {
      const list = sourceOrderNumbersByProduct.get(row.product_id) ?? [];
      list.push(row.order_no_original);
      sourceOrderNumbersByProduct.set(row.product_id, list);
    }

    const inheritedIdentifierRows = db
      .prepare(
        `SELECT pii.product_id, oi.type, oi.original_value, oi.normalized_value
         FROM product_inherited_identifiers pii
         JOIN order_identifiers oi ON oi.id = pii.identifier_id
         WHERE pii.product_id IN (${placeholders})
         ORDER BY pii.product_id, oi.type, oi.id`,
      )
      .all(...productIds) as Array<{
      product_id: number;
      type: string;
      original_value: string;
      normalized_value: string;
    }>;

    for (const row of inheritedIdentifierRows) {
      const list = inheritedIdentifiersByProduct.get(row.product_id) ?? [];
      list.push(row);
      inheritedIdentifiersByProduct.set(row.product_id, list);
    }
  }

  const usedCodes = rows.map((r) => String(r.product_code ?? '')).filter(Boolean);
  const suggestedCode = getNextSuggestedCode(shipmentId, usedCodes, shipment.next_product_code);

  const items = rows.map((row) => {
    const orderId = row.order_id as number;
    const productId = row.product_id as number;
    const sourceType = String(row.source_type ?? '');
    const identifiers = identifiersByOrder.get(orderId) ?? [];
    const inheritedIdentifiers = inheritedIdentifiersByProduct.get(productId) ?? [];
    const allIdentifiers = [...identifiers, ...inheritedIdentifiers];
    const trackingValues = identifiers
      .concat(inheritedIdentifiers)
      .filter((i) => i.type === 'tracking_no' || i.type === 'logistics_order_no')
      .flatMap((i) => [i.original_value, i.normalized_value].filter(Boolean));
    const orderNumbers =
      sourceType === 'manual_receiving'
        ? []
        : uniqueOrderNumbers([
            row.order_no_original as string | null,
            ...(sourceOrderNumbersByProduct.get(productId) ?? []),
            ...allIdentifiers.filter((i) => i.type === 'order_no').map((i) => i.original_value),
          ]);

    const matchedId = row.matched_identifier_id as number | null;
    const matched = matchedId ? identifierById.get(matchedId) : undefined;
    const primaryTracking =
      matched?.original_value ??
      identifiers.find((i) => i.type === 'tracking_no')?.original_value ??
      identifiers.find((i) => i.type === 'logistics_order_no')?.original_value ??
      null;

    return {
      id: row.id,
      productId: row.product_id,
      defaultQuantity: row.default_quantity,
      receivedQuantity: row.received_quantity,
      productCode: row.product_code,
      status: row.status,
      isManuallyHidden: Number(row.is_manually_hidden) === 1,
      referenceUnitCostMyr: row.reference_unit_cost_myr,
      sellingPriceMyr: (row.selling_price_myr as number | null) ?? null,
      notes: row.notes,
      shortName: row.short_name,
      liveNameSuffix: row.live_name_suffix,
      displayLiveName: composeLiveDisplayName(
        (row.short_name as string) || (row.original_name as string),
        row.live_name_suffix,
      ),
      originalName: row.original_name,
      originalColor: row.original_color,
      originalSpec: row.original_spec,
      sourceType,
      orderNumbers,
      orderNumberLabel: formatOrderNumberLabel(orderNumbers),
      primaryTracking,
      trackingValues: [...new Set(trackingValues)],
      shipmentNo: shipment.shipment_no,
      shipmentDisplayName: shipment.display_name,
      hasImage: !!row.image_id,
      imageUrl: row.image_id ? `/api/product-images/${row.product_id}` : null,
    };
  });

  const draftCount = items.filter((i) => i.status === 'draft').length;
  const confirmedCount = items.filter((i) => i.status === 'confirmed').length;

  return jsonOk({
    shipment: {
      id: shipment.id,
      shipment_no: shipment.shipment_no,
      display_name: shipment.display_name,
      next_product_code: shipment.next_product_code,
      workflowStatus: shipment.workflow_status,
      completedAt: shipment.completed_at,
    },
    items,
    count: items.length,
    draftCount,
    confirmedCount,
    suggestedCode,
    workflowStatus: shipment.workflow_status,
    completedAt: shipment.completed_at,
    readOnly: shipment.workflow_status === 'completed',
  });
}
