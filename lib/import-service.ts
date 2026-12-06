import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { getDb, getExchangeRate } from './db';
import { calculateNetProductUnitCostMyr, roundStoredProductUnitCostMyr } from './net-product-cost';
import { PDF_DIR, relativeDataPath } from './paths';
import { parsePdfBuffer, type ParsedDocument } from './pdf-parser';
import { normalizeOrderNo } from './tracking';
import { persistProductSourceLogistics } from './product-source-logistics';
import { logger } from './logger';
import {
  auditImportResult,
  recordImportRunItem,
  refreshImportRunSummary,
  type ImportOutcomeStatus,
} from './import-audit';
import {
  classifyOrderImportCompletion,
  formatCompletedOrderSkipMessage,
  type OrderImportCompletionFact,
} from './order-import-completion';
import { OrderImportLockError, withOrderImportLocksAsync } from './order-import-lock';
import {
  locateSourceImageAssets,
  planSourceImageMapping,
  reconcileSourceDocumentImages,
  removeCreatedFiles,
  safeUploadBasename,
  sha256,
  stageSourceImageAssets,
  type SourceImageAsset,
} from './source-image-reconciliation';

export { planImageMapping, safeUploadBasename } from './source-image-reconciliation';
export type { ImageMappingPlan } from './source-image-reconciliation';

function passesFormalCompletenessGate(parsed: ParsedDocument): boolean {
  return parsed.parseStatus === 'success' && parsed.orders.every(
    (order) => !order.coverage || order.coverage.status === 'complete',
  );
}

export interface SubfolderImportInput {
  subfolderName: string;
  pdfBuffer: Buffer;
  pdfFilename: string;
  images: Array<{ filename: string; buffer: Buffer }>;
  batchId?: number;
  importRunId?: number;
}

export interface SubfolderImportResult {
  success: boolean;
  subfolderName: string;
  error?: string;
  duplicatePdf?: boolean;
  duplicateOrders?: string[];
  skippedCompletedOrders?: string[];
  skippedOrderMessages?: string[];
  documentId?: number;
  orderCount?: number;
  productCount?: number;
  imageMapped?: number;
  imageMissing?: number;
  imageNumericMapped?: number;
  imageSingleNonNumericMapped?: number;
  imageUnmappedNonNumeric?: number;
  imageMultiCandidate?: number;
  warnings?: string[];
  outcomeStatus?: ImportOutcomeStatus;
  reasonCode?: string;
  warningMessages?: string[];
  existingPdfId?: number;
}

/** @deprecated Use planImageMapping — kept for existing unit tests */
export function mapImages(images: Array<{ filename: string; buffer: Buffer }>, productCount: number) {
  return planSourceImageMapping(
    images,
    Array.from({ length: Math.max(0, productCount) }, (_, index) => index + 1),
  ).mapped;
}

function buildStoredPdfPath(pdfHash: string, pdfFilename: string): string {
  const safeName = safeUploadBasename(pdfFilename, 'upload.pdf');
  return path.join(PDF_DIR, `${pdfHash.slice(0, 16)}_${safeName}`);
}

type AssetStage = ReturnType<typeof stageSourceImageAssets>;

function reconcileUploadedImagesForDocument(
  db: Database.Database,
  documentId: number,
  pdfHash: string,
  subfolderName: string,
  images: Array<{ filename: string; buffer: Buffer }>,
  createdFiles: string[],
  assetStages: AssetStage[],
): {
  imageMapped: number;
  imageMissing: number;
  imageNumericMapped: number;
  imageSingleNonNumericMapped: number;
  imageUnmappedNonNumeric: number;
  imageMultiCandidate: number;
  warnings: string[];
} {
  const products = db
    .prepare(
      `SELECT pdf_item_index FROM products
       WHERE document_id = ? AND active = 1 AND pdf_item_index > 0
         AND source_type NOT IN ('bundle', 'split_parent')
       ORDER BY pdf_item_index`,
    )
    .all(documentId) as Array<{ pdf_item_index: number }>;
  const sequences = products.map((product) => product.pdf_item_index);

  let source: 'manifest' | 'verified_source_folder' | 'unavailable';
  let assets: SourceImageAsset[];
  let locationWarnings: string[] = [];
  if (images.length > 0) {
    const stage = stageSourceImageAssets({
      documentId,
      pdfSha256: pdfHash,
      sourceSubfolder: subfolderName,
      sourceAssets: images,
      productSequences: sequences,
    });
    assetStages.push(stage);
    source = 'manifest';
    assets = stage.assets;
  } else {
    const located = locateSourceImageAssets({ documentId, folderName: subfolderName, pdfSha256: pdfHash });
    source = located.source;
    assets = located.assets;
    locationWarnings = located.warnings;
  }

  const mapping = planSourceImageMapping(assets, sequences);
  const originalMapping = images.length > 0 ? planSourceImageMapping(images, sequences) : mapping;
  const originalReasonBySequence = new Map(
    [...originalMapping.mapped].map(([sequence, asset]) => [sequence, asset.mappingReason]),
  );
  const result = reconcileSourceDocumentImages({
    sourceDocumentId: documentId,
    sourceAssets: assets,
    source,
    mode: 'import',
    dryRun: false,
    db,
    createdFiles,
  });

  return {
    imageMapped: result.createdProductImageCount,
    imageMissing: result.missingSourceImageCount,
    imageNumericMapped: result.bindings.filter(
      (binding) => originalReasonBySequence.get(binding.productSequence) === 'numeric_exact',
    ).length,
    imageSingleNonNumericMapped: result.bindings.filter(
      (binding) => originalReasonBySequence.get(binding.productSequence) === 'single_product_unique_image',
    ).length,
    imageUnmappedNonNumeric: originalMapping.unmappedNonNumeric.length,
    imageMultiCandidate: originalMapping.multiCandidateCount,
    warnings: [...locationWarnings, ...result.warnings],
  };
}

function recordSkipResult(input: {
  importRunId?: number;
  subfolderName: string;
  pdfName: string;
  pdfHash: string;
  sourceImageCount: number;
  parsed: ParsedDocument;
  existingDocumentId?: number;
  duplicatePdf?: boolean;
  facts: OrderImportCompletionFact[];
  outcomeStatus: ImportOutcomeStatus;
  reasonCode: string;
  error?: string;
  db: ReturnType<typeof getDb>;
}): SubfolderImportResult {
  const skippedCompleted = input.facts.filter((fact) => fact.state === 'IMPORT_COMPLETED');
  const messages = skippedCompleted.map(formatCompletedOrderSkipMessage);
  const reviewFacts = input.facts.filter(
    (fact) => fact.state === 'IMPORT_PARTIAL' || fact.state === 'UNKNOWN',
  );
  for (const fact of reviewFacts) {
    if (fact.state === 'IMPORT_PARTIAL') {
      messages.push(
        `订单 ${fact.normalizedOrderNo} 为不完整历史导入，请使用重新核对／一键修复，普通导入不会重复创建商品。`,
      );
    } else {
      messages.push(`订单 ${fact.normalizedOrderNo} 导入状态需人工检查，已阻断普通导入。`);
    }
  }
  if (messages.length === 0 && input.error) messages.push(input.error);

  const audit: ReturnType<typeof auditImportResult> = {
    outcomeStatus: input.outcomeStatus,
    reasonCode: input.reasonCode,
    parsedOrderCount: input.parsed.orderCount,
    parsedProductCount: input.parsed.orders.reduce((sum, order) => sum + order.items.length, 0),
    importedProductCount: 0,
    assignedImageCount: 0,
    unassignedImageCount: 0,
    warningCodes: [],
    warningMessages: messages,
    existingPdfId: input.existingDocumentId,
    errorMessage: input.error,
  };
  recordImportRunItem(
    input.importRunId,
    {
      subfolderName: input.subfolderName,
      pdfName: input.pdfName,
      pdfFingerprint: input.pdfHash,
      sourcePdfCount: 1,
      sourceImageCount: input.sourceImageCount,
      parsed: input.parsed,
      existingDocumentId: input.existingDocumentId,
      duplicatePdf: input.duplicatePdf,
      warnings: messages,
      error: input.error,
    },
    audit,
    input.db,
  );
  if (input.importRunId) refreshImportRunSummary(input.importRunId, input.db);

  return {
    success: input.outcomeStatus === 'already_imported_skip' || input.outcomeStatus === 'duplicate_verified',
    subfolderName: input.subfolderName,
    duplicatePdf: input.duplicatePdf,
    existingPdfId: input.existingDocumentId,
    documentId: input.existingDocumentId,
    outcomeStatus: input.outcomeStatus,
    reasonCode: input.reasonCode,
    warningMessages: messages,
    warnings: messages,
    skippedCompletedOrders: skippedCompleted.map((fact) => fact.normalizedOrderNo),
    skippedOrderMessages: messages,
    orderCount: 0,
    productCount: 0,
    imageMapped: 0,
    imageMissing: 0,
    error: input.error,
  };
}

export async function importSubfolderAsync(input: SubfolderImportInput): Promise<SubfolderImportResult> {
  const db = getDb();
  const pdfHash = sha256(input.pdfBuffer);
  const pdfName = safeUploadBasename(input.pdfFilename, 'upload.pdf');

  // Parse before any business writes so order numbers can be classified.
  const parsed = await parsePdfBuffer(input.pdfBuffer);
  const orderNos = parsed.orders.map((order) => String(order.orderNo));

  try {
    return await withOrderImportLocksAsync(orderNos, 'import', async () => {
      const existingDoc = db
        .prepare(`SELECT id, imported_at, order_count, parse_status FROM source_documents WHERE sha256 = ?`)
        .get(pdfHash) as
        | { id: number; imported_at: string; order_count: number; parse_status: string }
        | undefined;

      if (!passesFormalCompletenessGate(parsed)) {
        const integrityError = parsed.parseError ?? 'PDF 商品行完整性 Gate 未通过';
        if (existingDoc) {
          const audit = auditImportResult({
            subfolderName: input.subfolderName,
            pdfName,
            pdfFingerprint: pdfHash,
            sourcePdfCount: 1,
            sourceImageCount: input.images.length,
            existingDocumentId: existingDoc.id,
            duplicatePdf: true,
            parsed,
            error: integrityError,
          }, db);
          recordImportRunItem(input.importRunId, {
            subfolderName: input.subfolderName,
            pdfName,
            pdfFingerprint: pdfHash,
            sourcePdfCount: 1,
            sourceImageCount: input.images.length,
            existingDocumentId: existingDoc.id,
            duplicatePdf: true,
            parsed,
            error: integrityError,
          }, audit, db);
          if (input.importRunId) refreshImportRunSummary(input.importRunId, db);
          return {
            success: false,
            subfolderName: input.subfolderName,
            duplicatePdf: true,
            existingPdfId: existingDoc.id,
            outcomeStatus: audit.outcomeStatus,
            reasonCode: audit.reasonCode,
            error: audit.errorMessage,
          };
        }

        const createdFiles: string[] = [];
        const assetStages: AssetStage[] = [];
        try {
          db.transaction(() => {
            const pdfPath = buildStoredPdfPath(pdfHash, input.pdfFilename);
            fs.writeFileSync(pdfPath, input.pdfBuffer);
            createdFiles.push(pdfPath);
            const result = db.prepare(
              `INSERT INTO source_documents (original_filename, stored_path, sha256, source_subfolder, parse_status, parse_error, import_batch_id, parser_version)
               VALUES (?, ?, ?, ?, 'parse_failed', ?, ?, ?)`,
            ).run(
              safeUploadBasename(input.pdfFilename, 'upload.pdf'),
              relativeDataPath(pdfPath),
              pdfHash,
              input.subfolderName,
              integrityError,
              input.batchId ?? null,
              parsed.parserVersion,
            );
            if (input.images.length > 0) {
              assetStages.push(
                stageSourceImageAssets({
                  documentId: Number(result.lastInsertRowid),
                  pdfSha256: pdfHash,
                  sourceSubfolder: input.subfolderName,
                  sourceAssets: input.images,
                  productSequences: [],
                }),
              );
            }
          })();
          assetStages.forEach((stage) => stage.commit());
          createdFiles.length = 0;
        } catch (error) {
          assetStages.forEach((stage) => stage.rollback());
          removeCreatedFiles(createdFiles);
          throw error;
        }

        const audit = auditImportResult({
          subfolderName: input.subfolderName,
          pdfName,
          pdfFingerprint: pdfHash,
          sourcePdfCount: 1,
          sourceImageCount: input.images.length,
          parsed,
          error: integrityError,
        }, db);
        recordImportRunItem(input.importRunId, {
          subfolderName: input.subfolderName,
          pdfName,
          pdfFingerprint: pdfHash,
          sourcePdfCount: 1,
          sourceImageCount: input.images.length,
          parsed,
          error: integrityError,
        }, audit, db);
        if (input.importRunId) refreshImportRunSummary(input.importRunId, db);
        return {
          success: false,
          subfolderName: input.subfolderName,
          error: integrityError,
          outcomeStatus: audit.outcomeStatus,
          reasonCode: audit.reasonCode,
          warningMessages: audit.warningMessages,
        };
      }

      const facts = orderNos.map((orderNo) => classifyOrderImportCompletion(orderNo, db));
      const completedFacts = facts.filter((fact) => fact.state === 'IMPORT_COMPLETED');
      const blockedReviewFacts = facts.filter(
        (fact) => fact.state === 'IMPORT_PARTIAL' || fact.state === 'UNKNOWN',
      );
      const eligibleOrderNos = new Set(
        facts
          .filter((fact) => fact.state === 'NOT_FOUND' || fact.state === 'IMPORT_FAILED')
          .map((fact) => fact.normalizedOrderNo),
      );

      // Same or different PDF: completed orders never enter write paths.
      if (facts.length > 0 && completedFacts.length === facts.length) {
        return recordSkipResult({
          importRunId: input.importRunId,
          subfolderName: input.subfolderName,
          pdfName,
          pdfHash,
          sourceImageCount: input.images.length,
          parsed,
          existingDocumentId: existingDoc?.id ?? completedFacts[0]?.documentId ?? undefined,
          duplicatePdf: !!existingDoc,
          facts,
          outcomeStatus: 'already_imported_skip',
          reasonCode: existingDoc
            ? 'ORDER_ALREADY_IMPORTED_SKIP'
            : 'ORDER_ALREADY_IMPORTED_SOURCE_CHANGED',
          db,
        });
      }

      if (eligibleOrderNos.size === 0 && blockedReviewFacts.length > 0) {
        const hasUnknown = blockedReviewFacts.some((fact) => fact.state === 'UNKNOWN');
        return recordSkipResult({
          importRunId: input.importRunId,
          subfolderName: input.subfolderName,
          pdfName,
          pdfHash,
          sourceImageCount: input.images.length,
          parsed,
          existingDocumentId: existingDoc?.id ?? blockedReviewFacts[0]?.documentId ?? undefined,
          duplicatePdf: !!existingDoc,
          facts,
          outcomeStatus: hasUnknown ? 'duplicate_conflict' : 'duplicate_partial',
          reasonCode: hasUnknown
            ? 'ORDER_IMPORT_STATE_REQUIRES_REVIEW'
            : 'ORDER_IMPORT_PARTIAL_USE_REPAIR',
          error: hasUnknown
            ? '订单导入状态需人工检查，已阻断普通导入'
            : '历史导入不完整，请使用重新核对／一键修复；普通导入不会重复创建商品',
          db,
        });
      }

      // Same PDF fingerprint already stored as a successful document: never rewrite via standard import.
      // parse_failed / pending documents may still be completed by a later successful parse of the same bytes.
      if (existingDoc && existingDoc.parse_status === 'success') {
        const allCompleted = facts.length > 0 && completedFacts.length === facts.length;
        return recordSkipResult({
          importRunId: input.importRunId,
          subfolderName: input.subfolderName,
          pdfName,
          pdfHash,
          sourceImageCount: input.images.length,
          parsed,
          existingDocumentId: existingDoc.id,
          duplicatePdf: true,
          facts,
          outcomeStatus: allCompleted
            ? 'already_imported_skip'
            : blockedReviewFacts.some((fact) => fact.state === 'UNKNOWN')
              ? 'duplicate_conflict'
              : blockedReviewFacts.length
                ? 'duplicate_partial'
                : 'already_imported_skip',
          reasonCode: allCompleted
            ? 'ORDER_ALREADY_IMPORTED_SKIP'
            : blockedReviewFacts.some((fact) => fact.state === 'UNKNOWN')
              ? 'ORDER_IMPORT_STATE_REQUIRES_REVIEW'
              : blockedReviewFacts.length
                ? 'ORDER_IMPORT_PARTIAL_USE_REPAIR'
                : 'ORDER_ALREADY_IMPORTED_SKIP',
          error: allCompleted
            ? undefined
            : blockedReviewFacts.some((fact) => fact.state === 'UNKNOWN')
              ? '订单导入状态需人工检查，已阻断普通导入'
              : blockedReviewFacts.length
                ? '历史导入不完整，请使用重新核对／一键修复；普通导入不会重复创建商品'
                : undefined,
          db,
        });
      }

      if (existingDoc && existingDoc.parse_status !== 'success') {
        // Same bytes previously failed the gate. Repair/recheck owns recovery for this fingerprint;
        // standard import must not insert a second source_documents row (sha256 UNIQUE).
        return recordSkipResult({
          importRunId: input.importRunId,
          subfolderName: input.subfolderName,
          pdfName,
          pdfHash,
          sourceImageCount: input.images.length,
          parsed,
          existingDocumentId: existingDoc.id,
          duplicatePdf: true,
          facts,
          outcomeStatus: 'duplicate_partial',
          reasonCode: 'ORDER_IMPORT_PARTIAL_USE_REPAIR',
          error: '此 PDF 曾导入失败或不完整，请使用重新核对／一键修复；普通导入不会重复写入',
          db,
        });
      }

      const exchangeRate = getExchangeRate();
      const duplicateOrders: string[] = [];
      const skippedCompletedOrders: string[] = [];
      const skippedOrderMessages: string[] = [];
      const createdFiles: string[] = [];
      const assetStages: AssetStage[] = [];
      let wroteProductCount = 0;
      let wroteOrderCount = 0;

      try {
        const imported = db.transaction(() => {
          // Re-check under write lock: concurrent import may have completed the same order.
          const liveFacts = orderNos.map((orderNo) => classifyOrderImportCompletion(orderNo, db));
          const liveEligible = new Set(
            liveFacts
              .filter((fact) => fact.state === 'NOT_FOUND' || fact.state === 'IMPORT_FAILED')
              .map((fact) => fact.normalizedOrderNo),
          );
          for (const fact of liveFacts) {
            if (fact.state === 'IMPORT_COMPLETED') {
              skippedCompletedOrders.push(fact.normalizedOrderNo);
              skippedOrderMessages.push(formatCompletedOrderSkipMessage(fact));
            } else if (fact.state === 'IMPORT_PARTIAL' || fact.state === 'UNKNOWN') {
              skippedCompletedOrders.push(fact.normalizedOrderNo);
              skippedOrderMessages.push(
                fact.state === 'IMPORT_PARTIAL'
                  ? `订单 ${fact.normalizedOrderNo} 为不完整历史导入，已跳过普通写入。`
                  : `订单 ${fact.normalizedOrderNo} 导入状态需人工检查，已跳过普通写入。`,
              );
            }
          }

          if (liveEligible.size === 0) {
            return { documentId: null as number | null, imageSummary: null, abortedNoEligible: true as const };
          }

          const pdfPath = buildStoredPdfPath(pdfHash, input.pdfFilename);
          fs.writeFileSync(pdfPath, input.pdfBuffer);
          createdFiles.push(pdfPath);

          const eligibleOrders = parsed.orders.filter((order) =>
            liveEligible.has(normalizeOrderNo(order.orderNo)),
          );
          const eligibleProductCount = eligibleOrders.reduce((sum, order) => sum + order.items.length, 0);

          const docResult = db
            .prepare(
              `INSERT INTO source_documents
             (original_filename, stored_path, sha256, source_subfolder, parse_status, order_count, total_rmb,
              order_date_min, order_date_max, shipment_date_min, shipment_date_max, import_batch_id, parser_version)
             VALUES (?, ?, ?, ?, 'success', ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              safeUploadBasename(input.pdfFilename, 'upload.pdf'),
              relativeDataPath(pdfPath),
              pdfHash,
              input.subfolderName,
              eligibleOrders.length,
              eligibleOrders.reduce((sum, order) => sum + order.originalTotalRmb, 0),
              parsed.orderDateMin,
              parsed.orderDateMax,
              parsed.shipmentDateMin,
              parsed.shipmentDateMax,
              input.batchId ?? null,
              parsed.parserVersion,
            );

          const documentId = Number(docResult.lastInsertRowid);

          for (const order of parsed.orders) {
            const normOrderNo = normalizeOrderNo(order.orderNo);
            const live = classifyOrderImportCompletion(order.orderNo, db);
            if (live.state === 'IMPORT_COMPLETED') {
              duplicateOrders.push(order.orderNo);
              continue;
            }
            if (live.state === 'IMPORT_PARTIAL' || live.state === 'UNKNOWN') {
              duplicateOrders.push(order.orderNo);
              continue;
            }
            if (live.state !== 'NOT_FOUND' && live.state !== 'IMPORT_FAILED') {
              duplicateOrders.push(order.orderNo);
              continue;
            }

            // IMPORT_FAILED may still have an order row without products — reuse that row if present.
            let orderId: number | undefined = live.orderId ?? undefined;
            if (!orderId) {
              const existingOrder = db
                .prepare(`SELECT id FROM orders WHERE order_no_normalized = ?`)
                .get(normOrderNo) as { id: number } | undefined;
              if (existingOrder) {
                // Lost the race with another writer — treat as already imported / blocked.
                duplicateOrders.push(order.orderNo);
                continue;
              }
              const orderResult = db
                .prepare(
                  `INSERT INTO orders (document_id, order_no_original, order_no_normalized, ordered_at, shipped_at,
                 original_total_rmb, domestic_freight_rmb, discount_rmb, exchange_rate_snapshot)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                )
                .run(
                  documentId,
                  order.orderNo,
                  normOrderNo,
                  order.orderedAt,
                  order.shippedAt,
                  order.originalTotalRmb,
                  order.domesticFreightRmb,
                  order.discountRmb,
                  exchangeRate,
                );
              orderId = Number(orderResult.lastInsertRowid);
              wroteOrderCount += 1;
            }

            for (const id of order.identifiers) {
              db.prepare(
                `INSERT OR IGNORE INTO order_identifiers (order_id, type, original_value, normalized_value) VALUES (?, ?, ?, ?)`,
              ).run(orderId, id.type, id.original, id.normalized);
            }

            for (const item of order.items) {
              const existingProduct = db
                .prepare(
                  `SELECT id FROM products
                   WHERE order_id = ? AND pdf_item_index = ? AND source_type = 'import'`,
                )
                .get(orderId, item.pdfItemIndex) as { id: number } | undefined;
              if (existingProduct) continue;

              const unitCostMyr =
                item.originalQuantity > 0 && exchangeRate > 0
                  ? roundStoredProductUnitCostMyr(
                      calculateNetProductUnitCostMyr({
                        lineAmountRmb: item.originalLineTotalRmb,
                        purchaseQuantity: item.originalQuantity,
                        cnyPerMyr: exchangeRate,
                      }),
                    )
                  : null;

              const productResult = db
                .prepare(
                  `INSERT INTO products
                 (order_id, document_id, pdf_item_index, original_name, original_color, original_spec,
                  original_quantity, original_unit_price_rmb, original_line_total_rmb,
                  current_quantity, reference_unit_cost_myr, short_name_status, source_type)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'import')`,
                )
                .run(
                  orderId,
                  documentId,
                  item.pdfItemIndex,
                  item.originalName,
                  item.originalColor,
                  item.originalSpec,
                  item.originalQuantity,
                  item.originalUnitPriceRmb,
                  item.originalLineTotalRmb,
                  item.originalQuantity,
                  unitCostMyr,
                );

              persistProductSourceLogistics(db, {
                productId: Number(productResult.lastInsertRowid),
                sourceDocumentId: documentId,
                orderId,
                productSequence: item.pdfItemIndex,
                logisticsSectionIndex: item.logisticsSectionIndex,
                sourceCarrier: item.sourceCarrier,
                sourceWaybill: item.sourceWaybill,
                sourceLogisticsNumber: item.sourceLogisticsNumber,
              });
              wroteProductCount += 1;
            }
          }

          void eligibleProductCount;
          const imageSummary = reconcileUploadedImagesForDocument(
            db,
            documentId,
            pdfHash,
            input.subfolderName,
            input.images,
            createdFiles,
            assetStages,
          );
          return { documentId, imageSummary, abortedNoEligible: false as const };
        }).immediate();

        if (imported.abortedNoEligible || imported.documentId == null || !imported.imageSummary) {
          assetStages.forEach((stage) => stage.rollback());
          removeCreatedFiles(createdFiles);
          const liveFacts = orderNos.map((orderNo) => classifyOrderImportCompletion(orderNo, db));
          const allCompleted = liveFacts.every((fact) => fact.state === 'IMPORT_COMPLETED');
          return recordSkipResult({
            importRunId: input.importRunId,
            subfolderName: input.subfolderName,
            pdfName,
            pdfHash,
            sourceImageCount: input.images.length,
            parsed,
            facts: liveFacts,
            outcomeStatus: allCompleted ? 'already_imported_skip' : 'duplicate_conflict',
            reasonCode: allCompleted ? 'ORDER_ALREADY_IMPORTED' : 'ORDER_IMPORT_STATE_REQUIRES_REVIEW',
            db,
          });
        }

        assetStages.forEach((stage) => stage.commit());
        createdFiles.length = 0;

        const { documentId, imageSummary: summary } = imported;
        const importWarnings = [
          ...(parsed.orders.flatMap((o) => o.warnings) ?? []),
          ...summary.warnings,
          ...skippedOrderMessages,
        ];
        const audit = auditImportResult(
          {
            subfolderName: input.subfolderName,
            pdfName,
            pdfFingerprint: pdfHash,
            sourcePdfCount: 1,
            sourceImageCount: input.images.length,
            parsed,
            documentId,
            ...summary,
            warnings: importWarnings,
          },
          db,
        );
        recordImportRunItem(
          input.importRunId,
          {
            subfolderName: input.subfolderName,
            pdfName,
            pdfFingerprint: pdfHash,
            sourcePdfCount: 1,
            sourceImageCount: input.images.length,
            parsed,
            documentId,
            ...summary,
            warnings: importWarnings,
          },
          audit,
          db,
        );
        if (input.importRunId) refreshImportRunSummary(input.importRunId, db);
        logger.info('Subfolder import completed', {
          subfolder: input.subfolderName,
          documentId,
          wroteOrderCount,
          wroteProductCount,
          skippedCompletedOrders,
        });

        return {
          success: true,
          subfolderName: input.subfolderName,
          documentId,
          outcomeStatus: audit.outcomeStatus,
          reasonCode: audit.reasonCode,
          warningMessages: audit.warningMessages,
          orderCount: wroteOrderCount,
          productCount: wroteProductCount,
          ...summary,
          duplicateOrders: duplicateOrders.length ? duplicateOrders : undefined,
          skippedCompletedOrders: skippedCompletedOrders.length ? skippedCompletedOrders : undefined,
          skippedOrderMessages: skippedOrderMessages.length ? skippedOrderMessages : undefined,
          warnings: importWarnings,
        };
      } catch (err) {
        assetStages.forEach((stage) => stage.rollback());
        removeCreatedFiles(createdFiles);
        logger.error('Subfolder import failed', { subfolder: input.subfolderName, err });
        throw err;
      }
    });
  } catch (err) {
    if (err instanceof OrderImportLockError) {
      return {
        success: false,
        subfolderName: input.subfolderName,
        outcomeStatus: 'already_imported_skip',
        reasonCode: 'ORDER_ALREADY_IMPORTED',
        error: `订单 ${err.orderNo} 正在被其他导入／修复处理，本次写入 0 行`,
        orderCount: 0,
        productCount: 0,
        imageMapped: 0,
        warnings: [`订单 ${err.orderNo} 正在处理中，已跳过`],
      };
    }
    throw err;
  }
}
