import { randomUUID } from 'crypto';
import { getDb } from './db';
import type {
  TransformationAfterSnapshot,
  TransformationBeforeSnapshot,
} from './transformation-snapshot';
import {
  captureImagesForProducts,
  captureProductSnapshot,
  captureReceivingForProducts,
  captureShipmentLinksForProducts,
} from './transformation-snapshot';
import {
  registerBundleImageCandidates,
  setBundleMainImageFromCandidateInTx,
} from './bundle-images';
import {
  autoLinkProductToMatchingShipments,
  copyInheritedIdentifiersFromOrder,
  copyInheritedIdentifiersFromProduct,
  hideReceivingRecord,
} from './shipment-auto-link';
import { calculateMaxBundleQuantity } from './bundle-quantity';
import { activeProductShapePredicate } from './active-product-shape';

export type OperationScope = 'global_product_transformation' | 'shipment_scoped_transformation';

export interface SplitChildInput {
  shortName: string;
  quantity: number;
  referenceUnitCostMyr?: number | null;
}

export interface SplitInput {
  parentProductId: number;
  children: SplitChildInput[];
  scope: OperationScope;
  shipmentId?: number;
}

export interface BundleComponentInput {
  productId: number;
  quantityPerBundle: number;
}

export interface BundleInput {
  shortName?: string;
  bundleQuantity?: number;
  components: BundleComponentInput[];
  notes?: string;
  scope: OperationScope;
  shipmentId?: number;
  selectedSourceProductId?: number | null;
  requestId?: string;
}

function getParent(db: ReturnType<typeof getDb>, parentProductId: number) {
  const parent = db
    .prepare(`SELECT * FROM products WHERE id = ? AND ${activeProductShapePredicate('products')}`)
    .get(parentProductId) as Record<string, unknown> | undefined;
  if (!parent) throw new Error('父商品不存在');
  return parent;
}

function calcChildUnitCost(
  parent: Record<string, unknown>,
  child: SplitChildInput,
  totalChildQty: number,
): number | null {
  if (child.referenceUnitCostMyr != null) return child.referenceUnitCostMyr;
  const parentCost = (parent.reference_unit_cost_myr as number) ?? 0;
  const parentQty = parent.current_quantity as number;
  if (totalChildQty <= 0) return parentCost;
  const totalValue = parentCost * parentQty;
  return Math.round((totalValue / totalChildQty) * 100) / 100;
}

function insertChildProduct(
  db: ReturnType<typeof getDb>,
  parent: Record<string, unknown>,
  child: SplitChildInput,
  cost: number | null,
  parentProductId: number,
): number {
  const childName = child.shortName.trim() || (parent.short_name as string) || (parent.original_name as string);
  const result = db
    .prepare(
      `INSERT INTO products
       (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
        original_quantity, original_unit_price_rmb, original_line_total_rmb,
        short_name, live_name_suffix, short_name_status, current_quantity, reference_unit_cost_myr,
        source_type, parent_product_id, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, 'split_child', ?, 1)`,
    )
    .run(
      parent.order_id,
      parent.document_id,
      parent.pdf_item_index,
      childName,
      parent.original_color,
      parent.original_spec,
      child.quantity,
      parent.original_unit_price_rmb,
      parent.original_line_total_rmb,
      childName,
      parent.live_name_suffix,
      child.quantity,
      cost,
      parentProductId,
    );
  const childId = Number(result.lastInsertRowid);
  // A split child is the current effective representation of the same PDF row.
  db.prepare(`INSERT OR IGNORE INTO product_source_logistics
    (product_id, source_document_id, order_id, product_sequence, logistics_section_index,
     carrier, waybill_raw, waybill_normalized, logistics_number_raw, logistics_number_normalized)
    SELECT ?, source_document_id, order_id, product_sequence, logistics_section_index,
           carrier, waybill_raw, waybill_normalized, logistics_number_raw, logistics_number_normalized
    FROM product_source_logistics WHERE product_id = ?`).run(childId, parentProductId);
  return childId;
}

function deactivateParent(db: ReturnType<typeof getDb>, parentProductId: number) {
  db.prepare(
    `UPDATE products SET active = 0, source_type = 'split_parent', updated_at = datetime('now') WHERE id = ?`,
  ).run(parentProductId);
}

function hideParentReceivingAll(db: ReturnType<typeof getDb>, parentProductId: number) {
  const rows = db
    .prepare(`SELECT shipment_id FROM receiving_records WHERE product_id = ? AND is_hidden = 0`)
    .all(parentProductId) as Array<{ shipment_id: number }>;
  for (const row of rows) {
    hideReceivingRecord(db, row.shipment_id, parentProductId, 'replaced_by_split');
  }
}

function bundleDisplayName(shortName: string | undefined, componentNames: string[]) {
  const trimmed = shortName?.trim();
  if (trimmed) return trimmed;
  return `配套｜${componentNames.join(' + ')}`;
}

function collectBeforeSnapshot(
  db: ReturnType<typeof getDb>,
  productIds: number[],
  shipmentId?: number,
): TransformationBeforeSnapshot {
  const products = productIds
    .map((id) => captureProductSnapshot(db, id))
    .filter((p): p is NonNullable<typeof p> => p != null);
  return {
    products,
    receivingRecords: captureReceivingForProducts(db, productIds, shipmentId),
    shipmentLinks: captureShipmentLinksForProducts(db, productIds, shipmentId),
    images: captureImagesForProducts(db, productIds),
  };
}

function collectAfterSnapshot(
  db: ReturnType<typeof getDb>,
  before: TransformationBeforeSnapshot,
  createdProductIds: number[],
): TransformationAfterSnapshot {
  const beforeReceivingIds = new Set(before.receivingRecords.map((r) => r.id));
  const beforeLinkIds = new Set(before.shipmentLinks.map((l) => l.id));
  const beforeImageIds = new Set(before.images.map((i) => i.id));

  const allProductIds = [...before.products.map((p) => p.productId), ...createdProductIds];
  const receiving = captureReceivingForProducts(db, allProductIds);
  const links = captureShipmentLinksForProducts(db, allProductIds);
  const images = captureImagesForProducts(db, allProductIds);

  return {
    createdProductIds,
    createdReceivingRecordIds: receiving.filter((r) => !beforeReceivingIds.has(r.id)).map((r) => r.id),
    createdShipmentLinkIds: links.filter((l) => !beforeLinkIds.has(l.id)).map((l) => l.id),
    createdImageIds: images.filter((i) => !beforeImageIds.has(i.id)).map((i) => i.id),
  };
}

function insertTransformationRecord(
  db: ReturnType<typeof getDb>,
  input: {
    transformationType: 'bundle' | 'split';
    scope: OperationScope;
    shipmentId?: number;
    sourceProductId?: number;
    resultProductId?: number;
    groupId: string;
    before: TransformationBeforeSnapshot;
    after: TransformationAfterSnapshot;
  },
) {
  db.prepare(
    `INSERT INTO product_transformations
       (transformation_type, scope, shipment_id, source_product_id, result_product_id,
        transformation_group_id, before_snapshot_json, after_snapshot_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.transformationType,
    input.scope,
    input.shipmentId ?? null,
    input.sourceProductId ?? null,
    input.resultProductId ?? null,
    input.groupId,
    JSON.stringify(input.before),
    JSON.stringify(input.after),
  );
}

interface ValidatedBundleComponent {
  id: number;
  original_name: string;
  short_name: string;
  current_quantity: number;
  reference_unit_cost_myr: number | null;
  order_id: number;
  document_id: number;
  quantityPerBundle: number;
  availableQuantity: number;
}

function linkBundleToSourceShipments(
  db: ReturnType<typeof getDb>, bundleId: number, componentIds: number[], quantity: number, unitCost: number | null,
) {
  const placeholders = componentIds.map(() => '?').join(',');
  const shipments = db.prepare(`SELECT DISTINCT shipment_id FROM shipment_product_links WHERE product_id IN (${placeholders})`)
    .all(...componentIds) as Array<{ shipment_id: number }>;
  const link = db.prepare(`INSERT OR IGNORE INTO shipment_product_links (shipment_id, product_id) VALUES (?, ?)`);
  const receiving = db.prepare(`INSERT OR IGNORE INTO receiving_records
    (shipment_id, product_id, default_quantity, received_quantity, reference_unit_cost_myr, status)
    VALUES (?, ?, ?, ?, ?, 'draft')`);
  for (const row of shipments) {
    link.run(row.shipment_id, bundleId);
    receiving.run(row.shipment_id, bundleId, quantity, quantity, unitCost);
  }
}

function assertProductsSafeToTransform(
  db: ReturnType<typeof getDb>,
  productIds: number[],
) {
  const placeholders = productIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT product_id, default_quantity, received_quantity, product_code, status, quantity_mode
       FROM receiving_records
       WHERE product_id IN (${placeholders}) AND is_hidden = 0`,
    )
    .all(...productIds) as Array<{
      product_id: number;
      default_quantity: number;
      received_quantity: number;
      product_code: string | null;
      status: string;
      quantity_mode: string | null;
    }>;

  const processed = rows.find(
    (row) =>
      row.status === 'confirmed' ||
      !!row.product_code?.trim() ||
      row.quantity_mode != null ||
      row.received_quantity !== row.default_quantity,
  );
  if (processed) {
    throw new Error('所选商品已有编号、已确认或已调整收到数量，不能直接建立配套。');
  }
  const exported = db.prepare(`SELECT 1 FROM export_items WHERE product_id IN (${placeholders}) LIMIT 1`).get(...productIds);
  if (exported) throw new Error('所选商品已有历史 Export，不能直接转换。');
}

function validateBundleShape(input: BundleInput) {
  if (input.components.length < 2) throw new Error('至少选择两件商品合并');
  if (new Set(input.components.map((comp) => comp.productId)).size !== input.components.length) {
    throw new Error('同一商品不能重复加入配套');
  }
  for (const comp of input.components) {
    if (!Number.isInteger(comp.productId) || comp.productId <= 0) throw new Error('组件商品无效');
    if (!Number.isInteger(comp.quantityPerBundle) || comp.quantityPerBundle <= 0) {
      throw new Error('每套使用数量必须为正整数');
    }
  }
  if (input.bundleQuantity != null && (!Number.isInteger(input.bundleQuantity) || input.bundleQuantity <= 0)) {
    throw new Error('配套数量必须为正整数');
  }
  if (input.requestId && input.requestId.length > 128) throw new Error('请求标识无效');
}

function validateBundleComponents(db: ReturnType<typeof getDb>, input: BundleInput): {
  components: ValidatedBundleComponent[];
  bundleQuantity: number;
} {
  const components: ValidatedBundleComponent[] = [];
  for (const comp of input.components) {
    const p = db
      .prepare(
        `SELECT id, original_name, short_name, current_quantity, reference_unit_cost_myr, order_id, document_id
         FROM products WHERE id = ? AND ${activeProductShapePredicate('products')}`,
      )
      .get(comp.productId) as Omit<ValidatedBundleComponent, 'quantityPerBundle' | 'availableQuantity'> | undefined;
    if (!p) throw new Error(`组件商品 ${comp.productId} 不存在`);

    // A transformation changes the product shape globally.  Shipment rows are
    // only views of that shape, never a separate quantity pool.
    const available = p.current_quantity;
    components.push({ ...p, quantityPerBundle: comp.quantityPerBundle, availableQuantity: available });
  }

  const maxBundleQuantity = calculateMaxBundleQuantity(
    components.map((component) => ({
      availableQuantity: component.availableQuantity,
      unitsPerBundle: component.quantityPerBundle,
    })),
  );
  if (maxBundleQuantity < 1) {
    const unavailable = components.find((component) => component.availableQuantity < component.quantityPerBundle)!;
    throw new Error(
      `「${unavailable.short_name || unavailable.original_name}」数量不足：当前${unavailable.availableQuantity}，每套需要${unavailable.quantityPerBundle}。`,
    );
  }

  const bundleQuantity = maxBundleQuantity;
  if (input.bundleQuantity != null && input.bundleQuantity !== bundleQuantity) {
    throw new Error(`配套必须使用全部可用数量，只能建立 ${bundleQuantity} 套。`);
  }
  if (components.some((component) => component.availableQuantity !== component.quantityPerBundle * bundleQuantity)) {
    throw new Error('所选商品数量不一致，无法全部做成配套。');
  }

  return { components, bundleQuantity };
}

export function splitProduct(input: SplitInput): number[] {
  const db = getDb();
  const parent = getParent(db, input.parentProductId);
  if (input.children.length < 2) throw new Error('至少拆成两个子商品');

  const totalChildQty = input.children.reduce((s, c) => s + c.quantity, 0);
  const parentQty = parent.current_quantity as number;
  if (totalChildQty !== parentQty) {
    throw new Error(`拆分数量合计必须等于原商品全部数量${parentQty}。`);
  }
  assertProductsSafeToTransform(db, [input.parentProductId]);

  const groupId = randomUUID();
  const affectedIds = [input.parentProductId];
  const before = collectBeforeSnapshot(
    db,
    affectedIds,
    undefined,
  );

  const childIds: number[] = [];

  const txn = db.transaction(() => {
    deactivateParent(db, input.parentProductId);
    hideParentReceivingAll(db, input.parentProductId);

    for (const child of input.children) {
      const cost = calcChildUnitCost(parent, child, totalChildQty);
      const childId = insertChildProduct(db, parent, child, cost, input.parentProductId);
      childIds.push(childId);

      copyInheritedIdentifiersFromOrder(db, childId, parent.order_id as number, input.parentProductId);

      db.prepare(
        `INSERT INTO product_splits (parent_product_id, child_product_id, split_quantity, operation_scope, shipment_id)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        input.parentProductId,
        childId,
        child.quantity,
        input.scope,
        input.shipmentId ?? null,
      );

      autoLinkProductToMatchingShipments(childId, child.quantity, cost);
    }

    const after = collectAfterSnapshot(db, before, childIds);
    after.childProductIds = childIds;
    after.parentProductId = input.parentProductId;

    insertTransformationRecord(db, {
      transformationType: 'split',
      scope: input.scope,
      shipmentId: input.shipmentId,
      sourceProductId: input.parentProductId,
      groupId,
      before,
      after,
    });
  });
  txn();

  return childIds;
}

export function createBundle(input: BundleInput): number {
  const db = getDb();
  validateBundleShape(input);

  const componentIds = input.components.map((c) => c.productId);
  const groupId = randomUUID();
  const txn = db.transaction((): number => {
    if (input.requestId) {
      const prior = db
        .prepare(`SELECT bundle_product_id FROM bundle_request_dedup WHERE request_id = ?`)
        .get(input.requestId) as { bundle_product_id: number } | undefined;
      if (prior) return prior.bundle_product_id;
    }

    // This re-reads and validates every component inside the write transaction,
    // so an old modal cannot consume a quantity that has since changed.
    assertProductsSafeToTransform(db, componentIds);
    const { components, bundleQuantity } = validateBundleComponents(db, input);
    const before = collectBeforeSnapshot(
      db,
      componentIds,
      undefined,
    );
    const firstComp = components[0];
    const totalCost = components.reduce(
      (total, component) => total + (component.reference_unit_cost_myr ?? 0) * component.quantityPerBundle,
      0,
    );
    const bundleName = bundleDisplayName(
      input.shortName,
      components.map((component) => (component.short_name || component.original_name).trim()).filter(Boolean),
    );
    const result = db
      .prepare(
        `INSERT INTO products
         (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
          original_quantity, original_unit_price_rmb, original_line_total_rmb,
          short_name, short_name_status, current_quantity, reference_unit_cost_myr,
          source_type, active, notes)
         VALUES (?, ?, 0, ?, '', '', ?, 0, 0, ?, 'completed', ?, ?, 'bundle', 1, ?)`,
      )
      .run(
        firstComp.order_id,
        firstComp.document_id,
        bundleName,
        bundleQuantity,
        bundleName,
        bundleQuantity,
        totalCost,
        input.notes ?? null,
      );
    const bundleId = Number(result.lastInsertRowid);

    for (const comp of components) {
      copyInheritedIdentifiersFromProduct(db, bundleId, comp.id);

      const needed = comp.quantityPerBundle * bundleQuantity;
      db.prepare(
        `INSERT INTO bundle_components
         (bundle_product_id, component_product_id, quantity_per_bundle, bundle_quantity, total_quantity_consumed, operation_scope, shipment_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        bundleId,
        comp.id,
        comp.quantityPerBundle,
        bundleQuantity,
        needed,
        input.scope,
        input.shipmentId ?? null,
      );

      {
        const deducted = db
          .prepare(
            `UPDATE products
             SET current_quantity = current_quantity - ?, updated_at = datetime('now')
             WHERE id = ? AND active = 1 AND current_quantity >= ?`,
          )
          .run(needed, comp.id, needed);
        if (deducted.changes !== 1) throw new Error(`「${comp.short_name || comp.original_name}」数量已变更，请重新打开配套。`);
        const remaining = (
          db.prepare(`SELECT current_quantity FROM products WHERE id = ?`).get(comp.id) as {
            current_quantity: number;
          }
        ).current_quantity;
        if (remaining !== 0) throw new Error('配套必须使用全部可用数量。');
        db.prepare(`UPDATE products SET active = 0, updated_at = datetime('now') WHERE id = ?`).run(comp.id);
        const shipments = db
          .prepare(`SELECT shipment_id FROM receiving_records WHERE product_id = ? AND is_hidden = 0`)
          .all(comp.id) as Array<{ shipment_id: number }>;
        for (const s of shipments) {
          hideReceivingRecord(db, s.shipment_id, comp.id, 'consumed_by_bundle');
        }
      }
    }

    autoLinkProductToMatchingShipments(bundleId, bundleQuantity, totalCost);
    linkBundleToSourceShipments(db, bundleId, componentIds, bundleQuantity, totalCost);

    registerBundleImageCandidates(db, bundleId, componentIds);
    if (input.selectedSourceProductId) {
      const img = db
        .prepare(
          `SELECT id FROM product_images WHERE product_id = ? AND active = 1 AND status = 'active' LIMIT 1`,
        )
        .get(input.selectedSourceProductId) as { id: number } | undefined;
      if (img) {
        setBundleMainImageFromCandidateInTx(db, bundleId, img.id);
      }
    }

    const after = collectAfterSnapshot(db, before, [bundleId]);
    after.bundleProductId = bundleId;

    insertTransformationRecord(db, {
      transformationType: 'bundle',
      scope: input.scope,
      shipmentId: input.shipmentId,
      resultProductId: bundleId,
      groupId,
      before,
      after,
    });

    if (input.requestId) {
      db.prepare(`INSERT INTO bundle_request_dedup (request_id, bundle_product_id) VALUES (?, ?)`).run(
        input.requestId,
        bundleId,
      );
    }
    return bundleId;
  });

  return txn();
}

export function assertNoConfirmedForBundle(db: ReturnType<typeof getDb>, productIds: number[], shipmentId: number) {
  const placeholders = productIds.map(() => '?').join(',');
  const row = db
    .prepare(
      `SELECT COUNT(*) as c FROM receiving_records
       WHERE shipment_id = ? AND product_id IN (${placeholders})
         AND status = 'confirmed'`,
    )
    .get(shipmentId, ...productIds) as { c: number };
  if (row.c > 0) throw new Error('请先取消确认或选择未确认商品。');
}
