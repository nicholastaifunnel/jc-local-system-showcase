import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { PDFParse } from 'pdf-parse';
import { parsePdfDocument, type ParsedOrder } from './pdf-parser';
import { getOrderedDate, parseSourceOrderedAt } from './order-chronology';

export const ORDER_TIME_RECOVERY_CLASSIFICATIONS = [
  'RECOVERABLE_EXACT',
  'DUPLICATE_PDF_COPIES_IDENTICAL',
  'DUPLICATE_PDF_COPIES_SAME_ORDER_TIME',
  'RECOVERABLE_WITH_INVALID_DUPLICATE',
  'MULTIPLE_PDFS_CONFLICTING_ORDER_TIME',
  'MULTIPLE_PDFS_ORDER_ID_CONFLICT',
  'MULTIPLE_PDFS_REQUIRES_REVIEW',
  'PDF_NOT_FOUND',
  'ORDER_NUMBER_MISMATCH',
  'ORDER_TIME_NOT_FOUND',
  'MULTIPLE_ORDER_TIMES',
  'DATE_MISMATCH',
  'PDF_TEXT_INVALID',
  'DUPLICATE_DATABASE_ORDER',
  'UNSUPPORTED_FORMAT',
] as const;

export type OrderTimeRecoveryClassification =
  typeof ORDER_TIME_RECOVERY_CLASSIFICATIONS[number];

export const RECOVERABLE_ORDER_TIME_CLASSIFICATIONS = new Set<OrderTimeRecoveryClassification>([
  'RECOVERABLE_EXACT',
  'DUPLICATE_PDF_COPIES_IDENTICAL',
  'DUPLICATE_PDF_COPIES_SAME_ORDER_TIME',
  'RECOVERABLE_WITH_INVALID_DUPLICATE',
]);

export interface ParsedDocumentOrder {
  orderNo: string;
  orderedAt: string | null;
  shippedAt: string | null;
  pdfInternalShippedAt: string | null;
  warnings: string[];
  itemCount: number;
  parserResultHash: string;
}

export interface DocumentRecord {
  id: number;
  original_filename: string;
  stored_path: string;
  sha256: string;
  imported_at: string | null;
  source_subfolder: string | null;
  parse_status: string;
  parse_error: string | null;
  parser_version: string | null;
}

export interface DocumentAnalysis {
  document: DocumentRecord;
  absolutePath: string;
  realPath: string | null;
  normalizedPathKey: string;
  fileIdentity: string | null;
  exists: boolean;
  sizeBytes: number | null;
  createdAt: string | null;
  modifiedAt: string | null;
  sourceHash: string | null;
  hashMatches: boolean;
  pageCount: number | null;
  parserVersion: string | null;
  currentParserStatus: 'success' | 'parse_failed' | null;
  parseError: string | null;
  rawOrderTimePresent: boolean;
  parsedOrders: ParsedDocumentOrder[];
}

export interface CandidateDocumentInput {
  analysis: DocumentAnalysis;
  includedBecause: string[];
}

export interface DeduplicatedPdfCandidate {
  representative: CandidateDocumentInput;
  registrations: CandidateDocumentInput[];
}

export interface PdfCandidateAudit {
  documentId: number;
  registeredDocumentIds: number[];
  absolutePath: string;
  realPath: string | null;
  relativePath: string;
  filename: string;
  originalFilename: string;
  sizeBytes: number | null;
  createdAt: string | null;
  modifiedAt: string | null;
  fileIdentity: string | null;
  sha256: string | null;
  databaseSha256: string;
  hashMatches: boolean;
  pageCount: number | null;
  fullyReadable: boolean;
  databaseParseStatus: string;
  databaseParseError: string | null;
  databaseParserVersion: string | null;
  currentParserStatus: 'success' | 'parse_failed' | null;
  currentParserError: string | null;
  currentParserVersion: string | null;
  parsedOrders: ParsedDocumentOrder[];
  bytesIdenticalToDocumentIds: number[];
  samePhysicalFileRegistrationIds: number[];
  sourceSubfolder: string | null;
  importedAt: string | null;
  storedInFormalPdfLibrary: boolean;
  sourceLocationCategory:
    | 'MANAGED_PDF_LIBRARY_FROM_SYSTEM_ORDER_OUTPUT'
    | 'MANAGED_PDF_LIBRARY_FROM_HISTORICAL_IMPORT'
    | 'MANAGED_PDF_LIBRARY_FROM_REGISTERED_IMPORT'
    | 'OUTSIDE_MANAGED_PDF_LIBRARY';
  includedBecause: string[];
}

export interface OrderTimeRecoveryRow {
  orderId: number;
  orderNumber: string;
  currentOrderedAt: string | null;
  recoveredOrderedAt: string | null;
  sourcePdf: string | null;
  pdfOrderNumber: string | null;
  classification: OrderTimeRecoveryClassification;
  reason: string;
  parserVersion: string | null;
  sourceHash: string | null;
  candidateCountBeforePhysicalDedup: number;
  candidateFileCount: number;
  candidateSourcePdfs?: string[];
  candidatePdfs?: PdfCandidateAudit[];
}

export interface OrderTimeRecoverySearchScope {
  discoveryMethod: 'REGISTERED_SOURCE_DOCUMENTS_ONLY';
  databaseTable: 'source_documents';
  managedDataRoot: string;
  managedPdfLibraryRoot: string;
  filesystemGlob: null;
  filesystemCrawl: false;
  registeredDocumentCount: number;
  directScopes: Record<string, boolean>;
  note: string;
}

export interface OrderTimeRecoveryDryRun {
  generatedAt: string;
  databasePath: string;
  parserVersion: string;
  totalRealOrders: number;
  excludedManualOrders: number;
  recoverableTotal: number;
  blockingTotal: number;
  status:
    | 'READY_FOR_ORDER_TIME_BACKFILL_APPROVAL'
    | 'ORDER_TIME_BACKFILL_REQUIRES_EXCEPTION_DECISION';
  counts: Record<OrderTimeRecoveryClassification, number>;
  searchScope: OrderTimeRecoverySearchScope;
  rows: OrderTimeRecoveryRow[];
}

interface OrderRecord {
  id: number;
  document_id: number;
  order_no_original: string;
  order_no_normalized: string;
  ordered_at: string | null;
}

function emptyCounts(): Record<OrderTimeRecoveryClassification, number> {
  return Object.fromEntries(
    ORDER_TIME_RECOVERY_CLASSIFICATIONS.map((classification) => [classification, 0]),
  ) as Record<OrderTimeRecoveryClassification, number>;
}

function sha256Buffer(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function parserResultHash(order: ParsedOrder): string {
  return crypto.createHash('sha256').update(JSON.stringify(order)).digest('hex');
}

function hasRawOrderTime(text: string): boolean {
  return /(?:下单时间|订单日期|创建时间)[：:\s]*\d{4}[-/]\d{2}[-/]\d{2}\s+\S+/.test(text);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function extractPdfInternalShippedAt(
  text: string,
  orderNumber: string,
  parsedOrderCount: number,
): string | null {
  const timestamp = String.raw`(\d{4}[-/]\d{2}[-/]\d{2}\s+\d{2}:\d{2}(?::\d{2})?)`;
  const orderSection = new RegExp(
    String.raw`交易订单号[：:\s]*${escapeRegExp(orderNumber)}[\s\S]{0,1000}?发货时间[：:\s]*${timestamp}`,
  ).exec(text);
  const fallback = parsedOrderCount === 1
    ? new RegExp(String.raw`发货时间[：:\s]*${timestamp}`).exec(text)
    : null;
  return (orderSection?.[1] ?? fallback?.[1] ?? null)?.replace(/\//g, '-') ?? null;
}

export function normalizeCandidatePathKey(value: string): string {
  return path.win32.normalize(value.replace(/\//g, '\\')).toLowerCase();
}

export function deduplicatePdfCandidateInputs(
  candidates: CandidateDocumentInput[],
): DeduplicatedPdfCandidate[] {
  const groups: DeduplicatedPdfCandidate[] = [];
  const keys = new Map<string, number>();

  for (const candidate of [...candidates].sort(
    (a, b) => a.analysis.document.id - b.analysis.document.id,
  )) {
    const candidateKeys = [
      `absolute:${normalizeCandidatePathKey(candidate.analysis.absolutePath)}`,
      candidate.analysis.realPath
        ? `real:${normalizeCandidatePathKey(candidate.analysis.realPath)}`
        : null,
      candidate.analysis.fileIdentity ? `identity:${candidate.analysis.fileIdentity}` : null,
    ].filter((item): item is string => Boolean(item));
    const existingIndex = candidateKeys
      .map((key) => keys.get(key))
      .find((index): index is number => index != null);

    if (existingIndex != null) {
      groups[existingIndex].registrations.push(candidate);
      for (const key of candidateKeys) keys.set(key, existingIndex);
      continue;
    }

    const index = groups.length;
    groups.push({ representative: candidate, registrations: [candidate] });
    for (const key of candidateKeys) keys.set(key, index);
  }

  return groups;
}

async function analyzeDocument(
  document: DocumentRecord,
  dataRoot: string,
): Promise<DocumentAnalysis> {
  const absolutePath = path.resolve(dataRoot, document.stored_path.replace(/\//g, path.sep));
  const normalizedPathKey = normalizeCandidatePathKey(absolutePath);
  const relative = path.relative(dataRoot, absolutePath);
  const invalidPath = relative.startsWith('..') || path.isAbsolute(relative);

  if (invalidPath || !fs.existsSync(absolutePath)) {
    return {
      document,
      absolutePath,
      realPath: null,
      normalizedPathKey,
      fileIdentity: null,
      exists: false,
      sizeBytes: null,
      createdAt: null,
      modifiedAt: null,
      sourceHash: null,
      hashMatches: false,
      pageCount: null,
      parserVersion: document.parser_version,
      currentParserStatus: null,
      parseError: invalidPath ? '受管理 PDF 路径超出正式资料目录' : '受管理来源 PDF 不存在',
      rawOrderTimePresent: false,
      parsedOrders: [],
    };
  }

  let parser: PDFParse | null = null;
  try {
    const stats = fs.statSync(absolutePath, { bigint: true });
    const buffer = fs.readFileSync(absolutePath);
    const sourceHash = sha256Buffer(buffer);
    parser = new PDFParse({ data: buffer });
    const textResult = await parser.getText();
    const text = textResult.text ?? '';
    const parsed = parsePdfDocument(text);
    return {
      document,
      absolutePath,
      realPath: fs.realpathSync.native(absolutePath),
      normalizedPathKey,
      fileIdentity: `${stats.dev.toString()}:${stats.ino.toString()}`,
      exists: true,
      sizeBytes: Number(stats.size),
      createdAt: stats.birthtime.toISOString(),
      modifiedAt: stats.mtime.toISOString(),
      sourceHash,
      hashMatches: sourceHash.toLowerCase() === document.sha256.toLowerCase(),
      pageCount: textResult.total,
      parserVersion: parsed.parserVersion,
      currentParserStatus: parsed.parseStatus,
      parseError: parsed.parseStatus === 'success' ? null : parsed.parseError,
      rawOrderTimePresent: hasRawOrderTime(text),
      parsedOrders: parsed.orders.map((order) => ({
        orderNo: order.orderNo,
        orderedAt: order.orderedAt,
        shippedAt: order.shippedAt,
        pdfInternalShippedAt: extractPdfInternalShippedAt(
          text,
          order.orderNo,
          parsed.orders.length,
        ),
        warnings: order.warnings,
        itemCount: order.items.length,
        parserResultHash: parserResultHash(order),
      })),
    };
  } catch (error) {
    let stats: fs.BigIntStats | null = null;
    try {
      stats = fs.statSync(absolutePath, { bigint: true });
    } catch {
      // The read failure below remains the authoritative audit result.
    }
    return {
      document,
      absolutePath,
      realPath: (() => {
        try {
          return fs.realpathSync.native(absolutePath);
        } catch {
          return null;
        }
      })(),
      normalizedPathKey,
      fileIdentity: stats ? `${stats.dev.toString()}:${stats.ino.toString()}` : null,
      exists: true,
      sizeBytes: stats ? Number(stats.size) : null,
      createdAt: stats?.birthtime.toISOString() ?? null,
      modifiedAt: stats?.mtime.toISOString() ?? null,
      sourceHash: null,
      hashMatches: false,
      pageCount: null,
      parserVersion: document.parser_version,
      currentParserStatus: 'parse_failed',
      parseError: error instanceof Error ? error.message : String(error),
      rawOrderTimePresent: false,
      parsedOrders: [],
    };
  } finally {
    if (parser) await parser.destroy();
  }
}

function getSourceLocationCategory(
  analysis: DocumentAnalysis,
): PdfCandidateAudit['sourceLocationCategory'] {
  const inLibrary = /[\\/]data[\\/]files[\\/]pdfs[\\/]/i.test(analysis.absolutePath);
  if (!inLibrary) return 'OUTSIDE_MANAGED_PDF_LIBRARY';
  if (/^系统订单\s+\d+$/u.test(analysis.document.source_subfolder ?? '')) {
    return 'MANAGED_PDF_LIBRARY_FROM_SYSTEM_ORDER_OUTPUT';
  }
  if (/^订单\s*-\s*Copy\s*\(\d+\)$/iu.test(analysis.document.source_subfolder ?? '')) {
    return 'MANAGED_PDF_LIBRARY_FROM_HISTORICAL_IMPORT';
  }
  return 'MANAGED_PDF_LIBRARY_FROM_REGISTERED_IMPORT';
}

function buildCandidateAudits(
  groups: DeduplicatedPdfCandidate[],
): PdfCandidateAudit[] {
  return groups.map((group) => {
    const analysis = group.representative.analysis;
    const sameHashIds = groups
      .filter((other) => (
        other.representative.analysis.document.id !== analysis.document.id
        && analysis.sourceHash != null
        && other.representative.analysis.sourceHash === analysis.sourceHash
      ))
      .flatMap((other) => other.registrations.map((item) => item.analysis.document.id));
    const sourceLocationCategory = getSourceLocationCategory(analysis);
    return {
      documentId: analysis.document.id,
      registeredDocumentIds: group.registrations.map((item) => item.analysis.document.id),
      absolutePath: analysis.absolutePath,
      realPath: analysis.realPath,
      relativePath: `data/${analysis.document.stored_path}`.replace(/\\/g, '/'),
      filename: path.basename(analysis.absolutePath),
      originalFilename: analysis.document.original_filename,
      sizeBytes: analysis.sizeBytes,
      createdAt: analysis.createdAt,
      modifiedAt: analysis.modifiedAt,
      fileIdentity: analysis.fileIdentity,
      sha256: analysis.sourceHash,
      databaseSha256: analysis.document.sha256,
      hashMatches: analysis.hashMatches,
      pageCount: analysis.pageCount,
      fullyReadable: (
        analysis.exists
        && analysis.hashMatches
        && analysis.currentParserStatus === 'success'
        && analysis.parseError == null
      ),
      databaseParseStatus: analysis.document.parse_status,
      databaseParseError: analysis.document.parse_error,
      databaseParserVersion: analysis.document.parser_version,
      currentParserStatus: analysis.currentParserStatus,
      currentParserError: analysis.parseError,
      currentParserVersion: analysis.parserVersion,
      parsedOrders: analysis.parsedOrders,
      bytesIdenticalToDocumentIds: sameHashIds,
      samePhysicalFileRegistrationIds: group.registrations
        .slice(1)
        .map((item) => item.analysis.document.id),
      sourceSubfolder: analysis.document.source_subfolder,
      importedAt: analysis.document.imported_at,
      storedInFormalPdfLibrary: sourceLocationCategory !== 'OUTSIDE_MANAGED_PDF_LIBRARY',
      sourceLocationCategory,
      includedBecause: [...new Set(
        group.registrations.flatMap((item) => item.includedBecause),
      )],
    };
  });
}

function result(
  order: OrderRecord,
  groups: DeduplicatedPdfCandidate[],
  classification: OrderTimeRecoveryClassification,
  reason: string,
  analysis: DocumentAnalysis | null = null,
  matched: ParsedDocumentOrder | null = null,
): OrderTimeRecoveryRow {
  const candidatePdfs = buildCandidateAudits(groups);
  const candidateSourcePdfs = groups.flatMap((group) => (
    group.registrations.map((item) => item.analysis.document.stored_path)
  ));
  const row: OrderTimeRecoveryRow = {
    orderId: order.id,
    orderNumber: order.order_no_original,
    currentOrderedAt: order.ordered_at,
    recoveredOrderedAt: matched?.orderedAt ?? null,
    sourcePdf: analysis?.document.stored_path ?? null,
    pdfOrderNumber: matched?.orderNo ?? analysis?.parsedOrders[0]?.orderNo ?? null,
    classification,
    reason,
    parserVersion: analysis?.parserVersion ?? null,
    sourceHash: analysis?.sourceHash ?? null,
    candidateCountBeforePhysicalDedup: groups.reduce(
      (sum, group) => sum + group.registrations.length,
      0,
    ),
    candidateFileCount: groups.length,
  };
  if (groups.length > 1 || classification !== 'RECOVERABLE_EXACT') {
    row.candidateSourcePdfs = candidateSourcePdfs;
    row.candidatePdfs = candidatePdfs;
  }
  return row;
}

function validateRecoveredTime(input: {
  order: OrderRecord;
  groups: DeduplicatedPdfCandidate[];
  classification: OrderTimeRecoveryClassification;
  reason: string;
  analysis: DocumentAnalysis;
  matched: ParsedDocumentOrder;
}): OrderTimeRecoveryRow {
  const recovered = parseSourceOrderedAt(input.matched.orderedAt);
  if (!recovered) {
    return result(
      input.order,
      input.groups,
      input.analysis.rawOrderTimePresent ? 'UNSUPPORTED_FORMAT' : 'ORDER_TIME_NOT_FOUND',
      input.analysis.rawOrderTimePresent
        ? 'PDF 存在下单时间文字，但格式尚未被正式解析规则支持。'
        : 'PDF 没有可恢复的完整下单时间。',
      input.analysis,
      input.matched,
    );
  }
  if (recovered.time == null) {
    return result(
      input.order,
      input.groups,
      'ORDER_TIME_NOT_FOUND',
      'PDF 只有下单日期，没有真实下单时间。',
      input.analysis,
      input.matched,
    );
  }
  const currentDate = getOrderedDate(input.order.ordered_at);
  if (!currentDate || currentDate !== recovered.date) {
    return result(
      input.order,
      input.groups,
      'DATE_MISMATCH',
      `PDF 日期 ${recovered.date} 与当前数据库日期 ${currentDate ?? '缺失'} 不一致。`,
      input.analysis,
      input.matched,
    );
  }
  return result(
    input.order,
    input.groups,
    input.classification,
    input.reason,
    input.analysis,
    input.matched,
  );
}

export function classifyOrderTimeRecovery(input: {
  order: OrderRecord;
  duplicateDatabaseOrder: boolean;
  candidateDocuments: CandidateDocumentInput[];
}): OrderTimeRecoveryRow {
  const groups = deduplicatePdfCandidateInputs(input.candidateDocuments);
  const linkedGroup = groups.find((group) => (
    group.registrations.some((item) => item.includedBecause.includes('订单当前 document_id 绑定'))
  ));
  const linked = linkedGroup?.representative.analysis ?? null;

  if (input.duplicateDatabaseOrder) {
    return result(
      input.order,
      groups,
      'DUPLICATE_DATABASE_ORDER',
      '数据库存在重复订单事实，禁止自动恢复。',
      linked,
    );
  }
  if (groups.length === 0 || !groups.some((group) => group.representative.analysis.exists)) {
    return result(
      input.order,
      groups,
      'PDF_NOT_FOUND',
      '没有找到该订单绑定或可证明属于该订单的受管理来源 PDF。',
      linked,
    );
  }

  const invalidGroups = groups.filter((group) => {
    const analysis = group.representative.analysis;
    return (
      !analysis.exists
      || analysis.parseError != null
      || !analysis.hashMatches
      || analysis.currentParserStatus !== 'success'
      || analysis.parsedOrders.length === 0
    );
  });
  const readableGroups = groups.filter((group) => !invalidGroups.includes(group));
  const conflictingOrderGroups = readableGroups.filter((group) => (
    !group.representative.analysis.parsedOrders.some(
      (candidate) => candidate.orderNo === input.order.order_no_original,
    )
  ));
  if (conflictingOrderGroups.length > 0) {
    const found = conflictingOrderGroups.flatMap((group) => (
      group.representative.analysis.parsedOrders.map((item) => item.orderNo)
    ));
    return result(
      input.order,
      groups,
      groups.length > 1 ? 'MULTIPLE_PDFS_ORDER_ID_CONFLICT' : 'ORDER_NUMBER_MISMATCH',
      `候选 PDF 内部订单号与目标订单不一致：${[...new Set(found)].join('、') || '未解析到订单号'}`,
      linked ?? conflictingOrderGroups[0].representative.analysis,
    );
  }

  const validMatches = readableGroups.flatMap((group) => (
    group.representative.analysis.parsedOrders
      .filter((candidate) => candidate.orderNo === input.order.order_no_original)
      .map((matched) => ({
        group,
        analysis: group.representative.analysis,
        matched,
      }))
  ));
  if (validMatches.length === 0) {
    const detail = linked?.parseError
      || (linked && !linked.hashMatches ? '来源 PDF SHA256 与数据库记录不一致' : null)
      || '候选 PDF 无法完整读取或解析';
    return result(
      input.order,
      groups,
      'PDF_TEXT_INVALID',
      detail,
      linked ?? groups[0].representative.analysis,
    );
  }

  if (
    validMatches.some(({ matched }) => matched.warnings.includes('MULTIPLE_ORDER_TIMES'))
    || validMatches.some(({ group }) => (
      group.representative.analysis.parsedOrders.filter(
        (item) => item.orderNo === input.order.order_no_original,
      ).length > 1
    ))
  ) {
    return result(
      input.order,
      groups,
      groups.length > 1 ? 'MULTIPLE_PDFS_REQUIRES_REVIEW' : 'MULTIPLE_ORDER_TIMES',
      '候选 PDF 内存在多个无法消歧的下单时间。',
      validMatches[0].analysis,
      validMatches[0].matched,
    );
  }

  const orderedTimes = [...new Set(validMatches.map(({ matched }) => matched.orderedAt))];
  if (orderedTimes.length > 1) {
    return result(
      input.order,
      groups,
      'MULTIPLE_PDFS_CONFLICTING_ORDER_TIME',
      `多个有效 PDF 出现不同下单时间：${orderedTimes.map((item) => item ?? '缺失').join('、')}`,
      validMatches[0].analysis,
      validMatches[0].matched,
    );
  }

  const first = validMatches[0];
  const parserHashes = [...new Set(validMatches.map(({ matched }) => matched.parserResultHash))];
  if (groups.length > 1 && parserHashes.length > 1) {
    return result(
      input.order,
      groups,
      'MULTIPLE_PDFS_REQUIRES_REVIEW',
      '多个 PDF 的订单号和下单时间相同，但当前 parser 结果不一致，需人工检查。',
      first.analysis,
      first.matched,
    );
  }

  let classification: OrderTimeRecoveryClassification = 'RECOVERABLE_EXACT';
  let reason = first.analysis.pageCount && first.analysis.pageCount > 1
    ? `唯一物理 PDF 含 ${first.analysis.pageCount} 页；页数不计为候选文件数，订单号和下单时间完全匹配。`
    : '唯一物理 PDF、订单号和下单时间完全匹配。';

  if (invalidGroups.length > 0) {
    classification = 'RECOVERABLE_WITH_INVALID_DUPLICATE';
    reason = `存在 ${invalidGroups.length} 个损坏或无法验证的重复候选，但所有有效 PDF 的订单号、下单时间与 parser 结果一致。`;
  } else if (groups.length > 1) {
    const hashes = [...new Set(validMatches.map(({ analysis }) => analysis.sourceHash))];
    if (hashes.length === 1) {
      classification = 'DUPLICATE_PDF_COPIES_IDENTICAL';
      reason = `找到 ${groups.length} 个物理 PDF 副本，SHA256 完全相同，唯一订单时间一致。`;
    } else {
      classification = 'DUPLICATE_PDF_COPIES_SAME_ORDER_TIME';
      reason = `找到 ${groups.length} 个不同 bytes 的 PDF 版本，但订单号、下单时间和当前 parser 结果完全一致。`;
    }
  }

  return validateRecoveredTime({
    order: input.order,
    groups,
    classification,
    reason,
    analysis: first.analysis,
    matched: first.matched,
  });
}

function filenameOrSourceReferencesOrder(
  analysis: DocumentAnalysis,
  orderNumber: string,
): boolean {
  return [
    analysis.document.original_filename,
    path.basename(analysis.document.stored_path),
    analysis.document.source_subfolder ?? '',
  ].some((value) => value.includes(orderNumber));
}

export async function runOrderTimeRecoveryDryRun(input: {
  db: Database.Database;
  databasePath: string;
  dataRoot: string;
  analyzeRegisteredDocument?: (
    document: DocumentRecord,
    dataRoot: string,
  ) => Promise<DocumentAnalysis>;
}): Promise<OrderTimeRecoveryDryRun> {
  const orders = input.db.prepare(
    `SELECT id, document_id, order_no_original, order_no_normalized, ordered_at
       FROM orders
      WHERE id != '__manual__'
        AND order_no_original != '__manual__'
      ORDER BY id`,
  ).all() as OrderRecord[];
  const excludedManualOrders = Number((
    input.db.prepare(
      `SELECT COUNT(*) AS count FROM orders WHERE id = '__manual__' OR order_no_original = '__manual__'`,
    ).get() as { count: number }
  ).count);
  const documents = input.db.prepare(
    `SELECT id, original_filename, stored_path, sha256, imported_at, source_subfolder,
            parse_status, parse_error, parser_version
       FROM source_documents
      ORDER BY id`,
  ).all() as DocumentRecord[];
  const neededDocumentIds = new Set(orders.map((order) => order.document_id));
  const analyses = new Map<number, DocumentAnalysis>();
  const analyzer = input.analyzeRegisteredDocument ?? analyzeDocument;
  for (const document of documents) {
    const analysis = await analyzer(document, input.dataRoot);
    analyses.set(document.id, analysis);
  }

  const duplicateCounts = new Map<string, number>();
  for (const order of orders) {
    const key = order.order_no_normalized || order.order_no_original;
    duplicateCounts.set(key, (duplicateCounts.get(key) ?? 0) + 1);
  }

  const rows = orders.map((order) => {
    const candidates = new Map<number, CandidateDocumentInput>();
    const addCandidate = (analysis: DocumentAnalysis, reason: string): void => {
      const current = candidates.get(analysis.document.id);
      if (current) {
        if (!current.includedBecause.includes(reason)) current.includedBecause.push(reason);
      } else {
        candidates.set(analysis.document.id, { analysis, includedBecause: [reason] });
      }
    };

    const linked = analyses.get(order.document_id);
    if (linked) addCandidate(linked, '订单当前 document_id 绑定');
    for (const analysis of analyses.values()) {
      if (analysis.parsedOrders.some((candidate) => candidate.orderNo === order.order_no_original)) {
        addCandidate(analysis, '当前 parser 从已登记受管理 PDF 解析到该订单号');
      } else if (filenameOrSourceReferencesOrder(analysis, order.order_no_original)) {
        addCandidate(analysis, '已登记 PDF 的原始文件名、受管理文件名或来源子目录明确包含该订单号');
      }
    }

    return classifyOrderTimeRecovery({
      order,
      duplicateDatabaseOrder: (
        duplicateCounts.get(order.order_no_normalized || order.order_no_original) ?? 0
      ) > 1,
      candidateDocuments: [...candidates.values()],
    });
  });
  const counts = emptyCounts();
  for (const row of rows) counts[row.classification] += 1;
  const recoverableTotal = rows.filter(
    (row) => RECOVERABLE_ORDER_TIME_CLASSIFICATIONS.has(row.classification),
  ).length;
  const blockingTotal = rows.length - recoverableTotal;
  const parserVersion = [...analyses.values()]
    .find((analysis) => neededDocumentIds.has(analysis.document.id) && analysis.parserVersion)
    ?.parserVersion ?? 'unknown';
  const managedPdfLibraryRoot = path.join(input.dataRoot, 'files', 'pdfs');

  return {
    generatedAt: new Date().toISOString(),
    databasePath: path.basename(input.databasePath),
    parserVersion,
    totalRealOrders: rows.length,
    excludedManualOrders,
    recoverableTotal,
    blockingTotal,
    status: blockingTotal === 0
      ? 'READY_FOR_ORDER_TIME_BACKFILL_APPROVAL'
      : 'ORDER_TIME_BACKFILL_REQUIRES_EXCEPTION_DECISION',
    counts,
    searchScope: {
      discoveryMethod: 'REGISTERED_SOURCE_DOCUMENTS_ONLY',
      databaseTable: 'source_documents',
      managedDataRoot: input.dataRoot,
      managedPdfLibraryRoot,
      filesystemGlob: null,
      filesystemCrawl: false,
      registeredDocumentCount: documents.length,
      directScopes: {
        formalPdfLibrary: true,
        systemOrderOutputDirectory: false,
        movedUserImportDirectory: false,
        backups: false,
        reports: false,
        fixtures: false,
        tests: false,
        temp: false,
        staging: false,
        failures: false,
        nodeModules: false,
        git: false,
        collectorDirectory: false,
      },
      note: '只读取 source_documents 已登记 stored_path，并限制在 data 根目录内；系统订单等来源只有在导入后复制进正式 PDF 资料库且登记于数据库时才会被读取。',
    },
    rows,
  };
}
