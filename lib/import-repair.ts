import fs from 'fs';
import type Database from 'better-sqlite3';
import { getDb, getExchangeRate } from '@/lib/db';
import { PARSER_VERSION } from '@/lib/import-parser-version';
import {
  evaluateParsedDocumentQuantityIntegrity,
  warningMustNotGenerateWritePlan,
} from '@/lib/import-quantity-integrity';
import {
  classifyOrderImportCompletion,
  findOriginalImportProductEvidence,
} from '@/lib/order-import-completion';
import { OrderImportLockError, withOrderImportLocks } from '@/lib/order-import-lock';
import { resolveDataPath } from '@/lib/paths';
import { parsePdfBuffer, type ParsedDocument } from '@/lib/pdf-parser';
import { normalizeOrderNo } from '@/lib/tracking';
import { persistProductSourceLogistics } from '@/lib/product-source-logistics';
import {
  locateSourceImageAssets,
  reconcileSourceDocumentImages,
  removeCreatedFiles,
  stageSourceImageAssets,
  type ImageBindingPlan,
  type ImageReconciliationStatus,
  type SourceImageAsset,
} from '@/lib/source-image-reconciliation';

export type Repairability =
  | 'pdf_reparse_repairable'
  | 'image_repairable'
  | 'pdf_and_image_repairable'
  | 'image_review_required'
  | 'source_assets_unavailable'
  | 'broken_image_relation'
  | 'transient_repairable'
  | 'source_image_required'
  | 'parser_fix_required'
  | 'manual_review'
  | 'not_needed';

export type RepairAttemptStatus =
  | 'running'
  | 'repaired_verified'
  | 'improved_not_complete'
  | 'parser_fix_required'
  | 'conflict'
  | 'no_progress'
  | 'failed'
  | 'formal_write_blocked';

/** The only plans that may perform a repair write. Keep every caller on this predicate. */
export function isExecutableRepairStatus(status: Repairability): boolean {
  return status === 'pdf_reparse_repairable' ||
    status === 'image_repairable' ||
    status === 'pdf_and_image_repairable';
}

export interface ExpectedProductFact {
  orderNumber: string;
  pdfItemIndex: number;
  originalName: string;
  originalColor: string;
  originalSpec: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  logisticsSectionIndex?: number | null;
  sourceCarrier?: string | null;
  sourceWaybill?: string | null;
  sourceLogisticsNumber?: string | null;
}

export interface ExpectedIdentifierFact {
  orderNumber: string;
  type: string;
  original: string;
  normalized: string;
}

export interface RepairPlan {
  pdfId: number;
  pdfFingerprint: string;
  parserVersion: string;
  folderName: string;
  expected: {
    orders: number;
    products: number;
    trackingNumbers: number;
  };
  existing: {
    orders: number;
    products: number;
    trackingNumbers: number;
  };
  missingOrders: Array<{ orderNumber: string; orderedAt: string | null; shippedAt: string | null; originalTotalRmb: number; domesticFreightRmb: number; discountRmb: number }>;
  missingProducts: ExpectedProductFact[];
  missingIdentifiers: ExpectedIdentifierFact[];
  missingRelations: string[];
  correctableProducts: ExpectedProductFact[];
  lineageRepairs?: ExpectedProductFact[];
  sourceFactDifferences: Array<{ kind: string; detail: string }>;
  blockedReasons: string[];
  conflicts: string[];
  repairability: Repairability;
  warnings: string[];
  missingProductCount: number;
  safeMissingImageCount: number;
  ambiguousImageCount: number;
  unavailableSourceImageCount: number;
  brokenImageRelationCount: number;
  productRepairs: ExpectedProductFact[];
  imageRepairs: ImageBindingPlan[];
  imageStatus: ImageReconciliationStatus | 'unknown';
  imageSource: 'manifest' | 'verified_source_folder' | 'unavailable' | 'unknown';
}

export interface RecheckItemResult {
  documentId: number;
  folderName: string;
  pdfName: string;
  pdfFingerprint: string;
  parserVersion: string;
  outcomeStatus: string;
  repairability: Repairability;
  parsedOrderCount: number;
  parsedProductCount: number;
  dbOrderCount: number;
  dbProductCount: number;
  existingProductImageCount: number;
  sourceImageCount: number;
  safeMissingImageCount: number;
  ambiguousImageCount: number;
  warningMessages: string[];
  plan: RepairPlan;
}

function redact(value: string): string {
  if (value.length <= 8) return '***';
  return `${value.slice(0, 3)}***${value.slice(-4)}`;
}

function productHasDownstream(db: Database.Database, productId: number): boolean {
  const shipment = db.prepare(`SELECT 1 FROM shipment_product_links WHERE product_id = ? LIMIT 1`).get(productId);
  if (shipment) return true;
  const receiving = db.prepare(`SELECT 1 FROM receiving_records WHERE product_id = ? LIMIT 1`).get(productId);
  if (receiving) return true;
  const split = db
    .prepare(`SELECT 1 FROM product_splits WHERE parent_product_id = ? OR child_product_id = ? LIMIT 1`)
    .get(productId, productId);
  if (split) return true;
  const bundle = db
    .prepare(
      `SELECT 1 FROM bundle_components WHERE bundle_product_id = ? OR component_product_id = ? LIMIT 1`,
    )
    .get(productId, productId);
  if (bundle) return true;
  const exportItem = db.prepare(`SELECT 1 FROM export_items WHERE product_id = ? LIMIT 1`).get(productId);
  return !!exportItem;
}

function loadDocumentSnapshot(db: Database.Database, documentId: number) {
  const orders = db
    .prepare(
      `SELECT id, order_no_original, order_no_normalized, ordered_at, shipped_at,
              original_total_rmb, domestic_freight_rmb, discount_rmb
       FROM orders WHERE document_id = ?`,
    )
    .all(documentId) as Array<{
    id: number;
    order_no_original: string;
    order_no_normalized: string;
    ordered_at: string | null;
    shipped_at: string | null;
    original_total_rmb: number;
    domestic_freight_rmb: number;
    discount_rmb: number;
  }>;

  const products = db
    .prepare(
      `SELECT id, order_id, pdf_item_index, original_name, original_color, original_spec,
              original_quantity, original_unit_price_rmb, original_line_total_rmb, current_quantity, short_name,
              active, source_type
       FROM products WHERE document_id = ?
       ORDER BY pdf_item_index, id`,
    )
    .all(documentId) as Array<{
    id: number;
    order_id: number;
    pdf_item_index: number;
    original_name: string;
    original_color: string;
    original_spec: string;
    original_quantity: number;
    original_unit_price_rmb: number;
    original_line_total_rmb: number;
    current_quantity: number;
    short_name: string;
    active: number;
    source_type: string;
  }>;

  const identifiers = db
    .prepare(
      `SELECT oi.order_id, oi.type, oi.original_value, oi.normalized_value, o.order_no_normalized
       FROM order_identifiers oi
       JOIN orders o ON o.id = oi.order_id
       WHERE o.document_id = ?`,
    )
    .all(documentId) as Array<{
    order_id: number;
    type: string;
    original_value: string;
    normalized_value: string;
    order_no_normalized: string;
  }>;

  return { orders, products, identifiers };
}

function expectedFromParsed(parsed: ParsedDocument) {
  const products: ExpectedProductFact[] = [];
  const identifiers: ExpectedIdentifierFact[] = [];
  for (const order of parsed.orders) {
    for (const item of order.items) {
      products.push({
        orderNumber: order.orderNo,
        pdfItemIndex: item.pdfItemIndex,
        originalName: item.originalName,
        originalColor: item.originalColor,
        originalSpec: item.originalSpec,
        quantity: item.originalQuantity,
        unitPrice: item.originalUnitPriceRmb,
        lineTotal: item.originalLineTotalRmb,
        logisticsSectionIndex: item.logisticsSectionIndex,
        sourceCarrier: item.sourceCarrier,
        sourceWaybill: item.sourceWaybill,
        sourceLogisticsNumber: item.sourceLogisticsNumber,
      });
    }
    for (const id of order.identifiers) {
      identifiers.push({
        orderNumber: order.orderNo,
        type: id.type,
        original: id.original,
        normalized: id.normalized,
      });
    }
  }
  return { products, identifiers };
}

export function buildRepairPlan(input: {
  documentId: number;
  folderName: string;
  pdfFingerprint: string;
  parsed: ParsedDocument;
  db?: Database.Database;
}): RepairPlan {
  const db = input.db ?? getDb();
  const snapshot = loadDocumentSnapshot(db, input.documentId);
  const expected = expectedFromParsed(input.parsed);
  const missingOrders: RepairPlan['missingOrders'] = [];
  const missingProducts: ExpectedProductFact[] = [];
  const missingIdentifiers: ExpectedIdentifierFact[] = [];
  const missingRelations: string[] = [];
  const correctableProducts: ExpectedProductFact[] = [];
  const lineageRepairs: ExpectedProductFact[] = [];
  const sourceFactDifferences: Array<{ kind: string; detail: string }> = [];
  const blockedReasons: string[] = [];
  const conflicts: string[] = [];
  const warnings = input.parsed.orders.flatMap((order) => order.warnings);

  for (const order of input.parsed.orders) {
    const norm = normalizeOrderNo(order.orderNo);
    const existing = snapshot.orders.find((row) => row.order_no_normalized === norm);
    if (!existing) {
      // Order may exist under another document — conflict if fingerprint differs conceptually.
      const other = db
        .prepare(`SELECT id, document_id FROM orders WHERE order_no_normalized = ?`)
        .get(norm) as { id: number; document_id: number } | undefined;
      if (other && other.document_id !== input.documentId) {
        conflicts.push(`订单 ${redact(order.orderNo)} 已关联其他 PDF`);
        continue;
      }
      missingOrders.push({
        orderNumber: order.orderNo,
        orderedAt: order.orderedAt,
        shippedAt: order.shippedAt,
        originalTotalRmb: order.originalTotalRmb,
        domesticFreightRmb: order.domesticFreightRmb,
        discountRmb: order.discountRmb,
      });
      missingRelations.push(`pdf->order:${redact(order.orderNo)}`);
    }
  }

  for (const product of expected.products) {
    const order = snapshot.orders.find(
      (row) => row.order_no_normalized === normalizeOrderNo(product.orderNumber),
    );
    const evidenceIds = new Set(
      order
        ? findOriginalImportProductEvidence(db, order.id)
            .filter((row) => row.pdfItemIndex === product.pdfItemIndex)
            .map((row) => row.productId)
        : [],
    );
    const matches = snapshot.products.filter((row) => evidenceIds.has(row.id));
    const match = matches.find((row) => row.active === 1) ?? matches[0];
    if (!match) {
      missingProducts.push(product);
      missingRelations.push(`pdf->product:${product.pdfItemIndex}`);
      continue;
    }
    if (match.active !== 1) {
      // User deactivated / bundled this source row — not an interrupted import.
      continue;
    }
    const diffs: string[] = [];
    if (match.original_name !== product.originalName) diffs.push('original_name');
    if ((match.original_color ?? '') !== product.originalColor) diffs.push('original_color');
    if ((match.original_spec ?? '') !== product.originalSpec) diffs.push('original_spec');
    if (Number(match.original_quantity) !== Number(product.quantity)) diffs.push('original_quantity');
    if (Number(match.original_unit_price_rmb) !== Number(product.unitPrice)) diffs.push('original_unit_price_rmb');
    if (Number(match.original_line_total_rmb) !== Number(product.lineTotal)) diffs.push('original_line_total_rmb');
    const lineageExists = db.prepare(
      `SELECT 1 FROM product_source_logistics WHERE product_id = ? AND source_document_id = ? LIMIT 1`,
    ).get(match.id, input.documentId);
    const hasParserLineage = product.logisticsSectionIndex != null && !!(product.sourceWaybill || product.sourceLogisticsNumber);
    if (hasParserLineage && !lineageExists) {
      // PDF alias-group matching is authoritative; item lineage is audit-only.
      warnings.push(`logistics_lineage_incomplete:${product.pdfItemIndex}`);
    }
    if (diffs.length) {
      if (productHasDownstream(db, match.id)) {
        conflicts.push(`商品 index ${product.pdfItemIndex} 事实不同且已有下游资料，禁止自动覆盖`);
      } else {
        correctableProducts.push(product);
        sourceFactDifferences.push({
          kind: 'product_source_fields',
          detail: `index ${product.pdfItemIndex}: ${diffs.join(',')}`,
        });
      }
    }
  }

  for (const identifier of expected.identifiers) {
    const normOrder = normalizeOrderNo(identifier.orderNumber);
    const exists = snapshot.identifiers.some(
      (row) =>
        row.order_no_normalized === normOrder &&
        row.type === identifier.type &&
        row.normalized_value === identifier.normalized,
    );
    if (!exists) {
      const conflicting = snapshot.identifiers.find(
        (row) =>
          row.order_no_normalized === normOrder &&
          row.type === identifier.type &&
          row.normalized_value !== identifier.normalized &&
          row.original_value,
      );
      if (conflicting) {
        conflicts.push(`标识 ${identifier.type} 与现有非空值冲突`);
      } else {
        missingIdentifiers.push(identifier);
      }
    }
  }

  const parserCannotReadProducts =
    input.parsed.parseStatus !== 'success' ||
    input.parsed.orders.some((order) => order.coverage?.status === 'incomplete') ||
    (input.parsed.orderCount > 0 && expected.products.length === 0 && warnings.includes('missing_product_rows_from_pdf'));

  // Count each original product row once. Transformed children may inherit the same
  // PDF index, so representation rows are intentionally excluded.
  const importIndexCount = snapshot.orders.reduce(
    (count, order) => count + findOriginalImportProductEvidence(db, order.id).length,
    0,
  );

  // DB having more products than the current parser must NEVER imply surplus deletion.
  // Prefer investigating a parser miss; do not auto-delete or mark DB rows as redundant.
  if (importIndexCount > expected.products.length && expected.products.length > 0) {
    conflicts.push(
      `Parser商品 ${expected.products.length} 少于数据库 ${importIndexCount}：优先调查漏读，禁止自动删除数据库商品`,
    );
  }

  const quantityIntegrity = evaluateParsedDocumentQuantityIntegrity(input.parsed, {
    expectedProductRowCount:
      importIndexCount > expected.products.length ? importIndexCount : null,
  });

  // If every source order is already IMPORT_COMPLETED and the only inactive rows are
  // user edits (bundle/hide), do not classify the document as product-repairable.
  const orderCompletionStates = input.parsed.orders.map((order) =>
    classifyOrderImportCompletion(order.orderNo, db),
  );
  const allOrdersCompleted =
    orderCompletionStates.length > 0 &&
    orderCompletionStates.every((fact) => fact.state === 'IMPORT_COMPLETED');

  // declared_total / source_summary mismatch alone cannot create write actions.
  const writeRelevantMissing =
    missingOrders.length > 0 ||
    missingProducts.length > 0 ||
    missingIdentifiers.length > 0 ||
    missingRelations.length > 0 ||
    correctableProducts.length > 0;

  let repairability: Repairability = 'not_needed';
  if (conflicts.length > 0) {
    repairability = 'manual_review';
    blockedReasons.push(...conflicts);
  } else if (parserCannotReadProducts) {
    repairability = 'parser_fix_required';
    blockedReasons.push('最新解析器仍无法识别商品行');
  } else if (allOrdersCompleted && missingProducts.length === 0 && missingOrders.length === 0) {
    // Completed import + later user bundle/edit is not a historical interrupt.
    repairability = 'not_needed';
  } else if (writeRelevantMissing) {
    // Only concrete product/relation diffs may become pdf_reparse_repairable.
    // declared_total_quantity_mismatch alone never creates write actions.
    repairability = 'pdf_reparse_repairable';
  } else if (
    quantityIntegrity.status === 'incomplete_product_rows' &&
    warnings.some((w) => warningMustNotGenerateWritePlan(w))
  ) {
    // Footer mismatch without a concrete missing product: keep for investigation,
    // never generate a quantity write plan from the mismatch alone.
    repairability = 'not_needed';
  } else if (warnings.some((w) => warningMustNotGenerateWritePlan(w))) {
    // Case C residual / source summary warning: history only, no writes.
    repairability = 'not_needed';
  }

  return {
    pdfId: input.documentId,
    pdfFingerprint: input.pdfFingerprint,
    parserVersion: input.parsed.parserVersion,
    folderName: input.folderName,
    expected: {
      orders: input.parsed.orderCount,
      products: expected.products.length,
      trackingNumbers: expected.identifiers.filter((id) => id.type === 'tracking_no' || id.type === 'logistics_order_no')
        .length,
    },
    existing: {
      orders: snapshot.orders.length,
      products: importIndexCount,
      trackingNumbers: snapshot.identifiers.filter((id) => id.type === 'tracking_no' || id.type === 'logistics_order_no')
        .length,
    },
    missingOrders,
    missingProducts,
    missingIdentifiers,
    missingRelations,
    correctableProducts,
    lineageRepairs,
    sourceFactDifferences,
    blockedReasons,
    conflicts,
    repairability,
    warnings,
    missingProductCount: missingProducts.length,
    safeMissingImageCount: 0,
    ambiguousImageCount: 0,
    unavailableSourceImageCount: 0,
    brokenImageRelationCount: 0,
    productRepairs: missingProducts,
    imageRepairs: [],
    imageStatus: 'unknown',
    imageSource: 'unknown',
  };
}

export async function recheckSourceDocument(
  documentId: number,
  db: Database.Database = getDb(),
): Promise<RecheckItemResult> {
  const doc = db
    .prepare(
      `SELECT id, source_subfolder, original_filename, stored_path, sha256, parse_status
       FROM source_documents WHERE id = ?`,
    )
    .get(documentId) as
    | {
        id: number;
        source_subfolder: string | null;
        original_filename: string;
        stored_path: string;
        sha256: string;
        parse_status: string;
      }
    | undefined;
  if (!doc) throw new Error(`source_document ${documentId} 不存在`);

  const abs = resolveDataPath(doc.stored_path);
  if (!fs.existsSync(abs)) {
    const emptyPlan: RepairPlan = {
      pdfId: doc.id,
      pdfFingerprint: doc.sha256,
      parserVersion: PARSER_VERSION,
      folderName: doc.source_subfolder ?? '',
      expected: { orders: 0, products: 0, trackingNumbers: 0 },
      existing: { orders: 0, products: 0, trackingNumbers: 0 },
      missingOrders: [],
      missingProducts: [],
      missingIdentifiers: [],
      missingRelations: [],
      correctableProducts: [],
      sourceFactDifferences: [],
      blockedReasons: ['永久保存的 PDF 文件缺失'],
      conflicts: [],
      repairability: 'transient_repairable',
      warnings: [],
      missingProductCount: 0,
      safeMissingImageCount: 0,
      ambiguousImageCount: 0,
      unavailableSourceImageCount: 0,
      brokenImageRelationCount: 0,
      productRepairs: [],
      imageRepairs: [],
      imageStatus: 'unknown',
      imageSource: 'unknown',
    };
    return {
      documentId: doc.id,
      folderName: doc.source_subfolder ?? '',
      pdfName: doc.original_filename,
      pdfFingerprint: doc.sha256,
      parserVersion: PARSER_VERSION,
      outcomeStatus: 'failed',
      repairability: 'transient_repairable',
      parsedOrderCount: 0,
      parsedProductCount: 0,
      dbOrderCount: 0,
      dbProductCount: 0,
      existingProductImageCount: 0,
      sourceImageCount: 0,
      safeMissingImageCount: 0,
      ambiguousImageCount: 0,
      warningMessages: ['系统暂时无法读取已保存的 PDF 文件。'],
      plan: emptyPlan,
    };
  }

  const parsed = await parsePdfBuffer(fs.readFileSync(abs));
  const plan = buildRepairPlan({
    documentId: doc.id,
    folderName: doc.source_subfolder ?? '',
    pdfFingerprint: doc.sha256,
    parsed,
    db,
  });
  const expectedProductSequences = parsed.orders.flatMap((order) =>
    order.items.map((item) => item.pdfItemIndex),
  );
  const sourceImages = locateSourceImageAssets({
    documentId: doc.id,
    folderName: doc.source_subfolder ?? '',
    pdfSha256: doc.sha256,
  });
  const imagePlan = reconcileSourceDocumentImages({
    sourceDocumentId: doc.id,
    sourceAssets: sourceImages.assets,
    source: sourceImages.source,
    mode: 'repair',
    dryRun: true,
    db,
    expectedProductSequences,
  });
  const knownSourceImageCount = (
    db
      .prepare(
        `SELECT COALESCE(MAX(source_image_count), 0) AS count
         FROM import_run_items WHERE pdf_fingerprint = ?`,
      )
      .get(doc.sha256) as { count: number }
  ).count;
  plan.missingProductCount = plan.missingProducts.length;
  plan.safeMissingImageCount = imagePlan.safeBindingCount;
  plan.ambiguousImageCount = imagePlan.ambiguousImageCount;
  plan.unavailableSourceImageCount =
    sourceImages.source === 'unavailable' && knownSourceImageCount > 0
      ? imagePlan.missingSourceImageCount
      : 0;
  plan.brokenImageRelationCount = imagePlan.brokenImageRelationCount;
  plan.productRepairs = plan.missingProducts;
  plan.imageRepairs = imagePlan.bindings;
  plan.imageStatus = imagePlan.status;
  plan.imageSource = sourceImages.source;
  plan.warnings = [...new Set([...plan.warnings, ...sourceImages.warnings, ...imagePlan.warnings])];

  const hasProductRepair = plan.repairability === 'pdf_reparse_repairable';
  if (plan.conflicts.length === 0 && plan.repairability !== 'parser_fix_required') {
    if (imagePlan.brokenImageRelationCount > 0) {
      plan.repairability = 'broken_image_relation';
      plan.blockedReasons.push('存在 product_images 关系但 storage 文件缺失，禁止静默重绑');
    } else if (hasProductRepair && imagePlan.safeBindingCount > 0) {
      plan.repairability = 'pdf_and_image_repairable';
    } else if (!hasProductRepair && imagePlan.safeBindingCount > 0) {
      plan.repairability = 'image_repairable';
    } else if (!hasProductRepair && imagePlan.status === 'image_review_required') {
      plan.repairability = 'image_review_required';
    } else if (
      !hasProductRepair &&
      imagePlan.status === 'source_assets_unavailable' &&
      knownSourceImageCount > 0
    ) {
      plan.repairability = 'source_assets_unavailable';
    }
  }

  let outcomeStatus = 'duplicate_verified';
  if (plan.repairability === 'parser_fix_required') outcomeStatus = 'imported_with_warnings';
  else if (
    plan.repairability === 'pdf_reparse_repairable' ||
    plan.repairability === 'image_repairable' ||
    plan.repairability === 'pdf_and_image_repairable'
  ) outcomeStatus = 'duplicate_partial';
  else if (plan.repairability === 'manual_review') outcomeStatus = 'imported_with_warnings';
  else if (plan.conflicts.length) outcomeStatus = 'duplicate_conflict';

  return {
    documentId: doc.id,
    folderName: doc.source_subfolder ?? '',
    pdfName: doc.original_filename,
    pdfFingerprint: doc.sha256,
    parserVersion: plan.parserVersion,
    outcomeStatus,
    repairability: plan.repairability,
    parsedOrderCount: plan.expected.orders,
    parsedProductCount: plan.expected.products,
    dbOrderCount: plan.existing.orders,
    dbProductCount: plan.existing.products,
    existingProductImageCount: imagePlan.existingProductImageCount,
    sourceImageCount: imagePlan.sourceImageCount,
    safeMissingImageCount: imagePlan.safeBindingCount,
    ambiguousImageCount: imagePlan.ambiguousImageCount,
    warningMessages: plan.warnings.map((code) => code),
    plan,
  };
}

export async function recheckFolders(
  folderNames: string[],
  db: Database.Database = getDb(),
): Promise<RecheckItemResult[]> {
  const results: RecheckItemResult[] = [];
  for (const folder of folderNames) {
    const doc = db
      .prepare(
        `SELECT id FROM source_documents WHERE source_subfolder = ? ORDER BY id DESC LIMIT 1`,
      )
      .get(folder) as { id: number } | undefined;
    if (!doc) continue;
    results.push(await recheckSourceDocument(doc.id, db));
  }
  return results;
}

function findOrderId(db: Database.Database, documentId: number, orderNo: string): number | undefined {
  const norm = normalizeOrderNo(orderNo);
  const row = db
    .prepare(`SELECT id FROM orders WHERE document_id = ? AND order_no_normalized = ?`)
    .get(documentId, norm) as { id: number } | undefined;
  return row?.id;
}

export function executeRepairPlan(
  plan: RepairPlan,
  options: { allowFormalWrite?: boolean; db?: Database.Database } = {},
): {
  status: RepairAttemptStatus;
  addedOrderCount: number;
  addedProductCount: number;
  addedIdentifierCount: number;
  addedRelationCount: number;
  correctedSourceFieldCount: number;
  addedImageCount?: number;
  errorMessage?: string;
} {
  const db = options.db ?? getDb();
  const orderNos = [
    ...plan.missingOrders.map((order) => order.orderNumber),
    ...plan.missingProducts.map((product) => product.orderNumber),
    ...plan.correctableProducts.map((product) => product.orderNumber),
    ...plan.missingIdentifiers.map((identifier) => identifier.orderNumber),
  ];
  // Also lock orders already on the document so import cannot race the same 1688 id.
  const documentOrders = db
    .prepare(`SELECT order_no_original FROM orders WHERE document_id = ?`)
    .all(plan.pdfId) as Array<{ order_no_original: string }>;
  orderNos.push(...documentOrders.map((row) => row.order_no_original));

  try {
    return withOrderImportLocks(orderNos, 'repair', () =>
      executeRepairPlanUnlocked(plan, { ...options, db }),
    );
  } catch (err) {
    if (err instanceof OrderImportLockError) {
      return {
        status: 'failed',
        addedOrderCount: 0,
        addedProductCount: 0,
        addedIdentifierCount: 0,
        addedRelationCount: 0,
        correctedSourceFieldCount: 0,
        errorMessage: `ORDER_ALREADY_IMPORTED: 订单 ${err.orderNo} 正被其他导入／修复占用`,
      };
    }
    throw err;
  }
}

function executeRepairPlanUnlocked(
  plan: RepairPlan,
  options: { allowFormalWrite?: boolean; db?: Database.Database } = {},
): {
  status: RepairAttemptStatus;
  addedOrderCount: number;
  addedProductCount: number;
  addedIdentifierCount: number;
  addedRelationCount: number;
  correctedSourceFieldCount: number;
  addedImageCount?: number;
  errorMessage?: string;
} {
  const db = options.db ?? getDb();
  if (!options.allowFormalWrite) {
    return {
      status: 'formal_write_blocked',
      addedOrderCount: 0,
      addedProductCount: 0,
      addedIdentifierCount: 0,
      addedRelationCount: 0,
      correctedSourceFieldCount: 0,
      errorMessage: '正式资料修复写入尚未批准',
    };
  }
  if (plan.blockedReasons.length || plan.conflicts.length) {
    return {
      status: 'conflict',
      addedOrderCount: 0,
      addedProductCount: 0,
      addedIdentifierCount: 0,
      addedRelationCount: 0,
      correctedSourceFieldCount: 0,
      errorMessage: plan.blockedReasons.join('；') || plan.conflicts.join('；'),
    };
  }
  if (plan.repairability === 'parser_fix_required') {
    return {
      status: 'parser_fix_required',
      addedOrderCount: 0,
      addedProductCount: 0,
      addedIdentifierCount: 0,
      addedRelationCount: 0,
      correctedSourceFieldCount: 0,
      errorMessage: '系统解析规则仍需更新，重复读取不会产生改善。',
    };
  }
  if (plan.repairability === 'not_needed') {
    return {
      status: 'no_progress',
      addedOrderCount: 0,
      addedProductCount: 0,
      addedIdentifierCount: 0,
      addedRelationCount: 0,
      correctedSourceFieldCount: 0,
    };
  }
  if (!isExecutableRepairStatus(plan.repairability)) {
    return {
      status: 'conflict',
      addedOrderCount: 0,
      addedProductCount: 0,
      addedIdentifierCount: 0,
      addedRelationCount: 0,
      correctedSourceFieldCount: 0,
      errorMessage: `当前状态不可执行 Repair：${plan.repairability}`,
    };
  }

  let addedOrderCount = 0;
  let addedProductCount = 0;
  let addedIdentifierCount = 0;
  let addedRelationCount = 0;
  let correctedSourceFieldCount = 0;
  let addedImageCount = 0;
  let remaining = plan.expected.products + plan.expected.orders;
  const exchangeRate = getExchangeRate();
  const createdImageFiles: string[] = [];
  const assetStages: Array<ReturnType<typeof stageSourceImageAssets>> = [];

  try {
    db.transaction(() => {
      for (const order of plan.missingOrders) {
        const result = db
          .prepare(
            `INSERT INTO orders (document_id, order_no_original, order_no_normalized, ordered_at, shipped_at,
             original_total_rmb, domestic_freight_rmb, discount_rmb, exchange_rate_snapshot)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            plan.pdfId,
            order.orderNumber,
            normalizeOrderNo(order.orderNumber),
            order.orderedAt,
            order.shippedAt,
            order.originalTotalRmb,
            order.domesticFreightRmb,
            order.discountRmb,
            exchangeRate,
          );
        addedOrderCount += 1;
        addedRelationCount += 1;
        void result;
      }

      for (const product of plan.missingProducts) {
        let orderId = findOrderId(db, plan.pdfId, product.orderNumber);
        if (!orderId) {
          const existing = db
            .prepare(`SELECT id FROM orders WHERE order_no_normalized = ?`)
            .get(normalizeOrderNo(product.orderNumber)) as { id: number } | undefined;
          orderId = existing?.id;
        }
        if (!orderId) throw new Error(`缺少订单 ${redact(product.orderNumber)}，无法补齐商品`);

        const alreadyPresent = findOriginalImportProductEvidence(db, orderId).find(
          (row) => row.pdfItemIndex === product.pdfItemIndex,
        );
        if (alreadyPresent) continue;

        const unitCostMyr =
          product.unitPrice > 0 && exchangeRate > 0
            ? Math.round((product.unitPrice / exchangeRate) * 100) / 100
            : null;
        const insert = db.prepare(
          `INSERT INTO products
           (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
            original_quantity, original_unit_price_rmb, original_line_total_rmb,
            current_quantity, reference_unit_cost_myr, short_name_status, source_type)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'import')`,
        ).run(
          orderId,
          plan.pdfId,
          product.pdfItemIndex,
          product.originalName,
          product.originalColor,
          product.originalSpec,
          product.quantity,
          product.unitPrice,
          product.lineTotal,
          product.quantity,
          unitCostMyr,
        );
        persistProductSourceLogistics(db, {
          productId: Number(insert.lastInsertRowid), sourceDocumentId: plan.pdfId, orderId,
          productSequence: product.pdfItemIndex, logisticsSectionIndex: product.logisticsSectionIndex,
          sourceCarrier: product.sourceCarrier, sourceWaybill: product.sourceWaybill,
          sourceLogisticsNumber: product.sourceLogisticsNumber,
        });
        addedProductCount += 1;
        addedRelationCount += 1;
      }

      for (const identifier of plan.missingIdentifiers) {
        const orderId = findOrderId(db, plan.pdfId, identifier.orderNumber);
        if (!orderId) continue;
        const result = db
          .prepare(
            `INSERT OR IGNORE INTO order_identifiers (order_id, type, original_value, normalized_value)
             VALUES (?, ?, ?, ?)`,
          )
          .run(orderId, identifier.type, identifier.original, identifier.normalized);
        if (result.changes > 0) addedIdentifierCount += 1;
      }

      for (const product of plan.correctableProducts) {
        const productRow = db
          .prepare(`SELECT id, current_quantity, short_name FROM products WHERE document_id = ? AND pdf_item_index = ? AND active = 1`)
          .get(plan.pdfId, product.pdfItemIndex) as
          | { id: number; current_quantity: number; short_name: string }
          | undefined;
        if (!productRow) continue;
        if (productHasDownstream(db, productRow.id)) {
          throw new Error(`商品 index ${product.pdfItemIndex} 已有下游资料，中止修复`);
        }
        db.prepare(
          `UPDATE products
           SET original_name = ?, original_color = ?, original_spec = ?,
               original_quantity = ?, original_unit_price_rmb = ?, original_line_total_rmb = ?,
               updated_at = datetime('now')
           WHERE id = ?`,
        ).run(
          product.originalName,
          product.originalColor,
          product.originalSpec,
          product.quantity,
          product.unitPrice,
          product.lineTotal,
          productRow.id,
        );
        correctedSourceFieldCount += 1;
      }

      for (const diff of plan.sourceFactDifferences) {
        void diff;
      }

      for (const product of [...plan.missingProducts, ...plan.correctableProducts]) {
        const row = db.prepare(
          `SELECT id, order_id FROM products WHERE document_id = ? AND pdf_item_index = ? AND active = 1`,
        ).get(plan.pdfId, product.pdfItemIndex) as { id: number; order_id: number } | undefined;
        if (row) persistProductSourceLogistics(db, {
          productId: row.id, sourceDocumentId: plan.pdfId, orderId: row.order_id,
          productSequence: product.pdfItemIndex, logisticsSectionIndex: product.logisticsSectionIndex,
          sourceCarrier: product.sourceCarrier, sourceWaybill: product.sourceWaybill,
          sourceLogisticsNumber: product.sourceLogisticsNumber,
        });
      }

      const located = locateSourceImageAssets({
        documentId: plan.pdfId,
        folderName: plan.folderName,
        pdfSha256: plan.pdfFingerprint,
      });
      let sourceAssets: SourceImageAsset[] = located.assets;
      let source = located.source;
      if (located.source === 'verified_source_folder' && located.assets.length > 0) {
        const sequences = (
          db
            .prepare(
              `SELECT pdf_item_index FROM products
               WHERE document_id = ? AND active = 1 AND pdf_item_index > 0
                 AND source_type NOT IN ('bundle', 'split_parent')`,
            )
            .all(plan.pdfId) as Array<{ pdf_item_index: number }>
        ).map((row) => row.pdf_item_index);
        const stage = stageSourceImageAssets({
          documentId: plan.pdfId,
          pdfSha256: plan.pdfFingerprint,
          sourceSubfolder: plan.folderName,
          sourceAssets: located.assets,
          productSequences: sequences,
        });
        assetStages.push(stage);
        sourceAssets = stage.assets;
        source = 'manifest';
      }
      const imageResult = reconcileSourceDocumentImages({
        sourceDocumentId: plan.pdfId,
        sourceAssets,
        source,
        mode: 'repair',
        dryRun: false,
        db,
        createdFiles: createdImageFiles,
      });
      addedImageCount = imageResult.createdProductImageCount;

      const after = loadDocumentSnapshot(db, plan.pdfId);
      const afterImportIndexCount = after.orders.reduce(
        (count, order) => count + findOriginalImportProductEvidence(db, order.id).length,
        0,
      );
      remaining =
        Math.abs(plan.expected.products - afterImportIndexCount) +
        Math.abs(plan.expected.orders - after.orders.length);

      if (remaining === 0) {
        // Publish successful parse metadata in the same transaction as the verified
        // rows so repaired failed PDFs participate in completed-order protection.
        db.prepare(
          `UPDATE source_documents
           SET parser_version = ?, parse_status = 'success', parse_error = NULL, order_count = ?
           WHERE id = ?`,
        ).run(plan.parserVersion, after.orders.length, plan.pdfId);
      }
    }).immediate();
    assetStages.forEach((stage) => stage.commit());
    createdImageFiles.length = 0;
  } catch (err) {
    assetStages.forEach((stage) => stage.rollback());
    removeCreatedFiles(createdImageFiles);
    return {
      status: 'failed',
      addedOrderCount: 0,
      addedProductCount: 0,
      addedIdentifierCount: 0,
      addedRelationCount: 0,
      correctedSourceFieldCount: 0,
      addedImageCount: 0,
      errorMessage: err instanceof Error ? err.message : String(err),
    };
  }

  return {
    status: remaining === 0 ? 'repaired_verified' : 'improved_not_complete',
    addedOrderCount,
    addedProductCount,
    addedIdentifierCount,
    addedRelationCount,
    correctedSourceFieldCount,
    addedImageCount,
  };
}

export function createRepairBatch(
  importRunId: number | null,
  selectedItemCount: number,
  db: Database.Database = getDb(),
): number {
  const result = db
    .prepare(
      `INSERT INTO import_repair_batches (import_run_id, parser_version, selected_item_count)
       VALUES (?, ?, ?)`,
    )
    .run(importRunId, PARSER_VERSION, selectedItemCount);
  return Number(result.lastInsertRowid);
}

export function recordRepairAttempt(
  input: {
    importRunItemId?: number | null;
    repairBatchId: number;
    pdfId: number;
    pdfFingerprint: string;
    attemptNumber: number;
    status: RepairAttemptStatus;
    beforeSnapshot: unknown;
    repairPlan: RepairPlan;
    afterSnapshot: unknown;
    addedOrderCount: number;
    addedProductCount: number;
    addedIdentifierCount: number;
    addedRelationCount: number;
    correctedSourceFieldCount: number;
    remainingIssueCount: number;
    stoppedReason?: string;
    errorMessage?: string;
  },
  db: Database.Database = getDb(),
): number {
  const result = db
    .prepare(
      `INSERT INTO import_repair_attempts (
         import_run_item_id, repair_batch_id, pdf_id, pdf_fingerprint, parser_version, attempt_number,
         finished_at, status, before_snapshot_json, repair_plan_json, after_snapshot_json,
         added_order_count, added_product_count, added_identifier_count, added_relation_count,
         corrected_source_field_count, remaining_issue_count, stopped_reason, error_message
       ) VALUES (?, ?, ?, ?, ?, ?, datetime('now'), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.importRunItemId ?? null,
      input.repairBatchId,
      input.pdfId,
      input.pdfFingerprint,
      input.repairPlan.parserVersion,
      input.attemptNumber,
      input.status,
      JSON.stringify(input.beforeSnapshot),
      JSON.stringify(input.repairPlan),
      JSON.stringify(input.afterSnapshot),
      input.addedOrderCount,
      input.addedProductCount,
      input.addedIdentifierCount,
      input.addedRelationCount,
      input.correctedSourceFieldCount,
      input.remainingIssueCount,
      input.stoppedReason ?? null,
      input.errorMessage ?? null,
    );
  return Number(result.lastInsertRowid);
}

export async function repairDocumentWithRetry(
  documentId: number,
  options: {
    allowFormalWrite?: boolean;
    repairBatchId: number;
    importRunItemId?: number | null;
    maxTransientRetries?: number;
    db?: Database.Database;
  },
): Promise<{
  status: RepairAttemptStatus;
  plan: RepairPlan;
  attemptNumber: number;
  addedProductCount?: number;
  addedImageCount?: number;
  errorMessage?: string;
}> {
  const db = options.db ?? getDb();
  const maxRetries = options.maxTransientRetries ?? 3;
  let attemptNumber = 0;
  let lastError = '';

  while (attemptNumber < maxRetries) {
    attemptNumber += 1;
    const before = loadDocumentSnapshot(db, documentId);
    const recheck = await recheckSourceDocument(documentId, db);
    const plan = recheck.plan;

    if (plan.repairability === 'parser_fix_required') {
      recordRepairAttempt(
        {
          importRunItemId: options.importRunItemId,
          repairBatchId: options.repairBatchId,
          pdfId: documentId,
          pdfFingerprint: plan.pdfFingerprint,
          attemptNumber,
          status: 'parser_fix_required',
          beforeSnapshot: before,
          repairPlan: plan,
          afterSnapshot: before,
          addedOrderCount: 0,
          addedProductCount: 0,
          addedIdentifierCount: 0,
          addedRelationCount: 0,
          correctedSourceFieldCount: 0,
          remainingIssueCount: plan.expected.products,
          stoppedReason: 'parser_fix_required',
          errorMessage: '系统解析规则仍需更新，重复读取不会产生改善。',
        },
        db,
      );
      return { status: 'parser_fix_required', plan, attemptNumber };
    }

    try {
      const result = executeRepairPlan(plan, {
        allowFormalWrite: options.allowFormalWrite,
        db,
      });
      const after = loadDocumentSnapshot(db, documentId);
      recordRepairAttempt(
        {
          importRunItemId: options.importRunItemId,
          repairBatchId: options.repairBatchId,
          pdfId: documentId,
          pdfFingerprint: plan.pdfFingerprint,
          attemptNumber,
          status: result.status,
          beforeSnapshot: before,
          repairPlan: plan,
          afterSnapshot: after,
          addedOrderCount: result.addedOrderCount,
          addedProductCount: result.addedProductCount,
          addedIdentifierCount: result.addedIdentifierCount,
          addedRelationCount: result.addedRelationCount,
          correctedSourceFieldCount: result.correctedSourceFieldCount,
          remainingIssueCount: Math.max(0, plan.expected.products - after.products.length),
          stoppedReason: result.status,
          errorMessage: result.errorMessage,
        },
        db,
      );
      if (result.status === 'failed' && /busy|locked|EPERM|EBUSY/i.test(result.errorMessage ?? '')) {
        lastError = result.errorMessage ?? 'transient';
        continue;
      }
      return {
        status: result.status,
        plan,
        attemptNumber,
        addedProductCount: result.addedProductCount,
        addedImageCount: result.addedImageCount ?? 0,
        errorMessage: result.errorMessage,
      };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      if (!/busy|locked|EPERM|EBUSY/i.test(lastError)) {
        recordRepairAttempt(
          {
            importRunItemId: options.importRunItemId,
            repairBatchId: options.repairBatchId,
            pdfId: documentId,
            pdfFingerprint: plan.pdfFingerprint,
            attemptNumber,
            status: 'failed',
            beforeSnapshot: before,
            repairPlan: plan,
            afterSnapshot: before,
            addedOrderCount: 0,
            addedProductCount: 0,
            addedIdentifierCount: 0,
            addedRelationCount: 0,
            correctedSourceFieldCount: 0,
            remainingIssueCount: plan.expected.products,
            stoppedReason: 'failed',
            errorMessage: lastError,
          },
          db,
        );
        return { status: 'failed', plan, attemptNumber, errorMessage: lastError };
      }
    }
  }

  return {
    status: 'failed',
    plan: {
      pdfId: documentId,
      pdfFingerprint: '',
      parserVersion: PARSER_VERSION,
      folderName: '',
      expected: { orders: 0, products: 0, trackingNumbers: 0 },
      existing: { orders: 0, products: 0, trackingNumbers: 0 },
      missingOrders: [],
      missingProducts: [],
      missingIdentifiers: [],
      missingRelations: [],
      correctableProducts: [],
      sourceFactDifferences: [],
      blockedReasons: [lastError || 'transient retries exhausted'],
      conflicts: [],
      repairability: 'transient_repairable',
      warnings: [],
      missingProductCount: 0,
      safeMissingImageCount: 0,
      ambiguousImageCount: 0,
      unavailableSourceImageCount: 0,
      brokenImageRelationCount: 0,
      productRepairs: [],
      imageRepairs: [],
      imageStatus: 'unknown',
      imageSource: 'unknown',
    },
    attemptNumber,
    errorMessage: lastError,
  };
}

export { PARSER_VERSION };
