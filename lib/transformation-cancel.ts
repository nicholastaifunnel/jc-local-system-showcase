import { getDb } from './db';
import type { TransformationAfterSnapshot, TransformationBeforeSnapshot } from './transformation-snapshot';
import {
  assertProductCodeNoConflict,
  restoreProductSnapshot,
  restoreReceivingSnapshot,
} from './transformation-snapshot';
import { hideReceivingRecord } from './shipment-auto-link';
import { COMPLETED_SHIPMENT_WRITE_ERROR } from './shipment-workflow';

export interface ActiveTransformation {
  id: number;
  transformationType: 'bundle' | 'split';
  scope: string;
  shipmentId: number | null;
  sourceProductId: number | null;
  resultProductId: number | null;
  transformationGroupId: string;
  beforeSnapshot: TransformationBeforeSnapshot;
  afterSnapshot: TransformationAfterSnapshot;
}

export class TransformationCancellationConflict extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TransformationCancellationConflict';
  }
}

function conflict(message: string): never {
  throw new TransformationCancellationConflict(message);
}

function parseTransformation(row: Record<string, unknown>): ActiveTransformation {
  return {
    id: row.id as number,
    transformationType: row.transformation_type as 'bundle' | 'split',
    scope: row.scope as string,
    shipmentId: row.shipment_id as number | null,
    sourceProductId: row.source_product_id as number | null,
    resultProductId: row.result_product_id as number | null,
    transformationGroupId: row.transformation_group_id as string,
    beforeSnapshot: JSON.parse(row.before_snapshot_json as string) as TransformationBeforeSnapshot,
    afterSnapshot: JSON.parse(row.after_snapshot_json as string) as TransformationAfterSnapshot,
  };
}

function findActiveTransformationByProductInDb(
  db: ReturnType<typeof getDb>,
  productId: number,
): ActiveTransformation | null {
  const direct = db
    .prepare(
      `SELECT * FROM product_transformations
       WHERE status = 'active'
         AND (result_product_id = ? OR source_product_id = ?)
       ORDER BY id DESC LIMIT 1`,
    )
    .get(productId, productId) as Record<string, unknown> | undefined;
  if (direct) return parseTransformation(direct);

  const rows = db
    .prepare(`SELECT * FROM product_transformations WHERE status = 'active' AND transformation_type = 'split'`)
    .all() as Array<Record<string, unknown>>;

  for (const row of rows) {
    const after = JSON.parse(row.after_snapshot_json as string) as TransformationAfterSnapshot;
    if (after.childProductIds?.includes(productId)) return parseTransformation(row);
  }

  return null;
}

export function findActiveTransformationByProduct(productId: number): ActiveTransformation | null {
  return findActiveTransformationByProductInDb(getDb(), productId);
}

export function assertNoDownstreamDependencies(db: ReturnType<typeof getDb>, productIds: number[], kind: 'bundle' | 'split') {
  for (const pid of productIds) {
    if (!pid) continue;
    const splitAgain = db
      .prepare(`SELECT COUNT(*) as c FROM product_splits WHERE parent_product_id = ?`)
      .get(pid) as { c: number };
    if (splitAgain.c > 0) {
      const msg =
        kind === 'bundle'
          ? '该配套已被后续商品转换使用，请先取消后续转换。'
          : '拆分子商品已被后续转换使用，请先取消后续转换。';
      throw new Error(msg);
    }

    const usedInBundle = db
      .prepare(
        `SELECT COUNT(*) as c FROM bundle_components bc
         JOIN products bp ON bp.id = bc.bundle_product_id AND bp.active = 1
         WHERE bc.component_product_id = ?`,
      )
      .get(pid) as { c: number };
    if (usedInBundle.c > 0) {
      throw new Error('拆分子商品已被后续转换使用，请先取消后续转换。');
    }
  }
}

function assertSplitSuffixSafeToRestore(
  db: ReturnType<typeof getDb>,
  transformation: ActiveTransformation,
) {
  if (transformation.transformationType !== 'split') return;
  const parentSuffix = transformation.beforeSnapshot.products[0]?.liveNameSuffix ?? '';
  const childIds = transformation.afterSnapshot.childProductIds ?? [];
  if (childIds.length === 0) return;
  const placeholders = childIds.map(() => '?').join(',');
  const changed = db
    .prepare(`SELECT id FROM products WHERE id IN (${placeholders}) AND live_name_suffix != ? LIMIT 1`)
    .get(...childIds, parentSuffix) as { id: number } | undefined;
  if (changed) {
    throw new Error('拆分子商品的直播名称补充已被修改，请先处理后缀冲突后再取消拆分。');
  }
}

interface CancellationImpact {
  affectedProductIds: number[];
  resultProductIds: number[];
  affectedShipmentIds: number[];
}

interface CurrentReceivingRow {
  id: number;
  shipment_id: number;
  product_id: number;
  default_quantity: number;
  received_quantity: number;
  quantity_mode: string | null;
  reference_unit_cost_myr: number | null;
  product_code: string | null;
  status: string;
  notes: string | null;
  confirmed_at: string | null;
  is_hidden: number;
  hidden_reason: string | null;
  candidate_source: string | null;
  product_quantity: number;
  product_unit_cost: number | null;
  selling_price_myr: number | null;
}

function uniquePositiveIds(values: Array<number | null | undefined>): number[] {
  const ids = values.filter(
    (value): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0,
  );
  if (ids.length !== values.filter((value) => value != null).length) {
    conflict('转换记录的关键关联不完整，无法安全取消。');
  }
  return [...new Set(ids)];
}

function placeholders(ids: number[]): string {
  return ids.map(() => '?').join(',');
}

function nullableEqual(left: unknown, right: unknown): boolean {
  return left === right || (left == null && right == null);
}

function assertUniqueSnapshotIds(ids: number[]) {
  if (new Set(ids).size !== ids.length) conflict('转换记录的关键关联不完整，无法安全取消。');
}

function deriveAndValidateCancellationImpact(
  db: ReturnType<typeof getDb>,
  transformation: ActiveTransformation,
): CancellationImpact {
  const beforeProductIds = transformation.beforeSnapshot.products.map((row) => row.productId);
  const resultProductIds = uniquePositiveIds([
    ...transformation.afterSnapshot.createdProductIds,
    ...(transformation.afterSnapshot.childProductIds ?? []),
    transformation.afterSnapshot.bundleProductId,
    transformation.resultProductId,
  ]);
  const affectedProductIds = uniquePositiveIds([
    ...beforeProductIds,
    ...resultProductIds,
    transformation.sourceProductId,
    transformation.afterSnapshot.parentProductId,
  ]);

  if (beforeProductIds.length === 0 || resultProductIds.length === 0) {
    conflict('转换记录的商品快照不完整，无法安全取消。');
  }
  assertUniqueSnapshotIds(beforeProductIds);
  assertUniqueSnapshotIds(transformation.afterSnapshot.createdProductIds);
  assertUniqueSnapshotIds(transformation.afterSnapshot.createdReceivingRecordIds);
  assertUniqueSnapshotIds(transformation.afterSnapshot.createdShipmentLinkIds);
  assertUniqueSnapshotIds(transformation.afterSnapshot.createdImageIds);
  if (transformation.transformationType === 'split') {
    if (!transformation.sourceProductId || transformation.sourceProductId !== transformation.afterSnapshot.parentProductId) {
      conflict('拆分转换的来源商品关联不完整，无法安全取消。');
    }
    const childIds = transformation.afterSnapshot.childProductIds ?? [];
    if (childIds.length < 2 || childIds.some((id) => !transformation.afterSnapshot.createdProductIds.includes(id))) {
      conflict('拆分转换的子商品关联不完整，无法安全取消。');
    }
  } else {
    const bundleId = transformation.afterSnapshot.bundleProductId;
    if (!bundleId || bundleId !== transformation.resultProductId || !transformation.afterSnapshot.createdProductIds.includes(bundleId)) {
      conflict('配套转换的结果商品关联不完整，无法安全取消。');
    }
  }

  const productRows = db
    .prepare(`SELECT id FROM products WHERE id IN (${placeholders(affectedProductIds)})`)
    .all(...affectedProductIds) as Array<{ id: number }>;
  if (productRows.length !== affectedProductIds.length) {
    conflict('转换关联的商品已缺失，无法安全取消。');
  }

  const createdReceiving = transformation.afterSnapshot.createdReceivingRecordIds.length
    ? (db
        .prepare(
          `SELECT id, shipment_id, product_id FROM receiving_records
           WHERE id IN (${placeholders(transformation.afterSnapshot.createdReceivingRecordIds)})`,
        )
        .all(...transformation.afterSnapshot.createdReceivingRecordIds) as Array<{
        id: number;
        shipment_id: number;
        product_id: number;
      }> )
    : [];
  if (
    createdReceiving.length !== transformation.afterSnapshot.createdReceivingRecordIds.length ||
    createdReceiving.some((row) => !resultProductIds.includes(row.product_id))
  ) {
    conflict('转换建立的点货关联已缺失或改变，无法安全取消。');
  }

  const createdLinks = transformation.afterSnapshot.createdShipmentLinkIds.length
    ? (db
        .prepare(
          `SELECT id, shipment_id, product_id FROM shipment_product_links
           WHERE id IN (${placeholders(transformation.afterSnapshot.createdShipmentLinkIds)})`,
        )
        .all(...transformation.afterSnapshot.createdShipmentLinkIds) as Array<{
        id: number;
        shipment_id: number;
        product_id: number;
      }> )
    : [];
  if (
    createdLinks.length !== transformation.afterSnapshot.createdShipmentLinkIds.length ||
    createdLinks.some((row) => !resultProductIds.includes(row.product_id))
  ) {
    conflict('转换建立的海运关联已缺失或改变，无法安全取消。');
  }

  const createdImages = transformation.afterSnapshot.createdImageIds.length
    ? (db
        .prepare(
          `SELECT id, product_id FROM product_images
           WHERE id IN (${placeholders(transformation.afterSnapshot.createdImageIds)})`,
        )
        .all(...transformation.afterSnapshot.createdImageIds) as Array<{ id: number; product_id: number }> )
    : [];
  if (
    createdImages.length !== transformation.afterSnapshot.createdImageIds.length ||
    createdImages.some((row) => !resultProductIds.includes(row.product_id))
  ) {
    conflict('转换建立的图片关联已缺失或改变，无法安全取消。');
  }

  const currentReceiving = db
    .prepare(
      `SELECT id, shipment_id, product_id FROM receiving_records
       WHERE product_id IN (${placeholders(affectedProductIds)})`,
    )
    .all(...affectedProductIds) as Array<{ id: number; shipment_id: number; product_id: number }>;
  const currentLinks = db
    .prepare(
      `SELECT id, shipment_id, product_id FROM shipment_product_links
       WHERE product_id IN (${placeholders(affectedProductIds)})`,
    )
    .all(...affectedProductIds) as Array<{ id: number; shipment_id: number; product_id: number }>;
  const affectedShipmentIds = uniquePositiveIds([
    transformation.shipmentId,
    ...transformation.beforeSnapshot.receivingRecords.map((row) => row.shipmentId),
    ...transformation.beforeSnapshot.shipmentLinks.map((row) => row.shipmentId),
    ...createdReceiving.map((row) => row.shipment_id),
    ...createdLinks.map((row) => row.shipment_id),
    ...currentReceiving.map((row) => row.shipment_id),
    ...currentLinks.map((row) => row.shipment_id),
  ]);

  for (const shipmentId of affectedShipmentIds) {
    const shipment = db
      .prepare(`SELECT workflow_status FROM shipments WHERE id = ?`)
      .get(shipmentId) as { workflow_status: string } | undefined;
    if (!shipment) conflict('转换关联的海运单已缺失，无法安全取消。');
    if (shipment.workflow_status === 'completed') conflict(COMPLETED_SHIPMENT_WRITE_ERROR);
  }

  // A later relationship is a new business dependency even for an untouched
  // draft. Keep completed-shipment validation above as the first protection.
  if (currentReceiving.some((row) => resultProductIds.includes(row.product_id) &&
        !transformation.afterSnapshot.createdReceivingRecordIds.includes(row.id)) ||
      currentLinks.some((row) => resultProductIds.includes(row.product_id) &&
        !transformation.afterSnapshot.createdShipmentLinkIds.includes(row.id))) {
    conflict('转换结果已新增海运关联或点货记录，请先安全移出相关批次后再取消转换。');
  }
  // Downstream state may be added to the original pair without changing its ID.
  const resultPlaceholders = placeholders(resultProductIds);
  const processedLink = db.prepare(`SELECT 1 FROM shipment_product_links spl WHERE
    (spl.product_id IN (${resultPlaceholders}) AND (spl.restock_status != 'none' OR spl.is_manually_hidden != 0
      OR spl.restock_target_shipment_id IS NOT NULL OR spl.restock_target_receiving_id IS NOT NULL))
    OR spl.restock_target_receiving_id IN (SELECT id FROM receiving_records WHERE product_id IN (${resultPlaceholders})) LIMIT 1`)
    .get(...resultProductIds, ...resultProductIds);
  const laterProvenance = db.prepare(`SELECT 1 FROM receiving_records
    WHERE product_id IN (${resultPlaceholders}) AND candidate_source IS NOT NULL LIMIT 1`).get(...resultProductIds);
  const documentDependency = db.prepare(`SELECT 1 FROM source_document_shipment_match_products mp
    JOIN source_document_shipment_matches m ON m.id = mp.match_id AND m.status = 'active'
    WHERE mp.product_id IN (${resultPlaceholders}) LIMIT 1`).get(...resultProductIds);
  const legacyDependency = db.prepare(`SELECT 1 FROM shipment_manual_order_pull_products mp
    JOIN shipment_manual_order_pulls p ON p.id = mp.pull_id AND p.status = 'active'
    WHERE mp.product_id IN (${resultPlaceholders}) LIMIT 1`).get(...resultProductIds);
  if (processedLink || laterProvenance || documentDependency || legacyDependency) {
    conflict('转换结果已有补货、隐藏或后续海运匹配来源，无法安全取消转换。');
  }
  return { affectedProductIds, resultProductIds, affectedShipmentIds };
}

function assertOriginalSnapshotsStillRestorable(
  db: ReturnType<typeof getDb>,
  transformation: ActiveTransformation,
) {
  for (const snap of transformation.beforeSnapshot.products) {
    const row = db
      .prepare(
        `SELECT active, current_quantity, reference_unit_cost_myr, source_type,
                short_name, live_name_suffix, original_name, parent_product_id
         FROM products WHERE id = ?`,
      )
      .get(snap.productId) as Record<string, unknown> | undefined;
    if (!row) conflict('转换前商品已缺失，无法安全恢复。');
    const expectedActive = 0;
    const expectedQuantity = transformation.transformationType === 'bundle' ? 0 : snap.currentQuantity;
    const expectedSourceType = transformation.transformationType === 'split' ? 'split_parent' : snap.sourceType;
    if (
      row.active !== expectedActive ||
      row.current_quantity !== expectedQuantity ||
      !nullableEqual(row.reference_unit_cost_myr, snap.referenceUnitCostMyr) ||
      row.source_type !== expectedSourceType ||
      !nullableEqual(row.short_name, snap.shortName) ||
      row.live_name_suffix !== snap.liveNameSuffix ||
      row.original_name !== snap.originalName ||
      !nullableEqual(row.parent_product_id, snap.parentProductId)
    ) {
      conflict('转换前商品已有后续修改，无法直接取消；请先处理当前商品资料。');
    }
  }

  for (const snap of transformation.beforeSnapshot.receivingRecords) {
    const row = db
      .prepare(
        `SELECT id, shipment_id, product_id, default_quantity, received_quantity,
                product_code, status, is_hidden, hidden_reason, reference_unit_cost_myr, confirmed_at
         FROM receiving_records WHERE id = ?`,
      )
      .get(snap.id) as Record<string, unknown> | undefined;
    if (!row || row.shipment_id !== snap.shipmentId || row.product_id !== snap.productId) {
      conflict('转换前点货记录已缺失或关联改变，无法安全恢复。');
    }
    const expectedHidden = snap.isHidden === 0 ? 1 : snap.isHidden;
    const expectedReason = snap.isHidden === 0
      ? transformation.transformationType === 'split' ? 'replaced_by_split' : 'consumed_by_bundle'
      : snap.hiddenReason;
    if (
      row.default_quantity !== snap.defaultQuantity ||
      row.received_quantity !== snap.receivedQuantity ||
      !nullableEqual(row.product_code, snap.productCode) ||
      row.status !== snap.status ||
      row.is_hidden !== expectedHidden ||
      !nullableEqual(row.hidden_reason, expectedReason) ||
      !nullableEqual(row.reference_unit_cost_myr, snap.referenceUnitCostMyr) ||
      !nullableEqual(row.confirmed_at, snap.confirmedAt)
    ) {
      conflict('转换前点货记录已有后续修改，无法直接取消；请先处理当前点货资料。');
    }
  }

  for (const snap of transformation.beforeSnapshot.shipmentLinks) {
    const row = db
      .prepare(
        `SELECT shipment_id, product_id, matched_order_id, matched_identifier_id
         FROM shipment_product_links WHERE id = ?`,
      )
      .get(snap.id) as Record<string, unknown> | undefined;
    if (
      !row || row.shipment_id !== snap.shipmentId || row.product_id !== snap.productId ||
      !nullableEqual(row.matched_order_id, snap.matchedOrderId) ||
      !nullableEqual(row.matched_identifier_id, snap.matchedIdentifierId)
    ) {
      conflict('转换前海运关联已缺失或改变，无法安全恢复。');
    }
  }

  for (const snap of transformation.beforeSnapshot.images) {
    const row = db
      .prepare(`SELECT product_id, active, status FROM product_images WHERE id = ?`)
      .get(snap.id) as { product_id: number; active: number; status: string } | undefined;
    if (!row || row.product_id !== snap.productId || row.active !== snap.active || row.status !== snap.status) {
      conflict('转换前商品图片已有后续修改，无法直接取消；请先处理当前图片。');
    }
  }
}

function assertResultFactsCanBeRemoved(
  db: ReturnType<typeof getDb>,
  transformation: ActiveTransformation,
  resultProductIds: number[],
) {
  const products = db
    .prepare(
      `SELECT id, active, current_quantity, quantity_cost_mode, short_name_revision,
              selling_price_myr
       FROM products WHERE id IN (${placeholders(resultProductIds)})`,
    )
    .all(...resultProductIds) as Array<{
    id: number;
    active: number;
    current_quantity: number;
    quantity_cost_mode: string | null;
    short_name_revision: number;
    selling_price_myr: number | null;
  }>;
  if (
    products.length !== resultProductIds.length ||
    products.some(
      (row) =>
        row.active !== 1 ||
        row.quantity_cost_mode != null ||
        row.short_name_revision !== 0 ||
        row.selling_price_myr != null,
    )
  ) {
    conflict('转换结果商品已有后续状态、数量、名称或售价修改，无法直接取消；请先处理当前商品资料。');
  }

  const expectedQuantities = new Map<number, number>();
  if (transformation.transformationType === 'split') {
    const rows = db
      .prepare(
        `SELECT parent_product_id, child_product_id, split_quantity
         FROM product_splits WHERE child_product_id IN (${placeholders(resultProductIds)})`,
      )
      .all(...resultProductIds) as Array<{
      parent_product_id: number;
      child_product_id: number;
      split_quantity: number;
    }>;
    if (
      rows.length !== resultProductIds.length ||
      rows.some((row) => row.parent_product_id !== transformation.sourceProductId)
    ) {
      conflict('拆分数量基线无法验证，无法安全取消。');
    }
    for (const row of rows) expectedQuantities.set(row.child_product_id, row.split_quantity);
  } else {
    const rows = db
      .prepare(
        `SELECT bundle_product_id, bundle_quantity
         FROM bundle_components WHERE bundle_product_id IN (${placeholders(resultProductIds)})`,
      )
      .all(...resultProductIds) as Array<{ bundle_product_id: number; bundle_quantity: number | null }>;
    if (rows.length < 2 || rows.some((row) => row.bundle_quantity == null || row.bundle_quantity <= 0)) {
      conflict('配套数量基线无法验证，无法安全取消。');
    }
    for (const productId of resultProductIds) {
      const quantities = new Set(
        rows.filter((row) => row.bundle_product_id === productId).map((row) => row.bundle_quantity),
      );
      if (quantities.size !== 1) conflict('配套数量基线无法验证，无法安全取消。');
      expectedQuantities.set(productId, [...quantities][0]!);
    }
  }
  if (products.some((row) => row.current_quantity !== expectedQuantities.get(row.id))) {
    conflict('转换结果商品数量已被修改，无法直接取消；请先处理当前数量资料。');
  }

  const auditedProductChange = db
    .prepare(
      `SELECT 1 FROM lightweight_audit_logs
       WHERE entity_type = 'product'
         AND entity_id IN (${placeholders(resultProductIds)})
         AND action IN ('manual_cost_edit', 'short_name_manual_edit')
       LIMIT 1`,
    )
    .get(...resultProductIds);
  if (auditedProductChange) {
    conflict('转换结果商品已有后续名称或成本修改，无法直接取消；请先处理当前商品资料。');
  }
  const rows = db
    .prepare(
      `SELECT rr.id, rr.shipment_id, rr.product_id, rr.default_quantity, rr.received_quantity,
              rr.quantity_mode, rr.reference_unit_cost_myr, rr.product_code, rr.status, rr.notes,
              rr.confirmed_at, rr.is_hidden, rr.hidden_reason, rr.candidate_source,
              p.current_quantity AS product_quantity,
              p.reference_unit_cost_myr AS product_unit_cost,
              p.selling_price_myr
       FROM receiving_records rr
       JOIN products p ON p.id = rr.product_id
       WHERE rr.product_id IN (${placeholders(resultProductIds)})`,
    )
    .all(...resultProductIds) as CurrentReceivingRow[];
  const processed = rows.find(
    (row) =>
      row.status === 'confirmed' ||
      row.confirmed_at != null ||
      !!row.product_code?.trim() ||
      row.quantity_mode != null ||
      !!row.notes?.trim() ||
      row.received_quantity !== row.default_quantity ||
      row.default_quantity !== row.product_quantity ||
      !nullableEqual(row.reference_unit_cost_myr, row.product_unit_cost) ||
      row.selling_price_myr != null,
  );
  if (processed) {
    conflict('转换结果已有点货确认、编号或数量资料，请先使用现有取消确认/处理流程后再取消转换。');
  }
  const exported = db
    .prepare(`SELECT 1 FROM export_items WHERE product_id IN (${placeholders(resultProductIds)}) LIMIT 1`)
    .get(...resultProductIds);
  if (exported) conflict('转换结果已有历史 Export，无法直接取消。');
}

function assertCancellationEligible(
  db: ReturnType<typeof getDb>,
  transformation: ActiveTransformation,
): CancellationImpact {
  const impact = deriveAndValidateCancellationImpact(db, transformation);
  assertOriginalSnapshotsStillRestorable(db, transformation);
  assertResultFactsCanBeRemoved(db, transformation, impact.resultProductIds);
  try {
    if (transformation.transformationType === 'bundle') {
      assertNoDownstreamDependencies(db, impact.resultProductIds, 'bundle');
    } else {
      assertNoDownstreamDependencies(db, impact.resultProductIds, 'split');
      assertSplitSuffixSafeToRestore(db, transformation);
    }
  } catch (error) {
    conflict(error instanceof Error ? error.message : String(error));
  }
  return impact;
}

function restoreOriginalImages(db: ReturnType<typeof getDb>, transformation: ActiveTransformation) {
  for (const snap of transformation.beforeSnapshot.images) {
    db.prepare(`UPDATE product_images SET active = ?, status = ? WHERE id = ?`).run(
      snap.active,
      snap.status,
      snap.id,
    );
  }
}

function deactivateResultProducts(db: ReturnType<typeof getDb>, productIds: number[]) {
  for (const pid of productIds) {
    if (!pid) continue;
    db.prepare(`UPDATE products SET active = 0, updated_at = datetime('now') WHERE id = ?`).run(pid);
    db.prepare(
      `UPDATE product_images SET active = 0, status = 'inactive'
       WHERE product_id = ? AND active = 1`,
    ).run(pid);
  }
}

function hideResultReceiving(
  db: ReturnType<typeof getDb>,
  productIds: number[],
  shipmentId?: number,
  reason = 'transformation_cancelled',
) {
  for (const pid of productIds) {
    if (!pid) continue;
    const sql =
      shipmentId != null
        ? `SELECT shipment_id FROM receiving_records WHERE product_id = ? AND shipment_id = ? AND is_hidden = 0`
        : `SELECT shipment_id FROM receiving_records WHERE product_id = ? AND is_hidden = 0`;
    const params = shipmentId != null ? [pid, shipmentId] : [pid];
    const rows = db.prepare(sql).all(...params) as Array<{ shipment_id: number }>;
    for (const row of rows) {
      hideReceivingRecord(db, row.shipment_id, pid, reason);
    }
  }
}

function removeCreatedArtifacts(
  db: ReturnType<typeof getDb>,
  after: TransformationAfterSnapshot,
  shipmentId?: number,
) {
  if (after.createdShipmentLinkIds.length > 0) {
    const placeholders = after.createdShipmentLinkIds.map(() => '?').join(',');
    const linkSql =
      shipmentId != null
        ? `DELETE FROM shipment_product_links WHERE id IN (${placeholders}) AND shipment_id = ?`
        : `DELETE FROM shipment_product_links WHERE id IN (${placeholders})`;
    const linkParams =
      shipmentId != null ? [...after.createdShipmentLinkIds, shipmentId] : after.createdShipmentLinkIds;
    db.prepare(linkSql).run(...linkParams);
  }

  if (after.createdReceivingRecordIds.length > 0) {
    const placeholders = after.createdReceivingRecordIds.map(() => '?').join(',');
    const recvSql =
      shipmentId != null
        ? `DELETE FROM receiving_records WHERE id IN (${placeholders}) AND shipment_id = ?`
        : `DELETE FROM receiving_records WHERE id IN (${placeholders})`;
    const recvParams =
      shipmentId != null ? [...after.createdReceivingRecordIds, shipmentId] : after.createdReceivingRecordIds;
    db.prepare(recvSql).run(...recvParams);
  }
}

export function cancelTransformation(input: {
  productId: number;
  scope?: 'global_product_transformation' | 'shipment_scoped_transformation';
  shipmentId?: number;
  reason?: string;
}): { transformationType: string; restoredProductIds: number[] } {
  const db = getDb();
  const restoredIds: number[] = [];
  let resultType: string | null = null;

  const txn = db.transaction(() => {
    // An IMMEDIATE transaction takes the write reservation before any eligibility
    // read. Every impact and conflict check below therefore describes the same
    // database state that is subsequently changed.
    let transformation: ActiveTransformation | null;
    try {
      transformation = findActiveTransformationByProductInDb(db, input.productId);
    } catch {
      conflict('转换记录快照无法验证，无法安全取消。');
    }
    if (!transformation) conflict('未找到可取消的转换记录，可能已被取消。');
    const impact = assertCancellationEligible(db, transformation);
    resultType = transformation.transformationType;

    for (const snap of transformation.beforeSnapshot.products) {
      restoreProductSnapshot(db, snap);
      restoredIds.push(snap.productId);
    }

    for (const snap of transformation.beforeSnapshot.receivingRecords) {
      assertProductCodeNoConflict(db, snap.shipmentId, snap.productId, snap.productCode);
      restoreReceivingSnapshot(db, snap);
    }
    restoreOriginalImages(db, transformation);

    if (transformation.transformationType === 'split') {
      deactivateResultProducts(db, impact.resultProductIds);
      hideResultReceiving(db, impact.resultProductIds);
      removeCreatedArtifacts(db, transformation.afterSnapshot);
    }

    if (transformation.transformationType === 'bundle') {
      deactivateResultProducts(db, impact.resultProductIds);
      hideResultReceiving(db, impact.resultProductIds);
      removeCreatedArtifacts(db, transformation.afterSnapshot);
    }

    db.prepare(
      `UPDATE product_transformations SET status = 'cancelled', cancelled_at = datetime('now'), cancellation_reason = ?
       WHERE id = ?`,
    ).run(input.reason ?? 'user_cancelled', transformation.id);
  });

  txn.immediate();

  return {
    transformationType: resultType!,
    restoredProductIds: restoredIds,
  };
}

export function getTransformationMeta(productId: number) {
  const t = findActiveTransformationByProduct(productId);
  if (!t) return null;

  let canCancel = true;
  let cancelBlockReason: string | null = null;
  try {
    const db = getDb();
    assertCancellationEligible(db, t);
  } catch (err) {
    canCancel = false;
    cancelBlockReason = err instanceof Error ? err.message : String(err);
  }

  const db = getDb();
  let splitSiblings: Array<{ id: number; shortName: string; quantity: number }> = [];
  if (t.transformationType === 'split' && t.afterSnapshot.childProductIds?.length) {
    const placeholders = t.afterSnapshot.childProductIds.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT id, short_name, current_quantity FROM products WHERE id IN (${placeholders})`,
      )
      .all(...t.afterSnapshot.childProductIds) as Array<{
      id: number;
      short_name: string;
      current_quantity: number;
    }>;
    splitSiblings = rows.map((s) => ({
      id: s.id,
      shortName: s.short_name,
      quantity: s.current_quantity,
    }));
  }

  return {
    transformationId: t.id,
    transformationType: t.transformationType,
    scope: t.scope,
    shipmentId: t.shipmentId,
    transformationGroupId: t.transformationGroupId,
    canCancel,
    cancelBlockReason,
    childProductIds: t.afterSnapshot.childProductIds ?? [],
    parentProductId: t.afterSnapshot.parentProductId ?? t.sourceProductId,
    bundleProductId: t.afterSnapshot.bundleProductId ?? t.resultProductId,
    splitSiblings,
    affectedShipmentCount: (() => {
      try {
        return deriveAndValidateCancellationImpact(db, t).affectedShipmentIds.length;
      } catch {
        return new Set(t.beforeSnapshot.receivingRecords.map((r) => r.shipmentId)).size;
      }
    })(),
  };
}
