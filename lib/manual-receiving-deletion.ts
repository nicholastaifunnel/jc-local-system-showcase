import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { getDb } from './db';
import { IMAGE_DIR, resolveDataPath } from './paths';
import { productImageStorageIsShared } from './source-image-reconciliation';

/** Shared placeholder document used by createManualReceivingProduct. */
export const MANUAL_RECEIVING_DOC_SHA = 'jc_manual_receiving_placeholder_v1';
export const MANUAL_RECEIVING_ORDER_NO = '__manual__';
export const MANUAL_RECEIVING_SOURCE_TYPE = 'manual_receiving';

export type ManualReceivingDeletionReasonCode =
  | 'NOT_MANUAL_RECEIVING_PRODUCT'
  | 'ORDER_SOURCE_PRESENT'
  | 'PDF_SOURCE_PRESENT'
  | 'SHIPMENT_SCOPE_MISMATCH'
  | 'SHARED_ACROSS_SHIPMENTS'
  | 'RECEIVING_ALREADY_CONFIRMED'
  | 'PRODUCT_CODE_ALREADY_ASSIGNED'
  | 'EXPORT_REFERENCE_EXISTS'
  | 'HOTSNET_REFERENCE_EXISTS'
  | 'BUNDLE_REFERENCE_EXISTS'
  | 'SPLIT_REFERENCE_EXISTS'
  | 'TRANSFORMATION_REFERENCE_EXISTS'
  | 'RESTOCK_REFERENCE_EXISTS'
  | 'UNKNOWN_DEPENDENCY'
  | 'PRODUCT_NOT_FOUND'
  | 'SHIPMENT_NOT_WRITABLE';

export interface ManualReceivingProductDeletionEligibility {
  eligible: boolean;
  reasonCode: ManualReceivingDeletionReasonCode | null;
  reasonMessage: string | null;
  productId: number;
  shipmentId: number;
  sourceType: string | null;
  blockingReferences: string[];
}

export interface ManualReceivingDeletionPlan {
  productId: number;
  shipmentId: number;
  receivingRecordId: number;
  linkId: number;
  imageRows: Array<{ id: number; storedPath: string; sha256: string | null }>;
  exclusiveImagePaths: string[];
  retainedSharedImagePaths: string[];
}

export interface ManualReceivingDeletionResult {
  deleted: true;
  productId: number;
  shipmentId: number;
  deletedReceivingRecordId: number;
  deletedLinkId: number;
  deletedImageRowCount: number;
  imageCleanup: {
    deletedFiles: string[];
    retainedSharedFiles: string[];
    warnings: string[];
  };
}

const REASON_MESSAGES: Record<ManualReceivingDeletionReasonCode, string> = {
  NOT_MANUAL_RECEIVING_PRODUCT: '只有在点货页面手动添加、尚未确认的商品才可以删除。',
  ORDER_SOURCE_PRESENT: '该商品来自订单导入，不能删除。',
  PDF_SOURCE_PRESENT: '该商品来自 PDF 导入，不能删除。',
  SHIPMENT_SCOPE_MISMATCH: '该商品不属于当前海运批次，不能删除。',
  SHARED_ACROSS_SHIPMENTS: '该商品已被其他海运批次引用，不能安全删除。',
  RECEIVING_ALREADY_CONFIRMED: '该商品已经完成点货确认，不能删除。',
  PRODUCT_CODE_ALREADY_ASSIGNED: '该商品已经分配商品编号，不能删除。',
  EXPORT_REFERENCE_EXISTS: '该商品已经进入历史导出，不能删除。',
  HOTSNET_REFERENCE_EXISTS: '该商品已被其他业务记录引用，不能安全删除。',
  BUNDLE_REFERENCE_EXISTS: '该商品已被配套引用，不能安全删除。',
  SPLIT_REFERENCE_EXISTS: '该商品已被拆分引用，不能安全删除。',
  TRANSFORMATION_REFERENCE_EXISTS: '该商品已被转换流程引用，不能安全删除。',
  RESTOCK_REFERENCE_EXISTS: '该商品已进入补货流程，不能删除。',
  UNKNOWN_DEPENDENCY: '该商品已被其他业务记录引用，不能安全删除。',
  PRODUCT_NOT_FOUND: '商品不存在或已被删除。',
  SHIPMENT_NOT_WRITABLE: '该海运批次已完成，不能删除商品。',
};

function ineligible(
  productId: number,
  shipmentId: number,
  sourceType: string | null,
  reasonCode: ManualReceivingDeletionReasonCode,
  blockingReferences: string[] = [],
): ManualReceivingProductDeletionEligibility {
  return {
    eligible: false,
    reasonCode,
    reasonMessage: REASON_MESSAGES[reasonCode],
    productId,
    shipmentId,
    sourceType,
    blockingReferences,
  };
}

function count(db: Database.Database, sql: string, ...params: unknown[]): number {
  return Number((db.prepare(sql).get(...params) as { c: number }).c);
}

/**
 * Server-side eligibility for deleting a receiving-manual product.
 * Must positively prove source_type = manual_receiving — never infer from empty order/PDF alone.
 */
export function evaluateManualReceivingProductDeletion(
  productId: number,
  shipmentId: number,
  db: Database.Database = getDb(),
): ManualReceivingProductDeletionEligibility {
  if (!Number.isFinite(productId) || productId <= 0 || !Number.isFinite(shipmentId) || shipmentId <= 0) {
    return ineligible(productId, shipmentId, null, 'PRODUCT_NOT_FOUND');
  }

  const product = db
    .prepare(
      `SELECT p.id, p.source_type, p.active, p.order_id, p.document_id, p.parent_product_id,
              o.order_no_normalized, sd.sha256 AS document_sha, sd.original_filename, sd.stored_path
       FROM products p
       JOIN orders o ON o.id = p.order_id
       JOIN source_documents sd ON sd.id = p.document_id
       WHERE p.id = ?`,
    )
    .get(productId) as
    | {
        id: number;
        source_type: string;
        active: number;
        order_id: number;
        document_id: number;
        parent_product_id: number | null;
        order_no_normalized: string;
        document_sha: string;
        original_filename: string;
        stored_path: string;
      }
    | undefined;

  if (!product || product.active !== 1) {
    return ineligible(productId, shipmentId, product?.source_type ?? null, 'PRODUCT_NOT_FOUND');
  }

  if (product.source_type !== MANUAL_RECEIVING_SOURCE_TYPE) {
    return ineligible(productId, shipmentId, product.source_type, 'NOT_MANUAL_RECEIVING_PRODUCT');
  }

  // Positive proof: placeholder order + placeholder document — not a real import.
  if (product.order_no_normalized !== MANUAL_RECEIVING_ORDER_NO) {
    return ineligible(productId, shipmentId, product.source_type, 'ORDER_SOURCE_PRESENT', [
      `order:${product.order_no_normalized}`,
    ]);
  }
  if (product.document_sha !== MANUAL_RECEIVING_DOC_SHA) {
    return ineligible(productId, shipmentId, product.source_type, 'PDF_SOURCE_PRESENT', [
      `document:${product.document_id}`,
    ]);
  }

  const shipment = db
    .prepare(`SELECT id, workflow_status FROM shipments WHERE id = ?`)
    .get(shipmentId) as { id: number; workflow_status: string } | undefined;
  if (!shipment) {
    return ineligible(productId, shipmentId, product.source_type, 'SHIPMENT_SCOPE_MISMATCH');
  }
  if (shipment.workflow_status === 'completed') {
    return ineligible(productId, shipmentId, product.source_type, 'SHIPMENT_NOT_WRITABLE');
  }

  const links = db
    .prepare(
      `SELECT id, shipment_id, restock_status, restock_target_shipment_id, restock_target_receiving_id
       FROM shipment_product_links WHERE product_id = ?`,
    )
    .all(productId) as Array<{
    id: number;
    shipment_id: number;
    restock_status: string;
    restock_target_shipment_id: number | null;
    restock_target_receiving_id: number | null;
  }>;

  if (links.length === 0) {
    return ineligible(productId, shipmentId, product.source_type, 'SHIPMENT_SCOPE_MISMATCH');
  }
  if (links.length > 1) {
    return ineligible(productId, shipmentId, product.source_type, 'SHARED_ACROSS_SHIPMENTS', [
      ...links.map((l) => `shipment_link:${l.id}`),
    ]);
  }
  const link = links[0];
  if (link.shipment_id !== shipmentId) {
    return ineligible(productId, shipmentId, product.source_type, 'SHIPMENT_SCOPE_MISMATCH', [
      `shipment_link:${link.id}`,
    ]);
  }
  if (link.restock_status !== 'none' || link.restock_target_shipment_id != null || link.restock_target_receiving_id != null) {
    return ineligible(productId, shipmentId, product.source_type, 'RESTOCK_REFERENCE_EXISTS', [
      `restock_status:${link.restock_status}`,
    ]);
  }

  const receiving = db
    .prepare(
      `SELECT id, status, confirmed_at, product_code
       FROM receiving_records WHERE shipment_id = ? AND product_id = ?`,
    )
    .get(shipmentId, productId) as
    | { id: number; status: string; confirmed_at: string | null; product_code: string | null }
    | undefined;
  if (!receiving) {
    return ineligible(productId, shipmentId, product.source_type, 'SHIPMENT_SCOPE_MISMATCH');
  }
  if (receiving.status === 'confirmed' || (receiving.confirmed_at != null && String(receiving.confirmed_at).trim() !== '')) {
    return ineligible(productId, shipmentId, product.source_type, 'RECEIVING_ALREADY_CONFIRMED', [
      `receiving:${receiving.id}`,
    ]);
  }
  if (receiving.product_code != null && String(receiving.product_code).trim() !== '') {
    return ineligible(productId, shipmentId, product.source_type, 'PRODUCT_CODE_ALREADY_ASSIGNED', [
      `product_code:${receiving.product_code}`,
    ]);
  }

  const blocking: string[] = [];

  if (count(db, `SELECT COUNT(*) AS c FROM export_items WHERE product_id = ?`, productId) > 0) {
    return ineligible(productId, shipmentId, product.source_type, 'EXPORT_REFERENCE_EXISTS', ['export_items']);
  }

  if (
    count(db, `SELECT COUNT(*) AS c FROM bundle_components WHERE component_product_id = ? OR bundle_product_id = ?`, productId, productId) >
    0
  ) {
    return ineligible(productId, shipmentId, product.source_type, 'BUNDLE_REFERENCE_EXISTS', ['bundle_components']);
  }

  if (
    count(db, `SELECT COUNT(*) AS c FROM product_splits WHERE parent_product_id = ? OR child_product_id = ?`, productId, productId) > 0
  ) {
    return ineligible(productId, shipmentId, product.source_type, 'SPLIT_REFERENCE_EXISTS', ['product_splits']);
  }

  if (
    count(
      db,
      `SELECT COUNT(*) AS c FROM product_transformations
       WHERE (source_product_id = ? OR result_product_id = ?) AND status = 'active'`,
      productId,
      productId,
    ) > 0
  ) {
    return ineligible(productId, shipmentId, product.source_type, 'TRANSFORMATION_REFERENCE_EXISTS', [
      'product_transformations',
    ]);
  }

  if (product.parent_product_id != null) {
    return ineligible(productId, shipmentId, product.source_type, 'UNKNOWN_DEPENDENCY', ['parent_product_id']);
  }

  if (count(db, `SELECT COUNT(*) AS c FROM product_source_orders WHERE product_id = ?`, productId) > 0) {
    return ineligible(productId, shipmentId, product.source_type, 'ORDER_SOURCE_PRESENT', ['product_source_orders']);
  }

  if (count(db, `SELECT COUNT(*) AS c FROM product_source_logistics WHERE product_id = ?`, productId) > 0) {
    return ineligible(productId, shipmentId, product.source_type, 'PDF_SOURCE_PRESENT', ['product_source_logistics']);
  }

  if (
    count(db, `SELECT COUNT(*) AS c FROM shipment_manual_order_pull_products WHERE product_id = ?`, productId) > 0
  ) {
    return ineligible(productId, shipmentId, product.source_type, 'UNKNOWN_DEPENDENCY', [
      'shipment_manual_order_pull_products',
    ]);
  }

  if (count(db, `SELECT COUNT(*) AS c FROM product_inherited_identifiers WHERE product_id = ?`, productId) > 0) {
    blocking.push('product_inherited_identifiers');
  }
  if (
    count(db, `SELECT COUNT(*) AS c FROM bundle_image_candidates WHERE bundle_product_id = ? OR source_product_id = ?`, productId, productId) >
    0
  ) {
    blocking.push('bundle_image_candidates');
  }
  if (blocking.length > 0) {
    return ineligible(productId, shipmentId, product.source_type, 'UNKNOWN_DEPENDENCY', blocking);
  }

  return {
    eligible: true,
    reasonCode: null,
    reasonMessage: null,
    productId,
    shipmentId,
    sourceType: product.source_type,
    blockingReferences: [],
  };
}

export function buildManualReceivingDeletionPlan(
  productId: number,
  shipmentId: number,
  db: Database.Database = getDb(),
): { eligibility: ManualReceivingProductDeletionEligibility; plan: ManualReceivingDeletionPlan | null } {
  const eligibility = evaluateManualReceivingProductDeletion(productId, shipmentId, db);
  if (!eligibility.eligible) return { eligibility, plan: null };

  const receiving = db
    .prepare(`SELECT id FROM receiving_records WHERE shipment_id = ? AND product_id = ?`)
    .get(shipmentId, productId) as { id: number };
  const link = db
    .prepare(`SELECT id FROM shipment_product_links WHERE shipment_id = ? AND product_id = ?`)
    .get(shipmentId, productId) as { id: number };
  const imageRows = db
    .prepare(`SELECT id, stored_path, sha256 FROM product_images WHERE product_id = ?`)
    .all(productId) as Array<{ id: number; stored_path: string; sha256: string | null }>;

  const exclusiveImagePaths: string[] = [];
  const retainedSharedImagePaths: string[] = [];
  for (const row of imageRows) {
    if (productImageStorageIsShared(db, row.stored_path, row.id)) {
      retainedSharedImagePaths.push(row.stored_path);
    } else if (isManagedExclusiveImagePath(row.stored_path)) {
      exclusiveImagePaths.push(row.stored_path);
    } else {
      retainedSharedImagePaths.push(row.stored_path);
    }
  }

  return {
    eligibility,
    plan: {
      productId,
      shipmentId,
      receivingRecordId: receiving.id,
      linkId: link.id,
      imageRows: imageRows.map((r) => ({ id: r.id, storedPath: r.stored_path, sha256: r.sha256 })),
      exclusiveImagePaths,
      retainedSharedImagePaths,
    },
  };
}

/** Path must resolve under IMAGE_DIR (system-managed product images only). */
export function isManagedExclusiveImagePath(storedPath: string): boolean {
  if (!storedPath || storedPath.includes('..')) return false;
  try {
    const abs = path.normalize(resolveDataPath(storedPath));
    const imageRoot = path.normalize(IMAGE_DIR + path.sep);
    return abs.startsWith(imageRoot);
  } catch {
    return false;
  }
}

/**
 * Delete an eligible manual receiving product in one transaction.
 * Does NOT delete the shared __manual__ order/document placeholders.
 */
export function deleteManualReceivingProduct(
  productId: number,
  shipmentId: number,
  db: Database.Database = getDb(),
): ManualReceivingDeletionResult {
  let planSnapshot: ManualReceivingDeletionPlan | null = null;

  const txn = db.transaction(() => {
    const { eligibility, plan } = buildManualReceivingDeletionPlan(productId, shipmentId, db);
    if (!eligibility.eligible || !plan) {
      const err = new Error(eligibility.reasonMessage ?? REASON_MESSAGES.UNKNOWN_DEPENDENCY) as Error & {
        reasonCode?: string;
        status?: number;
      };
      err.reasonCode = eligibility.reasonCode ?? 'UNKNOWN_DEPENDENCY';
      err.status = eligibility.reasonCode === 'PRODUCT_NOT_FOUND' ? 404 : 409;
      throw err;
    }
    planSnapshot = plan;

    // Re-assert critical invariants inside the same transaction.
    const again = evaluateManualReceivingProductDeletion(productId, shipmentId, db);
    if (!again.eligible) {
      const err = new Error(again.reasonMessage ?? REASON_MESSAGES.UNKNOWN_DEPENDENCY) as Error & {
        reasonCode?: string;
        status?: number;
      };
      err.reasonCode = again.reasonCode ?? 'UNKNOWN_DEPENDENCY';
      err.status = 409;
      throw err;
    }

    db.prepare(`DELETE FROM short_name_batch_items WHERE product_id = ?`).run(productId);
    db.prepare(`DELETE FROM product_images WHERE product_id = ?`).run(productId);
    db.prepare(`DELETE FROM receiving_records WHERE id = ?`).run(plan.receivingRecordId);
    db.prepare(`DELETE FROM shipment_product_links WHERE id = ?`).run(plan.linkId);
    db.prepare(`DELETE FROM products WHERE id = ? AND source_type = ?`).run(
      productId,
      MANUAL_RECEIVING_SOURCE_TYPE,
    );

    const stillThere = db.prepare(`SELECT id FROM products WHERE id = ?`).get(productId);
    if (stillThere) {
      throw new Error('删除商品失败：商品记录仍存在');
    }
  });

  txn();

  if (!planSnapshot) {
    throw new Error('删除计划缺失');
  }
  const plan = planSnapshot as ManualReceivingDeletionPlan;

  const imageCleanup = cleanupExclusiveImageFiles(plan.exclusiveImagePaths, plan.retainedSharedImagePaths, db);

  return {
    deleted: true,
    productId,
    shipmentId,
    deletedReceivingRecordId: plan.receivingRecordId,
    deletedLinkId: plan.linkId,
    deletedImageRowCount: plan.imageRows.length,
    imageCleanup,
  };
}

function cleanupExclusiveImageFiles(
  exclusivePaths: string[],
  retainedShared: string[],
  db: Database.Database,
): ManualReceivingDeletionResult['imageCleanup'] {
  const deletedFiles: string[] = [];
  const warnings: string[] = [];
  const retainedSharedFiles = [...retainedShared];

  for (const stored of exclusivePaths) {
    if (!isManagedExclusiveImagePath(stored)) {
      retainedSharedFiles.push(stored);
      continue;
    }
    // Final share check after DB rows removed
    const stillReferenced =
      count(db, `SELECT COUNT(*) AS c FROM product_images WHERE stored_path = ?`, stored) > 0;
    if (stillReferenced) {
      retainedSharedFiles.push(stored);
      continue;
    }
    try {
      const abs = resolveDataPath(stored);
      if (fs.existsSync(abs)) {
        fs.unlinkSync(abs);
        deletedFiles.push(stored);
      }
    } catch (err) {
      warnings.push(err instanceof Error ? err.message : String(err));
    }
  }

  return { deletedFiles, retainedSharedFiles, warnings };
}
