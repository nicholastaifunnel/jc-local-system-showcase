import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { getDb } from '@/lib/db';
import { resolveDataPath } from '@/lib/paths';
import type { ParsedDocument } from '@/lib/pdf-parser';

export type ImportOutcomeStatus =
  | 'imported_new'
  | 'duplicate_verified'
  | 'already_imported_skip'
  | 'imported_with_warnings'
  | 'duplicate_partial'
  | 'duplicate_conflict'
  | 'failed'
  | 'skipped_invalid';

export interface ImportAuditInput {
  subfolderName: string;
  pdfName: string;
  pdfFingerprint: string;
  sourcePdfCount: number;
  sourceImageCount: number;
  parsed?: ParsedDocument;
  existingDocumentId?: number;
  documentId?: number;
  duplicatePdf?: boolean;
  imageMapped?: number;
  imageMissing?: number;
  imageUnmappedNonNumeric?: number;
  imageMultiCandidate?: number;
  warnings?: string[];
  error?: string;
}

export interface ImportAuditResult {
  outcomeStatus: ImportOutcomeStatus;
  reasonCode: string;
  parsedOrderCount: number;
  parsedProductCount: number;
  importedProductCount: number;
  assignedImageCount: number;
  unassignedImageCount: number;
  warningCodes: string[];
  warningMessages: string[];
  existingPdfId?: number;
  errorMessage?: string;
}

export interface ImportDiagnostic {
  code: string;
  severity: 'info' | 'warning';
  blocking: boolean;
  userActionRequired: boolean;
}

/** Audit-only diagnostics do not require an import or repair action. */
export function classifyImportDiagnostic(code: string): ImportDiagnostic {
  if (code.startsWith('logistics_lineage_incomplete:') || code.startsWith('discount_')) {
    return { code, severity: 'info', blocking: false, userActionRequired: false };
  }
  return { code, severity: 'warning', blocking: true, userActionRequired: true };
}

export function explainTechnicalImportDiagnostic(code: string): string {
  return code.startsWith('logistics_lineage_incomplete:')
    ? '部分商品未细分物流区块，不影响整份PDF匹配。'
    : code;
}

interface DbProductFact {
  pdf_item_index: number;
  original_name: string;
  original_color: string;
  original_spec: string;
  original_quantity: number;
  original_unit_price_rmb: number;
  original_line_total_rmb: number;
}

export function explainImportWarning(code: string): string {
  if (!classifyImportDiagnostic(code).userActionRequired) return '';
  if (code === 'missing_product_rows_from_pdf') {
    return '系统暂时无法完整读取此 PDF 的商品行。默认先检查解析规则，而不是判定 PDF 损坏。';
  }
  if (code.startsWith('source_summary_quantity_mismatch:')) {
    const [, declared, parsed] = code.split(':');
    return `技术详情：PDF汇总数量与商品行合计存在差异（声明 ${declared} / 行合计 ${parsed}）。商品行本身已完整确认。`;
  }
  if (code.startsWith('declared_total_quantity_mismatch:')) {
    const [, declared, parsed] = code.split(':');
    // Do not say "货品总量错误" — the actionable issue is product-row completeness.
    return `商品读取不完整：商品行数量合计 ${parsed} 与 PDF 声明总量 ${declared} 不一致，需调查漏读或数量解析。`;
  }
  if (code === 'product_rows_incomplete') {
    return '商品读取不完整：商品行序号或字段校验未通过。';
  }
  if (code === 'missing_order_no_from_pdf') return 'PDF中未识别到订单编号。';
  if (code === 'missing_order_logistics_numbers_from_pdf') return 'PDF中未识别到物流或运单编号。';
  if (code === 'missing_quantity_from_pdf') return '商品行缺少数量。';
  if (code === 'missing_unit_price_from_pdf') return '商品行缺少单价。';
  if (code.includes('非数字图片')) return code;
  if (code.includes('候选图片')) return code;
  return `发现未识别的导入警告，请查看技术详情：${code}`;
}

/** Ordinary-user completeness label (product rows primary; footer total secondary). */
export function explainProductCompleteness(input: {
  productRowComplete: boolean;
  parsedProductCount: number;
  expectedProductCount?: number | null;
  hasSourceSummaryWarning?: boolean;
}): string {
  if (!input.productRowComplete) {
    if (
      input.expectedProductCount != null &&
      input.expectedProductCount > 0 &&
      input.expectedProductCount !== input.parsedProductCount
    ) {
      return `商品读取不完整：PDF有${input.expectedProductCount}项，当前读取${input.parsedProductCount}项`;
    }
    return '商品读取不完整';
  }
  return '商品资料已完整';
}

export function collectParsedWarnings(parsed?: ParsedDocument, extra: string[] = []): string[] {
  const warnings = parsed?.orders.flatMap((order) => order.warnings) ?? [];
  return [...new Set([...warnings, ...extra].filter(Boolean))];
}

function parsedProductCount(parsed?: ParsedDocument): number {
  return parsed?.orders.reduce((sum, order) => sum + order.items.length, 0) ?? 0;
}

function getDocumentProductFacts(db: Database.Database, documentId: number): DbProductFact[] {
  return db
    .prepare(
      `SELECT pdf_item_index, original_name, original_color, original_spec,
              original_quantity, original_unit_price_rmb, original_line_total_rmb
       FROM products
       WHERE document_id = ? AND active = 1
       ORDER BY pdf_item_index`,
    )
    .all(documentId) as DbProductFact[];
}

function getDocumentImageCount(db: Database.Database, documentId: number): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) as c
       FROM product_images pi
       JOIN products p ON p.id = pi.product_id
       WHERE p.document_id = ? AND p.active = 1 AND pi.active = 1 AND pi.status = 'active'`,
    )
    .get(documentId) as { c: number };
  return row.c;
}

function productFactsMatch(parsed: ParsedDocument, dbProducts: DbProductFact[]): boolean {
  const expected = parsed.orders.flatMap((order) => order.items);
  if (expected.length !== dbProducts.length) return false;
  for (const item of expected) {
    const dbItem = dbProducts.find((row) => row.pdf_item_index === item.pdfItemIndex);
    if (!dbItem) return false;
    if (dbItem.original_name !== item.originalName) return false;
    if ((dbItem.original_color ?? '') !== (item.originalColor ?? '')) return false;
    if ((dbItem.original_spec ?? '') !== (item.originalSpec ?? '')) return false;
    if (Number(dbItem.original_quantity) !== Number(item.originalQuantity)) return false;
    if (Number(dbItem.original_unit_price_rmb) !== Number(item.originalUnitPriceRmb)) return false;
    if (Number(dbItem.original_line_total_rmb) !== Number(item.originalLineTotalRmb)) return false;
  }
  return true;
}

function hasBlockingParserWarning(warnings: string[]): boolean {
  return warnings.some((warning) => warning === 'missing_product_rows_from_pdf');
}

export function auditImportResult(input: ImportAuditInput, db: Database.Database = getDb()): ImportAuditResult {
  const warningCodes = collectParsedWarnings(input.parsed, input.warnings);
  const parsedOrders = input.parsed?.orderCount ?? 0;
  const parsedProducts = parsedProductCount(input.parsed);
  const targetDocumentId = input.documentId ?? input.existingDocumentId;
  const dbProducts = targetDocumentId ? getDocumentProductFacts(db, targetDocumentId) : [];
  const assignedImages = targetDocumentId ? getDocumentImageCount(db, targetDocumentId) : input.imageMapped ?? 0;
  const unassignedImages =
    (input.imageUnmappedNonNumeric ?? 0) + (input.imageMultiCandidate ?? 0) + (input.imageMissing ?? 0);

  if (input.error) {
    return {
      outcomeStatus: 'failed',
      reasonCode: 'import_failed',
      parsedOrderCount: parsedOrders,
      parsedProductCount: parsedProducts,
      importedProductCount: dbProducts.length,
      assignedImageCount: assignedImages,
      unassignedImageCount: unassignedImages,
      warningCodes,
      warningMessages: warningCodes.filter((code) => classifyImportDiagnostic(code).userActionRequired).map(explainImportWarning),
      existingPdfId: input.existingDocumentId,
      errorMessage: input.error,
    };
  }

  const factsComplete = !!input.parsed && !!targetDocumentId && productFactsMatch(input.parsed, dbProducts);
  const hasImageWarning = unassignedImages > 0;
  const userActionWarnings = warningCodes.filter((code) => classifyImportDiagnostic(code).userActionRequired);
  const hasParserWarning = userActionWarnings.length > 0;
  const blockingWarning = hasBlockingParserWarning(userActionWarnings);

  let outcomeStatus: ImportOutcomeStatus;
  let reasonCode = 'verified_complete';

  if (input.duplicatePdf && !factsComplete) {
    outcomeStatus = 'duplicate_partial';
    reasonCode = 'duplicate_existing_data_incomplete';
  } else if (input.duplicatePdf && factsComplete && (hasParserWarning || hasImageWarning)) {
    outcomeStatus = 'imported_with_warnings';
    reasonCode = blockingWarning ? 'duplicate_needs_parser_review' : 'duplicate_verified_with_warnings';
  } else if (input.duplicatePdf && factsComplete) {
    outcomeStatus = 'duplicate_verified';
  } else if (!factsComplete) {
    outcomeStatus = 'failed';
    reasonCode = 'imported_data_incomplete_after_write';
  } else if (hasParserWarning || hasImageWarning) {
    outcomeStatus = 'imported_with_warnings';
    reasonCode = blockingWarning ? 'parser_warning_requires_review' : 'completed_with_review_items';
  } else {
    outcomeStatus = 'imported_new';
  }

  return {
    outcomeStatus,
    reasonCode,
    parsedOrderCount: parsedOrders,
    parsedProductCount: parsedProducts,
    importedProductCount: dbProducts.length,
    assignedImageCount: assignedImages,
    unassignedImageCount: unassignedImages,
    warningCodes,
    warningMessages: userActionWarnings.map(explainImportWarning),
    existingPdfId: input.existingDocumentId,
  };
}

export function recordImportRunItem(
  runId: number | undefined,
  input: ImportAuditInput,
  audit: ImportAuditResult,
  db: Database.Database = getDb(),
): void {
  if (!runId) return;
  db.prepare(
    `INSERT INTO import_run_items (
       run_id, folder_name, pdf_name, pdf_fingerprint, outcome_status, reason_code,
       source_pdf_count, source_image_count, parsed_order_count, parsed_product_count,
       imported_product_count, assigned_image_count, unassigned_image_count,
       warning_json, error_message, existing_pdf_id, parser_version
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    runId,
    input.subfolderName,
    input.pdfName,
    input.pdfFingerprint,
    audit.outcomeStatus,
    audit.reasonCode,
    input.sourcePdfCount,
    input.sourceImageCount,
    audit.parsedOrderCount,
    audit.parsedProductCount,
    audit.importedProductCount,
    audit.assignedImageCount,
    audit.unassignedImageCount,
    JSON.stringify({ codes: audit.warningCodes, messages: audit.warningMessages }),
    audit.errorMessage ?? null,
    audit.existingPdfId ?? null,
    input.parsed?.parserVersion ?? null,
  );
}

export function refreshImportRunSummary(runId: number, db: Database.Database = getDb()): void {
  const rows = db
    .prepare(`SELECT outcome_status, imported_product_count, assigned_image_count FROM import_run_items WHERE run_id = ?`)
    .all(runId) as Array<{ outcome_status: ImportOutcomeStatus; imported_product_count: number; assigned_image_count: number }>;
  const count = (statuses: ImportOutcomeStatus[]) =>
    rows.filter((row) => statuses.includes(row.outcome_status)).length;
  const warningCount = count(['imported_with_warnings']);
  const partialCount = count(['duplicate_partial', 'duplicate_conflict', 'skipped_invalid']);
  const failedCount = count(['failed']);
  const status = failedCount > 0
    ? 'failed'
    : partialCount > 0
      ? 'completed_with_warnings'
      : warningCount > 0
        ? 'completed_with_warnings'
        : 'completed';
  const summary = {
    totalItems: rows.length,
    newImportCount: count(['imported_new', 'imported_with_warnings']),
    duplicateVerifiedCount: count(['duplicate_verified', 'already_imported_skip']),
    warningCount,
    partialCount,
    failedCount,
    productCount: rows.reduce((sum, row) => sum + row.imported_product_count, 0),
    imageCount: rows.reduce((sum, row) => sum + row.assigned_image_count, 0),
  };
  db.prepare(
    `UPDATE import_runs
     SET finished_at = datetime('now'), status = ?, new_import_count = ?, duplicate_verified_count = ?,
         warning_count = ?, partial_count = ?, failed_count = ?, product_count = ?, image_count = ?,
         summary_json = ?
     WHERE id = ?`,
  ).run(
    status,
    summary.newImportCount,
    summary.duplicateVerifiedCount,
    summary.warningCount,
    summary.partialCount,
    summary.failedCount,
    summary.productCount,
    summary.imageCount,
    JSON.stringify(summary),
    runId,
  );
}

export function createImportRun(selectedFolderCount: number, selectedFileCount: number, db = getDb()): number {
  const result = db
    .prepare(`INSERT INTO import_runs (selected_folder_count, selected_file_count) VALUES (?, ?)`)
    .run(selectedFolderCount, selectedFileCount);
  return Number(result.lastInsertRowid);
}

export function listImportRuns(limit = 20, db = getDb()) {
  return db
    .prepare(
      `SELECT * FROM import_runs
       ORDER BY id DESC
       LIMIT ?`,
    )
    .all(limit);
}

export function listImportRunItems(runId: number, db = getDb()) {
  return db
    .prepare(`SELECT * FROM import_run_items WHERE run_id = ? ORDER BY id ASC`)
    .all(runId);
}

export function resolveStoredPdfPath(storedPath: string): string | null {
  try {
    const abs = resolveDataPath(storedPath);
    return fs.existsSync(abs) ? abs : null;
  } catch {
    return null;
  }
}

export function sanitizeFilename(value: string | null | undefined): string {
  if (!value) return '';
  return path.basename(value.replace(/\\/g, '/'));
}
