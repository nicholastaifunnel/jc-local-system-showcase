import { ensureAppReady } from '@/lib/startup';
import { getDb } from '@/lib/db';
import { getTransformationMeta } from '@/lib/transformation-cancel';
import { getBundleImageCandidates, type BundleImageCandidate } from '@/lib/bundle-images';
import { jsonError, jsonOk, parseId } from '@/lib/api-utils';
import { uniqueOrderNumbers } from '@/lib/order-display';
import { composeLiveDisplayName } from '@/lib/live-display-name';
import { evaluateManualReceivingProductDeletion } from '@/lib/manual-receiving-deletion';
import { listManualAssignmentState } from '@/lib/manual-product-shipment-assignment';

export const runtime = 'nodejs';

type RouteContext = { params: Promise<{ id: string }> };

function getProduct(db: ReturnType<typeof getDb>, id: number, shipmentIdForDeletion?: number | null) {
  const row = db
    .prepare(
      `SELECT p.*, o.order_no_original,
              sd.original_filename, sd.source_subfolder,
              pi.id as image_id
       FROM products p
       JOIN orders o ON o.id = p.order_id
       JOIN source_documents sd ON sd.id = p.document_id
       LEFT JOIN product_images pi ON pi.product_id = p.id AND pi.active = 1 AND pi.status = 'active'
       WHERE p.id = ?`,
    )
    .get(id) as Record<string, unknown> | undefined;

  if (!row) return null;

  const identifiers = db
    .prepare(
      `SELECT type, original_value, normalized_value
       FROM order_identifiers WHERE order_id = ? ORDER BY type, id`,
    )
    .all(row.order_id) as Array<{ type: string; original_value: string; normalized_value: string }>;

  const assignment = listManualAssignmentState(id);

  const sourceLogistics = db.prepare(
    `SELECT carrier, waybill_raw, logistics_number_raw, logistics_section_index
     FROM product_source_logistics WHERE product_id = ? ORDER BY logistics_section_index`,
  ).all(id) as Array<{ carrier: string; waybill_raw: string; logistics_number_raw: string; logistics_section_index: number }>;

  const splitChildren = db
    .prepare(
      `SELECT p.id, p.short_name, p.current_quantity, ps.split_quantity
       FROM product_splits ps
       JOIN products p ON p.id = ps.child_product_id
       WHERE ps.parent_product_id = ?`,
    )
    .all(id) as Array<{ id: number; short_name: string; current_quantity: number; split_quantity: number }>;

  const splitParent = db
    .prepare(
      `SELECT p.id, p.short_name, p.original_name
       FROM product_splits ps
       JOIN products p ON p.id = ps.parent_product_id
       WHERE ps.child_product_id = ? LIMIT 1`,
    )
    .get(id) as { id: number; short_name: string; original_name: string } | undefined;

  const bundleComponents = db
    .prepare(
      `SELECT p.id, p.short_name, p.original_name, bc.quantity_per_bundle, bc.total_quantity_consumed,
              pi.id as image_id
       FROM bundle_components bc
       JOIN products p ON p.id = bc.component_product_id
       LEFT JOIN product_images pi ON pi.product_id = p.id AND pi.active = 1 AND pi.status = 'active'
       WHERE bc.bundle_product_id = ?`,
    )
    .all(id) as Array<{
    id: number;
    short_name: string;
    original_name: string;
    quantity_per_bundle: number;
    total_quantity_consumed: number;
    image_id: number | null;
  }>;

  const transformation = getTransformationMeta(id);

  const isManualReceiving = row.source_type === 'manual_receiving';
  const isBundle = row.source_type === 'bundle';
  const sourceOrderRows = db
    .prepare(
      `SELECT o.order_no_original
       FROM product_source_orders pso
       JOIN orders o ON o.id = pso.order_id
       WHERE pso.product_id = ?
       ORDER BY pso.id`,
    )
    .all(id) as Array<{ order_no_original: string }>;
  const sourceOrderNumbers = isManualReceiving
    ? []
    : uniqueOrderNumbers([
        row.order_no_original as string | null,
        ...sourceOrderRows.map((sourceOrder) => sourceOrder.order_no_original),
        ...identifiers.filter((identifier) => identifier.type === 'order_no').map((identifier) => identifier.original_value),
      ]);

  let bundleImageCandidates: {
    currentImage: { hasImage: boolean; imageUrl: string | null };
    candidates: BundleImageCandidate[];
  } | null = null;
  if (isBundle) {
    bundleImageCandidates = getBundleImageCandidates(id);
  }

  const unitCost = Number(row.reference_unit_cost_myr);
  const qty = Number(row.current_quantity);
  const referenceTotalMyr =
    Number.isFinite(unitCost) && Number.isFinite(qty)
      ? Math.round(unitCost * qty * 100) / 100
      : null;

  return {
    id: row.id,
    orderId: row.order_id,
    orderNo: isManualReceiving ? null : row.order_no_original,
    sourceOrderNumbers,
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
    shortNameError: row.short_name_error,
    currentQuantity: row.current_quantity,
    originalQuantity: row.original_quantity,
    originalUnitPriceRmb: row.original_unit_price_rmb,
    originalLineTotalRmb: row.original_line_total_rmb,
    referenceUnitCostMyr: row.reference_unit_cost_myr,
    sellingPriceMyr: row.selling_price_myr ?? null,
    sourceType: row.source_type,
    notes: row.notes,
    active: row.active,
    sourceFilename: isManualReceiving ? null : row.original_filename,
    sourceSubfolder: isManualReceiving ? null : row.source_subfolder,
    sourceLabel: isManualReceiving ? '点货手动添加' : null,
    referenceTotalMyr,
    identifiers: identifiers.map((i) => ({
      type: i.type,
      original: i.original_value,
      normalized: i.normalized_value,
    })),
    sourceLogistics: sourceLogistics.map((row) => ({
      carrier: row.carrier, waybill: row.waybill_raw, logisticsNumber: row.logistics_number_raw,
      sectionIndex: row.logistics_section_index,
    })),
    shipments: assignment.shipments,
    manualShipmentAssignment: {
      canAssign: assignment.canAssign,
      assignBlockReason: assignment.assignBlockReason,
    },
    splitChildren: splitChildren.map((c) => ({
      id: c.id,
      shortName: c.short_name,
      quantity: c.current_quantity,
      splitQuantity: c.split_quantity,
    })),
    splitParent: splitParent
      ? { id: splitParent.id, shortName: splitParent.short_name, originalName: splitParent.original_name }
      : null,
    bundleComponents: bundleComponents.map((c) => ({
      id: c.id,
      shortName: c.short_name || c.original_name,
      originalName: c.original_name,
      quantityPerBundle: c.quantity_per_bundle,
      totalConsumed: c.total_quantity_consumed,
      hasImage: !!c.image_id,
      imageUrl: c.image_id ? `/api/product-images/${c.id}` : null,
    })),
    hasImage: !!row.image_id,
    imageUrl: row.image_id ? `/api/product-images/${row.id}` : null,
    transformation,
    bundleImageCandidates,
    manualDeletionEligibility:
      shipmentIdForDeletion != null && Number.isFinite(shipmentIdForDeletion) && shipmentIdForDeletion > 0
        ? (() => {
            const eligibility = evaluateManualReceivingProductDeletion(id, shipmentIdForDeletion, db);
            return {
              eligible: eligibility.eligible,
              reasonCode: eligibility.reasonCode,
              reasonMessage: eligibility.reasonMessage,
            };
          })()
        : null,
  };
}

export async function GET(request: Request, context: RouteContext) {
  ensureAppReady();
  const id = parseId((await context.params).id);
  if (!id) return jsonError('无效 ID', 400);

  const shipmentRaw = new URL(request.url).searchParams.get('shipmentId');
  const shipmentIdForDeletion =
    shipmentRaw != null && shipmentRaw.trim() !== '' ? parseInt(shipmentRaw, 10) : null;

  const product = getProduct(getDb(), id, shipmentIdForDeletion);
  if (!product) return jsonError('商品不存在', 404);
  return jsonOk(product);
}

export async function PATCH(request: Request, context: RouteContext) {
  ensureAppReady();
  const id = parseId((await context.params).id);
  if (!id) return jsonError('无效 ID', 400);

  const db = getDb();
  const existing = db.prepare(`SELECT id, reference_unit_cost_myr, short_name, short_name_revision FROM products WHERE id = ?`).get(id) as
    | { id: number; reference_unit_cost_myr: number | null; short_name: string; short_name_revision: number }
    | undefined;
  if (!existing) return jsonError('商品不存在', 404);

  const body = (await request.json()) as Record<string, unknown>;
  const fields: string[] = [];
  const values: unknown[] = [];

  const requestedShortName = typeof body.shortName === 'string' ? body.shortName : null;
  const shortNameChanged = requestedShortName !== null && requestedShortName !== existing.short_name;
  if (shortNameChanged) {
    fields.push('short_name = ?');
    values.push(requestedShortName);
    fields.push(`short_name_status = ?`);
    values.push(requestedShortName.trim() ? 'completed' : 'pending');
    fields.push('short_name_revision = short_name_revision + 1');
    const row = db.prepare(`SELECT source_type FROM products WHERE id = ?`).get(id) as {
      source_type: string;
    };
    if (row.source_type === 'bundle' || row.source_type === 'manual_receiving') {
      fields.push('original_name = ?');
      values.push(requestedShortName);
    }
  }
  if (typeof body.notes === 'string') {
    fields.push('notes = ?');
    values.push(body.notes);
  }
  if (typeof body.currentQuantity === 'number') {
    fields.push('current_quantity = ?');
    values.push(body.currentQuantity);
  }
  if (body.referenceUnitCostMyr === null || typeof body.referenceUnitCostMyr === 'number') {
    fields.push('reference_unit_cost_myr = ?');
    values.push(body.referenceUnitCostMyr);
  }

  if (fields.length === 0) return jsonError('无更新字段');

  fields.push(`updated_at = datetime('now')`);
  values.push(id);
  const costChanged = (body.referenceUnitCostMyr === null || typeof body.referenceUnitCostMyr === 'number')
    && body.referenceUnitCostMyr !== existing.reference_unit_cost_myr;
  const updateAndAudit = db.transaction(() => {
    db.prepare(`UPDATE products SET ${fields.join(', ')} WHERE id = ?`).run(...values);
    if (shortNameChanged) {
      const after = db.prepare(`SELECT short_name, short_name_revision, updated_at FROM products WHERE id = ?`).get(id) as {
        short_name: string; short_name_revision: number; updated_at: string;
      };
      db.prepare(`INSERT INTO lightweight_audit_logs (action, entity_type, entity_id, detail_json)
        VALUES ('short_name_manual_edit', 'product', ?, ?)`).run(id, JSON.stringify({
        schemaVersion: 'short-name-manual-edit-v1', source: 'manual', productId: id,
        beforeShortName: existing.short_name, afterShortName: after.short_name,
        revisionBefore: existing.short_name_revision, revisionAfter: after.short_name_revision,
        updatedAtAfter: after.updated_at,
      }));
    }
    if (costChanged) {
      db.prepare(`INSERT INTO lightweight_audit_logs (action, entity_type, entity_id, detail_json)
        VALUES ('manual_cost_edit', 'product', ?, ?)`).run(id, JSON.stringify({
        source: 'manual_cost_edit', productId: id, oldCost: existing.reference_unit_cost_myr,
        newCost: body.referenceUnitCostMyr,
      }));
    }
  });
  updateAndAudit();

  const product = getProduct(db, id);
  return jsonOk(product);
}
