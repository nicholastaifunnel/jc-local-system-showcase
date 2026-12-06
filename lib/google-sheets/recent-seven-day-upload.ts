import crypto from 'crypto';
import type Database from 'better-sqlite3';
import { getDb } from '@/lib/db';
import {
  buildProductDataOrders,
  listOrderProductExportOrdersInRange,
} from '@/lib/order-product-excel';
import {
  buildMalaysiaRecentSevenDayRange,
  sortOrdersChronologically,
  type OrderedCalendarRange,
} from '@/lib/order-chronology';
import {
  GOOGLE_VISIBLE_SHEET_TITLE,
  headersMatchProductData,
  PRODUCT_DATA_HEADERS,
  type ProductDataOrder,
} from '@/lib/product-data/canonical';
import type { GoogleSheetsAdapter, SheetCellValue } from './adapter';
import { readLocalSettings } from './config';
import {
  findLastEffectiveGoogleSheetDate,
  hasGoogleSheetBusinessRows,
} from './date-grouping';
import {
  buildAtomicInsertRequests,
  hashVisibleSnapshot,
  normalizeVisibleValues,
  parseStrictVisibleLayout,
  planChronologicalOrderInsert,
} from './chronological-layout';
import { getGoogleSheetsAdapter } from './sync-engine';
import { withGoogleSheetsUploadLock } from './upload-lock';
import { isOnOrAfterGoogleSheetsVisibleHistoryCutoff } from './visible-history-policy';
import { GoogleSheetsApiError } from './http-adapter';

export const RECENT_SEVEN_DAY_SHEET_UPLOAD_BLOCKED = 'RECENT_7_DAY_SHEET_UPLOAD_BLOCKED';

export type RecentSevenDayPlanStatus = 'SHEET_ORDER_EXISTS_SKIP_ENTIRE_ORDER' | 'READY_TO_INSERT';

export interface RecentSevenDayPlanItem {
  orderId: number;
  orderNo: string;
  orderDate: string;
  orderTime: string | null;
  orderedAt: string;
  productRows: number;
  displayedDate: string;
  includesDateSeparator: boolean;
  status: RecentSevenDayPlanStatus;
}

export interface RecentSevenDayPreview {
  range: OrderedCalendarRange;
  spreadsheetTitle: string;
  visibleSheet: string;
  eligibleOrders: number;
  existingOrders: number;
  pendingOrders: number;
  pendingRows: number;
  lastEffectiveSheetDate: string | null;
  hasExistingBusinessRows: boolean;
  pendingDateLabels: number;
  pendingDateSeparators: number;
  pendingAppendRows: number;
  pendingDates: string[];
  visibleSnapshotHash: string;
  planFingerprint: string;
  items: RecentSevenDayPlanItem[];
}

export interface RecentSevenDayProgress {
  current: number;
  total: number;
  orderNo: string | null;
  quotaBackoff: {
    stage: 'READ_BASELINE' | 'POST_WRITE_READBACK';
    retry: number;
    maxRetries: number;
    delayMs: number;
  } | null;
}

export type RecentSevenDayFailureStage =
  | 'READ_BASELINE'
  | 'WRITE_REQUEST'
  | 'POST_WRITE_READBACK'
  | 'STRICT_LAYOUT_VALIDATION'
  | 'SNAPSHOT_MISMATCH';

export interface RecentSevenDayFailureEvidence {
  orderNo: string | null;
  failureStage: RecentSevenDayFailureStage;
  code: string;
  httpStatus: number | null;
  confirmedByReadback: boolean;
}

export interface RecentSevenDayUploadResult {
  status: 'COMPLETED' | 'NO_CHANGES' | 'STOPPED' | 'GOOGLE_SHEET_UPLOAD_POST_VERIFY_FAILED';
  range: OrderedCalendarRange;
  eligibleOrders: number;
  skippedOrders: number;
  uploadedOrders: number;
  uploadedRows: number;
  failedOrUnconfirmedOrders: number;
  eligibleOrderNos: string[];
  skippedOrderNos: string[];
  uploadedOrderNos: string[];
  failedOrderNos: string[];
  confirmedByReadbackOrderNos: string[];
  failureStage: RecentSevenDayFailureStage | null;
  failureCode: string | null;
  failureHttpStatus: number | null;
  diagnostics: RecentSevenDayFailureEvidence[];
  message: string;
}

interface SheetOrderIdState {
  spreadsheetTitle: string;
  visibleSheetId: number;
  values: SheetCellValue[][];
  snapshotHash: string;
  orderIdColumnIndex: number;
  dateColumnIndex: number;
  lastEffectiveSheetDate: string | null;
  hasExistingBusinessRows: boolean;
  orderIds: Set<string>;
  orderIdCounts: Map<string, number>;
}

interface SheetReadContext {
  spreadsheetTitle: string;
  visibleSheetId: number;
}

export interface RecentSevenDayTimingOptions {
  postWriteReadDelayMs?: number;
  readRetryDelaysMs?: readonly number[];
  readRetryJitterMs?: number;
  sleep?: (milliseconds: number) => Promise<void>;
  random?: () => number;
}

interface ReadRetryContext {
  stage: 'READ_BASELINE' | 'POST_WRITE_READBACK';
  orderNo: string | null;
  timing?: RecentSevenDayTimingOptions;
  onBackoff?: (backoff: NonNullable<RecentSevenDayProgress['quotaBackoff']>) => void;
}

const SCIENTIFIC_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)[eE][+-]?\d+$/;
const DEFAULT_READ_RETRY_DELAYS_MS = [1_000, 2_000, 4_000] as const;
const DEFAULT_READ_RETRY_JITTER_MS = 250;

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function blocked(message: string): Error {
  return new Error(`${RECENT_SEVEN_DAY_SHEET_UPLOAD_BLOCKED}: ${message}`);
}

function safeOrderId(value: unknown, context: string): string {
  if (typeof value === 'number') {
    throw blocked(`${context} 的订单编号是数字格式，无法安全比较；请先将订单编号列改为纯文字`);
  }
  if (typeof value !== 'string') {
    throw blocked(`${context} 的订单编号格式无效`);
  }
  const normalized = value.trim();
  if (!normalized) throw blocked(`${context} 的订单编号为空`);
  if (SCIENTIFIC_NUMBER_RE.test(normalized)) {
    throw blocked(`${context} 的订单编号为科学计数法，无法安全还原`);
  }
  return normalized;
}

function sanitizedWriteFailure(error: unknown, orderNo: string): RecentSevenDayFailureEvidence {
  if (error instanceof GoogleSheetsApiError) {
    const code = error.status === 429
      ? 'RESOURCE_EXHAUSTED'
      : error.status === 401 || error.status === 403
        ? 'GOOGLE_WRITE_AUTH'
        : error.status >= 500
          ? 'GOOGLE_WRITE_5XX'
          : 'GOOGLE_WRITE_HTTP';
    return {
      orderNo,
      failureStage: 'WRITE_REQUEST',
      code,
      httpStatus: error.status,
      confirmedByReadback: false,
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  return {
    orderNo,
    failureStage: 'WRITE_REQUEST',
    code: /timeout|network|fetch|econn|socket|reset/i.test(message)
      ? 'GOOGLE_WRITE_NETWORK'
      : 'GOOGLE_WRITE_UNKNOWN',
    httpStatus: null,
    confirmedByReadback: false,
  };
}

function sanitizedReadbackFailure(error: unknown, orderNo: string | null): RecentSevenDayFailureEvidence {
  const message = error instanceof Error ? error.message : String(error);
  if (!(error instanceof GoogleSheetsApiError) && !/timeout|network|fetch|econn|socket|reset/i.test(message)) {
    return layoutFailure(orderNo);
  }
  return {
    orderNo,
    failureStage: 'POST_WRITE_READBACK',
    code: error instanceof GoogleSheetsApiError && error.status === 429
      ? 'RESOURCE_EXHAUSTED'
      : 'GOOGLE_READBACK_FAILED',
    httpStatus: error instanceof GoogleSheetsApiError ? error.status : null,
    confirmedByReadback: false,
  };
}

function baselineQuotaFailure(error: GoogleSheetsApiError): RecentSevenDayFailureEvidence {
  return {
    orderNo: null,
    failureStage: 'READ_BASELINE',
    code: 'RESOURCE_EXHAUSTED',
    httpStatus: error.status,
    confirmedByReadback: false,
  };
}

function layoutFailure(orderNo: string | null): RecentSevenDayFailureEvidence {
  return {
    orderNo,
    failureStage: 'STRICT_LAYOUT_VALIDATION',
    code: 'GOOGLE_LAYOUT_INVALID',
    httpStatus: null,
    confirmedByReadback: false,
  };
}

function snapshotMismatch(orderNo: string | null): RecentSevenDayFailureEvidence {
  return {
    orderNo,
    failureStage: 'SNAPSHOT_MISMATCH',
    code: 'GOOGLE_POST_VERIFY_MISMATCH',
    httpStatus: null,
    confirmedByReadback: false,
  };
}

function failureSummary(diagnostics: RecentSevenDayFailureEvidence[]): Pick<
  RecentSevenDayUploadResult,
  'failureStage' | 'failureCode' | 'failureHttpStatus' | 'diagnostics'
> {
  const terminal = diagnostics.find((entry) => !entry.confirmedByReadback) ?? null;
  return {
    failureStage: terminal?.failureStage ?? null,
    failureCode: terminal?.code ?? null,
    failureHttpStatus: terminal?.httpStatus ?? null,
    diagnostics,
  };
}

async function withReadQuotaBackoff<T>(
  operation: () => Promise<T>,
  context: ReadRetryContext,
): Promise<T> {
  const delays = context.timing?.readRetryDelaysMs ?? DEFAULT_READ_RETRY_DELAYS_MS;
  const jitterMs = Math.max(0, context.timing?.readRetryJitterMs ?? DEFAULT_READ_RETRY_JITTER_MS);
  const wait = context.timing?.sleep ?? sleep;
  const random = context.timing?.random ?? Math.random;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof GoogleSheetsApiError) || error.status !== 429 || attempt >= delays.length) {
        throw error;
      }
      const delayMs = Math.max(0, delays[attempt]) + Math.floor(random() * (jitterMs + 1));
      context.onBackoff?.({
        stage: context.stage,
        retry: attempt + 1,
        maxRetries: delays.length,
        delayMs,
      });
      await wait(delayMs);
    }
  }
}

async function readSheetContext(
  adapter: GoogleSheetsAdapter,
  spreadsheetId: string,
  retryContext: ReadRetryContext,
): Promise<SheetReadContext> {
  const meta = await withReadQuotaBackoff(
    () => adapter.getSpreadsheet(spreadsheetId),
    retryContext,
  );
  if (!meta.sheetTitles.includes(GOOGLE_VISIBLE_SHEET_TITLE)) {
    throw blocked(`目标分页不存在：${GOOGLE_VISIBLE_SHEET_TITLE}`);
  }
  return {
    spreadsheetTitle: meta.title,
    visibleSheetId: meta.sheets.find((sheet) => sheet.title === GOOGLE_VISIBLE_SHEET_TITLE)!.sheetId,
  };
}

function buildSheetOrderIdState(
  context: SheetReadContext,
  rawValues: SheetCellValue[][],
): SheetOrderIdState {
  const values = normalizeVisibleValues(rawValues);
  const header = values[0] ?? [];
  if (header.every((cell) => cell == null || String(cell).trim() === '')) {
    throw blocked('目标分页标题行不存在');
  }
  const locateHeader = (expected: string, label: string) => {
    const matches = header
      .map((cell, index) => ({ value: String(cell ?? '').trim(), index }))
      .filter((entry) => entry.value === expected);
    if (matches.length === 0) throw blocked(`${label}列不存在：${expected}`);
    if (matches.length > 1) throw blocked(`${label}标题重复：${expected}`);
    return matches[0].index;
  };
  const orderHeader = PRODUCT_DATA_HEADERS[1];
  const dateHeader = PRODUCT_DATA_HEADERS[0];
  const orderIdColumnIndex = locateHeader(orderHeader, '订单编号');
  const dateColumnIndex = locateHeader(dateHeader, '下单日期');
  if (!headersMatchProductData(header)) {
    throw blocked('JC产品资料分页的标题与正式 A:G 映射不一致');
  }
  const lastEffectiveSheetDate = findLastEffectiveGoogleSheetDate(values, dateColumnIndex);
  const hasExistingBusinessRows = hasGoogleSheetBusinessRows(values);
  const orderIds = new Set<string>();
  const orderIdCounts = new Map<string, number>();
  for (let rowIndex = 1; rowIndex < values.length; rowIndex += 1) {
    const cell = values[rowIndex]?.[orderIdColumnIndex];
    if (cell == null || (typeof cell === 'string' && !cell.trim())) continue;
    const orderId = safeOrderId(cell, `Google Sheet 第 ${rowIndex + 1} 行`);
    orderIds.add(orderId);
    orderIdCounts.set(orderId, (orderIdCounts.get(orderId) ?? 0) + 1);
  }
  return {
    spreadsheetTitle: context.spreadsheetTitle,
    visibleSheetId: context.visibleSheetId,
    values,
    snapshotHash: hashVisibleSnapshot(values),
    orderIdColumnIndex,
    dateColumnIndex,
    lastEffectiveSheetDate,
    hasExistingBusinessRows,
    orderIds,
    orderIdCounts,
  };
}

async function readSheetOrderIdsWithContext(
  adapter: GoogleSheetsAdapter,
  spreadsheetId: string,
  context: SheetReadContext,
  retryContext: ReadRetryContext,
): Promise<SheetOrderIdState> {
  const response = await withReadQuotaBackoff(
    () => adapter.getValues(
      spreadsheetId,
      `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A:G`,
    ),
    retryContext,
  );
  return buildSheetOrderIdState(context, response.values ?? []);
}

async function readSheetOrderIds(
  adapter: GoogleSheetsAdapter,
  spreadsheetId: string,
  retryContext: ReadRetryContext = { stage: 'READ_BASELINE', orderNo: null },
): Promise<SheetOrderIdState> {
  const context = await readSheetContext(adapter, spreadsheetId, retryContext);
  return readSheetOrderIdsWithContext(adapter, spreadsheetId, context, retryContext);
}

/**
 * Reuses the exact successful-PDF query used by the existing single-day page.
 * It never scans files, invokes the PDF parser, or reads Collector state.
 */
export function buildRecentSevenDayEligibleOrders(
  range: OrderedCalendarRange,
  db: Database.Database = getDb(),
): ProductDataOrder[] {
  const candidates = listOrderProductExportOrdersInRange(range.start, range.endExclusive, db)
    .filter((candidate) => isOnOrAfterGoogleSheetsVisibleHistoryCutoff(candidate.orderDate));
  const byDate = new Map<string, number[]>();
  const seenOrderNos = new Set<string>();
  for (const candidate of candidates) {
    const orderNo = safeOrderId(candidate.orderNo, `订单 ${candidate.orderId}`);
    if (seenOrderNos.has(orderNo)) {
      throw blocked(`最近 7 天候选订单编号重复：${orderNo}`);
    }
    seenOrderNos.add(orderNo);
    const ids = byDate.get(candidate.orderDate) ?? [];
    ids.push(candidate.orderId);
    byDate.set(candidate.orderDate, ids);
  }
  const orders = [...byDate.entries()].flatMap(([date, orderIds]) =>
    buildProductDataOrders(date, orderIds, db, {
      trackingMode: 'google_sheets_courier_only',
    }));
  if (orders.length !== candidates.length) {
    throw blocked('最近 7 天候选集合与现有页面资格规则不一致');
  }
  return sortOrdersChronologically(orders);
}

function buildPlanFingerprint(input: {
  range: OrderedCalendarRange;
  spreadsheetId: string;
  orders: ProductDataOrder[];
  items: RecentSevenDayPlanItem[];
  sheetState: SheetOrderIdState;
}): string {
  const payload = {
    range: input.range,
    spreadsheetId: input.spreadsheetId,
    headers: input.sheetState.values[0] ?? [],
    visibleSnapshotHash: input.sheetState.snapshotHash,
    lastEffectiveSheetDate: input.sheetState.lastEffectiveSheetDate,
    hasExistingBusinessRows: input.sheetState.hasExistingBusinessRows,
    existingOrderCounts: [...input.sheetState.orderIdCounts.entries()].sort(([a], [b]) => a.localeCompare(b)),
    orders: input.orders.map((order, index) => ({
      orderId: order.orderId,
      orderNo: order.orderNo,
      orderDate: order.orderDate,
      orderedAt: order.orderedAt ?? order.orderDate,
      plan: input.items[index],
    })),
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function buildRecentSevenDayPreview(input: {
  range: OrderedCalendarRange;
  spreadsheetId: string;
  spreadsheetTitleFallback?: string;
  orders: ProductDataOrder[];
  sheetState: SheetOrderIdState;
}): RecentSevenDayPreview {
  const { range, spreadsheetId, spreadsheetTitleFallback, orders, sheetState } = input;
  let simulatedValues = sheetState.values;
  const items = orders.map((order): RecentSevenDayPlanItem => {
    const orderNo = safeOrderId(order.orderNo, `订单 ${order.orderId}`);
    const exists = sheetState.orderIds.has(orderNo);
    // Frozen user rule: one visible occurrence skips the whole order, even when
    // somebody manually left only part of that order's product rows in Sheet.
    const insertion = exists
      ? null
      : planChronologicalOrderInsert(simulatedValues, order);
    const item = {
      orderId: order.orderId,
      orderNo,
      orderDate: order.orderDate,
      orderTime: order.orderedAt?.slice(11) || null,
      orderedAt: order.orderedAt ?? order.orderDate,
      productRows: Math.max(order.products.length, order.trackings.length, 1),
      displayedDate: insertion?.displayedDate ?? '',
      includesDateSeparator: insertion?.includesDateSeparator ?? false,
      status: exists ? 'SHEET_ORDER_EXISTS_SKIP_ENTIRE_ORDER' : 'READY_TO_INSERT',
    } satisfies RecentSevenDayPlanItem;
    if (!exists) {
      simulatedValues = insertion!.expectedValues;
    }
    return item;
  });
  const pendingItems = items.filter((item) => item.status === 'READY_TO_INSERT');
  return {
    range,
    spreadsheetTitle: sheetState.spreadsheetTitle || spreadsheetTitleFallback || spreadsheetId,
    visibleSheet: GOOGLE_VISIBLE_SHEET_TITLE,
    eligibleOrders: items.length,
    existingOrders: items.filter((item) => item.status === 'SHEET_ORDER_EXISTS_SKIP_ENTIRE_ORDER').length,
    pendingOrders: pendingItems.length,
    pendingRows: pendingItems
      .reduce((sum, item) => sum + item.productRows, 0),
    lastEffectiveSheetDate: sheetState.lastEffectiveSheetDate,
    hasExistingBusinessRows: sheetState.hasExistingBusinessRows,
    pendingDateLabels: pendingItems.filter((item) => item.displayedDate !== '').length,
    pendingDateSeparators: pendingItems.filter((item) => item.includesDateSeparator).length,
    pendingAppendRows: pendingItems.reduce(
      (sum, item) => sum + item.productRows + (item.includesDateSeparator ? 1 : 0),
      0,
    ),
    pendingDates: [...new Set(pendingItems.map((item) => item.orderDate))],
    visibleSnapshotHash: sheetState.snapshotHash,
    planFingerprint: buildPlanFingerprint({
      range,
      spreadsheetId,
      orders,
      items,
      sheetState,
    }),
    items,
  };
}

export async function previewRecentSevenDaySheetUpload(input?: {
  now?: Date;
  db?: Database.Database;
  adapter?: GoogleSheetsAdapter;
  timing?: RecentSevenDayTimingOptions;
}): Promise<RecentSevenDayPreview> {
  const settings = readLocalSettings();
  if (!settings?.spreadsheetId) throw blocked('尚未设置目标 Google Sheets 链接');
  const range = buildMalaysiaRecentSevenDayRange(input?.now);
  const db = input?.db ?? getDb();
  const adapter = input?.adapter ?? getGoogleSheetsAdapter();
  const orders = buildRecentSevenDayEligibleOrders(range, db);
  const sheetState = await readSheetOrderIds(adapter, settings.spreadsheetId, {
    stage: 'READ_BASELINE',
    orderNo: null,
    timing: input?.timing,
  });
  return buildRecentSevenDayPreview({
    range,
    spreadsheetId: settings.spreadsheetId,
    spreadsheetTitleFallback: settings.spreadsheetTitle,
    orders,
    sheetState,
  });
}

function baselineReadStoppedResult(input: {
  range: OrderedCalendarRange;
  orders: ProductDataOrder[];
  evidence: RecentSevenDayFailureEvidence;
}): RecentSevenDayUploadResult {
  return {
    status: 'STOPPED',
    range: input.range,
    eligibleOrders: input.orders.length,
    skippedOrders: 0,
    uploadedOrders: 0,
    uploadedRows: 0,
    failedOrUnconfirmedOrders: 1,
    eligibleOrderNos: input.orders.map((order) => order.orderNo),
    skippedOrderNos: [],
    uploadedOrderNos: [],
    failedOrderNos: [],
    confirmedByReadbackOrderNos: [],
    ...failureSummary([input.evidence]),
    message: 'Google Sheets API 配额暂时繁忙；读取上传基线无法在限定次数内完成（RESOURCE_EXHAUSTED），已安全停止且未写入。',
  };
}

async function executeRecentSevenDaySheetUploadUnlocked(input: {
  planFingerprint: string;
  now?: Date;
  db?: Database.Database;
  adapter?: GoogleSheetsAdapter;
  onProgress?: (progress: RecentSevenDayProgress) => void;
  timing?: RecentSevenDayTimingOptions;
}): Promise<RecentSevenDayUploadResult> {
  const settings = readLocalSettings();
  if (!settings?.spreadsheetId) throw blocked('尚未设置目标 Google Sheets 链接');
  const db = input.db ?? getDb();
  const adapter = input.adapter ?? getGoogleSheetsAdapter();
  const range = buildMalaysiaRecentSevenDayRange(input.now);
  const orders = buildRecentSevenDayEligibleOrders(range, db);
  const emitProgress = (
    current: number,
    total: number,
    orderNo: string | null,
    quotaBackoff: RecentSevenDayProgress['quotaBackoff'] = null,
  ) => input.onProgress?.({ current, total, orderNo, quotaBackoff });
  const baselineRetryContext: ReadRetryContext = {
    stage: 'READ_BASELINE',
    orderNo: null,
    timing: input.timing,
    onBackoff: (backoff) => emitProgress(0, 0, null, backoff),
  };
  let sheetContext: SheetReadContext;
  let baseline: SheetOrderIdState;
  try {
    sheetContext = await readSheetContext(adapter, settings.spreadsheetId, baselineRetryContext);
    baseline = await readSheetOrderIdsWithContext(
      adapter,
      settings.spreadsheetId,
      sheetContext,
      baselineRetryContext,
    );
  } catch (error) {
    if (error instanceof GoogleSheetsApiError && error.status === 429) {
      return baselineReadStoppedResult({
        range,
        orders,
        evidence: baselineQuotaFailure(error),
      });
    }
    throw error;
  }
  const preview = buildRecentSevenDayPreview({
    range,
    spreadsheetId: settings.spreadsheetId,
    spreadsheetTitleFallback: settings.spreadsheetTitle,
    orders,
    sheetState: baseline,
  });
  if (!input.planFingerprint || input.planFingerprint !== preview.planFingerprint) {
    throw blocked('Google Sheet 或最近 7 天候选资料已变化，请重新预览');
  }
  const orderById = new Map(orders.map((order) => [order.orderId, order]));
  const pending = preview.items.filter((item) => item.status === 'READY_TO_INSERT');
  const skipped = preview.items.filter((item) => item.status === 'SHEET_ORDER_EXISTS_SKIP_ENTIRE_ORDER');
  const uploadedOrderNos: string[] = [];
  const confirmedByReadbackOrderNos: string[] = [];
  const diagnostics: RecentSevenDayFailureEvidence[] = [];
  let uploadedRows = 0;
  let confirmedCurrentState = baseline;

  if (pending.length === 0) {
    return {
      status: 'NO_CHANGES',
      range,
      eligibleOrders: preview.eligibleOrders,
      skippedOrders: skipped.length,
      uploadedOrders: 0,
      uploadedRows: 0,
      failedOrUnconfirmedOrders: 0,
      eligibleOrderNos: preview.items.map((item) => item.orderNo),
      skippedOrderNos: skipped.map((item) => item.orderNo),
      uploadedOrderNos: [],
      failedOrderNos: [],
      confirmedByReadbackOrderNos: [],
      ...failureSummary([]),
      message: '最近 7 天符合条件的订单均已存在于 Google Sheet，无需上传。',
    };
  }

  emitProgress(0, pending.length, null);
  for (let index = 0; index < pending.length; index += 1) {
    const item = pending[index];
    const order = orderById.get(item.orderId);
    if (!order) throw blocked(`订单 ${item.orderNo} 已不在当前资格集合`);
    const insertion = planChronologicalOrderInsert(confirmedCurrentState.values, order);
    if (
      insertion.status !== 'READY_TO_INSERT'
      || insertion.displayedDate !== item.displayedDate
      || insertion.includesDateSeparator !== item.includesDateSeparator
    ) {
      throw blocked(`订单 ${item.orderNo} 的日期分组计划已变化，请重新预览`);
    }
    const expectedAfterHash = hashVisibleSnapshot(insertion.expectedValues);
    emitProgress(index, pending.length, item.orderNo);
    let writeFailure: RecentSevenDayFailureEvidence | null = null;
    try {
      await adapter.batchUpdate(settings.spreadsheetId, {
        requests: buildAtomicInsertRequests({
          sheetId: sheetContext.visibleSheetId,
          plan: insertion,
        }),
      });
    } catch (error) {
      writeFailure = sanitizedWriteFailure(error, item.orderNo);
    }
    const postWriteReadDelayMs = Math.max(0, input.timing?.postWriteReadDelayMs ?? 0);
    if (postWriteReadDelayMs > 0) {
      await (input.timing?.sleep ?? sleep)(postWriteReadDelayMs);
    }
    let readback: SheetOrderIdState | null = null;
    let verificationFailure: RecentSevenDayFailureEvidence | null = null;
    try {
      readback = await readSheetOrderIdsWithContext(
        adapter,
        settings.spreadsheetId,
        sheetContext,
        {
          stage: 'POST_WRITE_READBACK',
          orderNo: item.orderNo,
          timing: input.timing,
          onBackoff: (backoff) => emitProgress(index, pending.length, item.orderNo, backoff),
        },
      );
    } catch (error) {
      verificationFailure = sanitizedReadbackFailure(error, item.orderNo);
    }
    if (readback) {
      try {
        parseStrictVisibleLayout(readback.values);
      } catch {
        verificationFailure = layoutFailure(item.orderNo);
      }
    }
    if (readback && !verificationFailure && readback.snapshotHash !== expectedAfterHash) {
      verificationFailure = snapshotMismatch(item.orderNo);
    }
    if (!readback || verificationFailure) {
      const stopDiagnostics = [writeFailure, verificationFailure].filter(
        (entry): entry is RecentSevenDayFailureEvidence => entry != null,
      );
      const codes = stopDiagnostics.map((entry) => entry.code).join(' / ');
      return {
        status: 'STOPPED',
        range,
        eligibleOrders: preview.eligibleOrders,
        skippedOrders: skipped.length,
        uploadedOrders: uploadedOrderNos.length,
        uploadedRows,
        failedOrUnconfirmedOrders: 1,
        eligibleOrderNos: preview.items.map((entry) => entry.orderNo),
        skippedOrderNos: skipped.map((entry) => entry.orderNo),
        uploadedOrderNos,
        failedOrderNos: [item.orderNo],
        confirmedByReadbackOrderNos,
        ...failureSummary([...diagnostics, ...stopDiagnostics]),
        message: `订单 ${item.orderNo} 插入结果无法确认（${codes}），已停止后续订单；系统不会自动重试。`,
      };
    }
    if (writeFailure) {
      writeFailure.confirmedByReadback = true;
      diagnostics.push(writeFailure);
      confirmedByReadbackOrderNos.push(item.orderNo);
    }
    uploadedOrderNos.push(item.orderNo);
    uploadedRows += insertion.productRowCount;
    confirmedCurrentState = readback;
    emitProgress(index + 1, pending.length, item.orderNo);
  }

  const finalState = confirmedCurrentState;
  const missing = uploadedOrderNos.filter((orderNo) => !finalState.orderIds.has(orderNo));
  const duplicatedByThisRun = uploadedOrderNos.filter((orderNo) =>
    (finalState.orderIdCounts.get(orderNo) ?? 0) !== (baseline.orderIdCounts.get(orderNo) ?? 0) + 1);
  const skippedMissing = skipped.map((item) => item.orderNo)
    .filter((orderNo) => (finalState.orderIdCounts.get(orderNo) ?? 0) < 1);
  if (
    missing.length > 0
    || duplicatedByThisRun.length > 0
    || skippedMissing.length > 0
  ) {
    const failed = [...new Set([
      ...missing,
      ...duplicatedByThisRun,
      ...skippedMissing,
    ])];
    const verificationDiagnostics = [...diagnostics, snapshotMismatch(null)];
    return {
      status: 'GOOGLE_SHEET_UPLOAD_POST_VERIFY_FAILED',
      range,
      eligibleOrders: preview.eligibleOrders,
      skippedOrders: skipped.length,
      uploadedOrders: uploadedOrderNos.length,
      uploadedRows,
      failedOrUnconfirmedOrders: failed.length,
      eligibleOrderNos: preview.items.map((item) => item.orderNo),
      skippedOrderNos: skipped.map((item) => item.orderNo),
      uploadedOrderNos,
      failedOrderNos: failed,
      confirmedByReadbackOrderNos,
      ...failureSummary(verificationDiagnostics),
      message: `最终回读验证失败（${verificationDiagnostics.at(-1)!.code}）；不会写入本地成功记录，也不会自动重复批次。`,
    };
  }
  return {
    status: 'COMPLETED',
    range,
    eligibleOrders: preview.eligibleOrders,
    skippedOrders: skipped.length,
    uploadedOrders: uploadedOrderNos.length,
    uploadedRows,
    failedOrUnconfirmedOrders: 0,
    eligibleOrderNos: preview.items.map((item) => item.orderNo),
    skippedOrderNos: skipped.map((item) => item.orderNo),
    uploadedOrderNos,
    failedOrderNos: [],
    confirmedByReadbackOrderNos,
    ...failureSummary(diagnostics),
    message: '最近 7 天 PDF 产品资料上传完成。',
  };
}

export async function executeRecentSevenDaySheetUpload(
  input: Parameters<typeof executeRecentSevenDaySheetUploadUnlocked>[0],
): Promise<RecentSevenDayUploadResult> {
  return withGoogleSheetsUploadLock('recent-seven-day-google-sheets-sync', () =>
    executeRecentSevenDaySheetUploadUnlocked(input));
}

export const recentSevenDayTestHelpers = {
  safeOrderId,
  readSheetOrderIds,
};
