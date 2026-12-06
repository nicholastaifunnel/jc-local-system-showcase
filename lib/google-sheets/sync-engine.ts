import type Database from 'better-sqlite3';
import { getDb } from '@/lib/db';
import { buildProductDataOrders } from '@/lib/order-product-excel';
import {
  GOOGLE_SYNC_LOG_SHEET_TITLE,
  GOOGLE_VISIBLE_SHEET_TITLE,
  PRODUCT_DATA_HEADERS,
  headersMatchProductData,
  type ProductDataOrder,
} from '@/lib/product-data/canonical';
import type { GoogleSheetsAdapter, SheetCellValue } from './adapter';
import { getInjectedGoogleSheetsAdapter } from './adapter';
import { isGoogleSheetsFakeMode, isGoogleSheetsOAuthConfigured, readLocalSettings } from './config';
import { getGoogleSheetsAuthMode, hasGoogleSheetsAuth } from './auth';
import { getSharedFakeGoogleSheetsAdapter } from './fake-adapter';
import { HttpGoogleSheetsAdapter } from './http-adapter';
import {
  beginSyncRequest,
  completeSyncRequest,
  failSyncRequest,
  getSyncRequest,
} from './request-store';
import {
  assertPreviewMatchesConfirm,
  buildConfirmationIdempotencyKey,
  getPreview,
  hashVisibleSnapshot,
  savePreview,
} from './preview-store';
import {
  buildSyncLogLinesForOrder,
  buildSyncLogValues,
  parseSyncLogValues,
  syncLogSheetRange,
  type SyncLogOrderSnapshot,
} from './sync-log';
import { hasStoredTokens, readTokens } from './token-store';
import { hasImportedServiceAccount, readServiceAccountMetadata } from './service-account-store';
import { withGoogleSheetsUploadLock } from './upload-lock';
import {
  applyVisibleMutations,
  blockContainsLogisticsNumber,
  classifyVisibleOrder,
  estimatedRowsForOrder,
  hashVisibleOrderBlocks,
  parseVisibleOrderBlocks,
  validateVisibleDateGrouping,
  type VisibleReconcileStatus,
} from './visible-reconciliation';
import { isOnOrAfterGoogleSheetsVisibleHistoryCutoff } from './visible-history-policy';

export type SyncClassifyStatus =
  | 'NEW'
  | 'SKIPPED_EXISTING'
  | 'CHANGED_REVIEW_REQUIRED'
  | 'MISSING_VISIBLE_REUPLOAD'
  | 'LOG_REPAIR'
  | 'PARTIAL_REVIEW_REQUIRED'
  | 'AMBIGUOUS_NEEDS_REVIEW'
  | 'PRE_CUTOFF_EXCLUDED';

export interface SyncPreviewItem {
  orderId: number;
  orderNo: string;
  orderDate: string;
  orderTime: string | null;
  orderedAt: string;
  status: SyncClassifyStatus;
  reconcileStatus: VisibleReconcileStatus | 'PRE_CUTOFF_EXCLUDED';
  payloadHash: string;
  existingHash?: string;
  changedFields?: string[];
  estimatedRows: number;
}

export interface SyncPreviewResult {
  previewId: string;
  planFingerprint: string;
  spreadsheetId: string;
  spreadsheetTitle: string;
  visibleSheet: string;
  selectedCount: number;
  estimatedDataRows: number;
  newCount: number;
  skippedCount: number;
  changedCount: number;
  missingVisibleCount: number;
  logRepairCount: number;
  partialCount: number;
  ambiguousCount: number;
  items: SyncPreviewItem[];
}

export interface SyncExecuteResult {
  requestKey: string;
  status: 'COMPLETED' | 'WRITE_UNVERIFIED' | 'REUSED';
  uploadedOrders: number;
  uploadedRows: number;
  updatedOrders: number;
  updatedRows: number;
  skippedOrders: number;
  changedNotUpdated: number;
  missingRestoredOrders: number;
  missingRestoredRows: number;
  logRepairedOrders: number;
  ambiguousOrders: number;
  failedOrders: number;
  writeUnverified: boolean;
  spreadsheetId: string;
  spreadsheetTitle: string;
  message: string;
}

const MAX_SAFE_CELLS = 50_000;
const VISIBLE_FULL_CLEAR_RANGE = `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A:G`;

export function getGoogleSheetsAdapter(options?: {
  allowUnverifiedServiceAccount?: boolean;
  forceMode?: 'service_account' | 'oauth';
}): GoogleSheetsAdapter {
  const injected = getInjectedGoogleSheetsAdapter();
  if (injected) return injected;
  if (isGoogleSheetsFakeMode()) return getSharedFakeGoogleSheetsAdapter();
  return new HttpGoogleSheetsAdapter({
    authMode: options?.forceMode,
    allowUnverifiedServiceAccount: options?.allowUnverifiedServiceAccount,
  });
}

function toUiStatus(status: VisibleReconcileStatus): SyncClassifyStatus {
  switch (status) {
    case 'NEW_ORDER':
      return 'NEW';
    case 'EXACT_VISIBLE_MATCH':
      return 'SKIPPED_EXISTING';
    case 'MISSING_VISIBLE_ORDER':
      return 'MISSING_VISIBLE_REUPLOAD';
    case 'VISIBLE_ORDER_CHANGED':
      return 'CHANGED_REVIEW_REQUIRED';
    case 'VISIBLE_ORDER_PARTIAL':
      return 'PARTIAL_REVIEW_REQUIRED';
    case 'VISIBLE_DUPLICATE_AMBIGUOUS':
      return 'AMBIGUOUS_NEEDS_REVIEW';
    case 'LOG_MISSING_BUT_VISIBLE':
      return 'LOG_REPAIR';
    default:
      return 'CHANGED_REVIEW_REQUIRED';
  }
}

async function ensureManagedSheets(adapter: GoogleSheetsAdapter, spreadsheetId: string): Promise<{
  title: string;
  sheetTitles: string[];
}> {
  const meta = await adapter.getSpreadsheet(spreadsheetId);
  const titles = new Set(meta.sheetTitles);
  const requests: unknown[] = [];
  if (!titles.has(GOOGLE_VISIBLE_SHEET_TITLE)) {
    requests.push({
      addSheet: {
        properties: {
          title: GOOGLE_VISIBLE_SHEET_TITLE,
          gridProperties: { frozenRowCount: 1 },
        },
      },
    });
  }
  if (!titles.has(GOOGLE_SYNC_LOG_SHEET_TITLE)) {
    requests.push({
      addSheet: {
        properties: {
          title: GOOGLE_SYNC_LOG_SHEET_TITLE,
          hidden: true,
        },
      },
    });
  }
  if (requests.length > 0) {
    await adapter.batchUpdate(spreadsheetId, { requests });
  }
  const refreshed = await adapter.getSpreadsheet(spreadsheetId);
  return { title: refreshed.title, sheetTitles: refreshed.sheetTitles };
}

/** Read-only: preview must never create sheets or write. */
async function requireManagedSheets(adapter: GoogleSheetsAdapter, spreadsheetId: string): Promise<{
  title: string;
  sheetTitles: string[];
}> {
  const meta = await adapter.getSpreadsheet(spreadsheetId);
  const titles = new Set(meta.sheetTitles);
  if (!titles.has(GOOGLE_VISIBLE_SHEET_TITLE) || !titles.has(GOOGLE_SYNC_LOG_SHEET_TITLE)) {
    throw new Error('目标表尚未初始化 JC产品资料 / _JC_SYNC_LOG。请先点击「测试连接」初始化分页，再预览上传。');
  }
  return { title: meta.title, sheetTitles: meta.sheetTitles };
}

async function readSheetState(
  adapter: GoogleSheetsAdapter,
  spreadsheetId: string,
  options?: { allowCreateSheets?: boolean },
): Promise<{
  snapshots: SyncLogOrderSnapshot[];
  visibleValues: SheetCellValue[][];
  visibleEmpty: boolean;
}> {
  if (options?.allowCreateSheets) {
    await ensureManagedSheets(adapter, spreadsheetId);
  } else {
    await requireManagedSheets(adapter, spreadsheetId);
  }
  const visible = await adapter.getValues(spreadsheetId, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A:G`);
  const visibleValues = visible.values ?? [];
  const visibleEmpty = visibleValues.length === 0
    || visibleValues.every((row) => row.every((cell) => cell === null || cell === undefined || String(cell).trim() === ''));
  if (!visibleEmpty && !headersMatchProductData(visibleValues[0] ?? [])) {
    throw new Error('JC产品资料分页的表头与系统规格不一致，请先人工检查。');
  }

  let logValues: SheetCellValue[][] = [];
  try {
    const log = await adapter.getValues(spreadsheetId, syncLogSheetRange());
    logValues = log.values ?? [];
  } catch {
    throw new Error('_JC_SYNC_LOG 无法读取，禁止继续同步。');
  }

  const logEmpty = logValues.length === 0
    || logValues.every((row) => row.every((cell) => cell === null || cell === undefined || String(cell).trim() === ''));
  // Visible presence is source of truth. Empty log with visible data is repairable, not a hard block.
  const snapshots = logEmpty ? [] : parseSyncLogValues(logValues);
  return { snapshots, visibleValues, visibleEmpty };
}

function classifySelectedOrders(
  orders: ProductDataOrder[],
  visibleValues: SheetCellValue[][],
  snapshots: SyncLogOrderSnapshot[],
): SyncPreviewItem[] {
  const blocks = parseVisibleOrderBlocks(visibleValues);
  const byId = new Map(snapshots.map((snapshot) => [snapshot.orderId, snapshot]));
  return orders.map((order) => {
    const prior = byId.get(order.orderId);
    const classified = classifyVisibleOrder({
      order,
      blocks,
      logPresent: Boolean(prior),
      logHash: prior?.payloadHash,
    });
    if (!isOnOrAfterGoogleSheetsVisibleHistoryCutoff(order.orderDate)) {
      return {
        orderId: order.orderId,
        orderNo: order.orderNo,
        orderDate: order.orderDate,
        orderTime: order.orderedAt?.slice(11) || null,
        orderedAt: order.orderedAt ?? order.orderDate,
        status: 'PRE_CUTOFF_EXCLUDED' as const,
        reconcileStatus: 'PRE_CUTOFF_EXCLUDED' as const,
        payloadHash: classified.payloadHash,
        existingHash: classified.existingHash,
        changedFields: classified.changedFields,
        estimatedRows: classified.estimatedRows,
      };
    }
    return {
      orderId: order.orderId,
      orderNo: order.orderNo,
      orderDate: order.orderDate,
      orderTime: order.orderedAt?.slice(11) || null,
      orderedAt: order.orderedAt ?? order.orderDate,
      status: toUiStatus(classified.status),
      reconcileStatus: classified.status,
      payloadHash: classified.payloadHash,
      existingHash: classified.existingHash,
      changedFields: classified.changedFields,
      estimatedRows: classified.estimatedRows,
    };
  });
}

export async function previewGoogleSheetsSync(input: {
  orderDate: string;
  orderIds: number[];
  db?: Database.Database;
  adapter?: GoogleSheetsAdapter;
}): Promise<SyncPreviewResult> {
  const settings = readLocalSettings();
  if (!settings?.spreadsheetId) throw new Error('尚未设置目标 Google Sheets 链接');
  const adapter = input.adapter ?? getGoogleSheetsAdapter();
  const db = input.db ?? getDb();
  const orders = buildProductDataOrders(input.orderDate, input.orderIds, db, {
    trackingMode: 'google_sheets_courier_only',
  });
  const meta = await requireManagedSheets(adapter, settings.spreadsheetId);
  const state = await readSheetState(adapter, settings.spreadsheetId, { allowCreateSheets: false });
  const items = classifySelectedOrders(orders, state.visibleValues, state.snapshots);

  const writable = items.filter((item) => (
    item.status === 'NEW'
    || item.status === 'MISSING_VISIBLE_REUPLOAD'
    || item.status === 'CHANGED_REVIEW_REQUIRED'
    || item.status === 'PARTIAL_REVIEW_REQUIRED'
  ));

  const stored = savePreview({
    spreadsheetId: settings.spreadsheetId,
    visibleSheet: GOOGLE_VISIBLE_SHEET_TITLE,
    orderDate: input.orderDate,
    orderIds: input.orderIds,
    visibleSnapshotHash: hashVisibleSnapshot(state.visibleValues),
    items,
  });

  return {
    previewId: stored.previewId,
    planFingerprint: stored.planFingerprint,
    spreadsheetId: settings.spreadsheetId,
    spreadsheetTitle: meta.title || settings.spreadsheetTitle,
    visibleSheet: GOOGLE_VISIBLE_SHEET_TITLE,
    selectedCount: orders.length,
    estimatedDataRows: writable.reduce((sum, item) => sum + item.estimatedRows, 0),
    newCount: items.filter((item) => item.status === 'NEW').length,
    skippedCount: items.filter((item) => (
      item.status === 'SKIPPED_EXISTING' || item.status === 'PRE_CUTOFF_EXCLUDED'
    )).length,
    changedCount: items.filter((item) => (
      item.status === 'CHANGED_REVIEW_REQUIRED' || item.status === 'PARTIAL_REVIEW_REQUIRED'
    )).length,
    missingVisibleCount: items.filter((item) => item.status === 'MISSING_VISIBLE_REUPLOAD').length,
    logRepairCount: items.filter((item) => item.status === 'LOG_REPAIR').length,
    partialCount: items.filter((item) => item.status === 'PARTIAL_REVIEW_REQUIRED').length,
    ambiguousCount: items.filter((item) => item.status === 'AMBIGUOUS_NEEDS_REVIEW').length,
    items,
  };
}

function nextDateSequence(snapshots: SyncLogOrderSnapshot[], orderDate: string): number {
  const sameDay = snapshots.filter((snapshot) => snapshot.orderDate === orderDate);
  if (sameDay.length === 0) return 1;
  return Math.max(...sameDay.map((snapshot) => snapshot.dateSequence)) + 1;
}

function snapshotFromOrder(input: {
  order: ProductDataOrder;
  payloadHash: string;
  dateSequence: number;
  firstSyncedAt: string;
  lastSyncedAt: string;
}): SyncLogOrderSnapshot {
  const lines = buildSyncLogLinesForOrder({
    order: input.order,
    payloadHash: input.payloadHash,
    dateSequence: input.dateSequence,
    firstSyncedAt: input.firstSyncedAt,
    lastSyncedAt: input.lastSyncedAt,
  });
  return {
    orderId: input.order.orderId,
    orderNumber: input.order.orderNo,
    orderDate: input.order.orderDate,
    dateSequence: input.dateSequence,
    payloadHash: input.payloadHash,
    firstSyncedAt: input.firstSyncedAt,
    lastSyncedAt: input.lastSyncedAt,
    order: input.order,
    lines,
  };
}

async function writeVisibleReconciled(
  adapter: GoogleSheetsAdapter,
  spreadsheetId: string,
  previousRowCount: number,
  nextValues: SheetCellValue[][],
): Promise<void> {
  const cellCount = nextValues.length * 7;
  if (cellCount > MAX_SAFE_CELLS) {
    throw new Error(`本次同步预估单元格数量过大（${cellCount}），已在写入前阻断，避免部分写入。`);
  }
  // Never clear the entire visible sheet. Write reconciled grid, then clear only trailing leftover rows.
  await adapter.updateValues(spreadsheetId, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A1`, nextValues, {
    valueInputOption: 'RAW',
  });
  if (previousRowCount > nextValues.length) {
    await adapter.clearValues(
      spreadsheetId,
      `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A${nextValues.length + 1}:G${previousRowCount}`,
    );
  }
}

async function writeSyncLogSnapshots(
  adapter: GoogleSheetsAdapter,
  spreadsheetId: string,
  snapshots: SyncLogOrderSnapshot[],
): Promise<void> {
  const logValues = buildSyncLogValues(snapshots);
  const cellCount = logValues.length * 14;
  if (cellCount > MAX_SAFE_CELLS) {
    throw new Error(`同步记录预估单元格数量过大（${cellCount}），已在写入前阻断。`);
  }
  await adapter.clearValues(spreadsheetId, syncLogSheetRange());
  await adapter.updateValues(spreadsheetId, `'${GOOGLE_SYNC_LOG_SHEET_TITLE}'!A1`, logValues, {
    valueInputOption: 'RAW',
  });
  const meta = await adapter.getSpreadsheet(spreadsheetId);
  const visibleMeta = meta.sheets.find((sheet) => sheet.title === GOOGLE_VISIBLE_SHEET_TITLE);
  const logMeta = meta.sheets.find((sheet) => sheet.title === GOOGLE_SYNC_LOG_SHEET_TITLE);
  const requests: unknown[] = [];
  if (visibleMeta) {
    requests.push({
      updateSheetProperties: {
        properties: {
          sheetId: visibleMeta.sheetId,
          gridProperties: { frozenRowCount: 1 },
        },
        fields: 'gridProperties.frozenRowCount',
      },
    });
  }
  if (logMeta) {
    requests.push({
      updateSheetProperties: {
        properties: {
          sheetId: logMeta.sheetId,
          hidden: true,
        },
        fields: 'hidden',
      },
    });
  }
  if (requests.length > 0) {
    await adapter.batchUpdate(spreadsheetId, { requests });
  }
}

async function verifyVisibleOrders(
  adapter: GoogleSheetsAdapter,
  spreadsheetId: string,
  expectedOrders: ProductDataOrder[],
  previousValues: SheetCellValue[][],
): Promise<boolean> {
  try {
    const visible = await adapter.getValues(spreadsheetId, `'${GOOGLE_VISIBLE_SHEET_TITLE}'!A:G`);
    const values = visible.values ?? [];
    if (!headersMatchProductData(values[0] ?? [])) return false;
    const blocks = parseVisibleOrderBlocks(values);
    const layout = validateVisibleDateGrouping(values);
    if (!layout.ok) return false;

    const expectedNos = new Set(expectedOrders.map((order) => order.orderNo));
    for (const order of expectedOrders) {
      const matches = blocks.filter((block) => block.orderNo === order.orderNo);
      if (matches.length !== 1) return false;
      const block = matches[0];
      if (block.orderDate !== order.orderDate) return false;
      if (blockContainsLogisticsNumber(block)) return false;
      const classified = classifyVisibleOrder({
        order,
        blocks,
        logPresent: true,
      });
      if (classified.status !== 'EXACT_VISIBLE_MATCH' && classified.status !== 'LOG_MISSING_BUT_VISIBLE') {
        return false;
      }
    }

    // Unselected orders must keep the same canonical hash and relative uniqueness.
    const beforeBlocks = parseVisibleOrderBlocks(previousValues);
    const beforeHashes = hashVisibleOrderBlocks(beforeBlocks);
    const afterHashes = hashVisibleOrderBlocks(blocks);
    for (const before of beforeBlocks) {
      if (expectedNos.has(before.orderNo)) continue;
      const afterMatches = blocks.filter((block) => block.orderNo === before.orderNo);
      if (afterMatches.length !== 1) return false;
      if (beforeHashes.get(before.orderNo) !== afterHashes.get(before.orderNo)) return false;
      if (afterMatches[0].orderDate !== before.orderDate) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function executeGoogleSheetsSyncUnlocked(input: {
  orderDate: string;
  orderIds: number[];
  updateOrderIds?: number[];
  previewId: string;
  planFingerprint: string;
  confirmationRequestId: string;
  db?: Database.Database;
  adapter?: GoogleSheetsAdapter;
}): Promise<SyncExecuteResult> {
  const settings = readLocalSettings();
  if (!settings?.spreadsheetId) throw new Error('尚未设置目标 Google Sheets 链接');
  if (!input.previewId?.trim()) throw new Error('缺少 previewId，请重新预览后确认上传');
  if (!input.planFingerprint?.trim()) throw new Error('缺少 planFingerprint，请重新预览后确认上传');
  if (!input.confirmationRequestId?.trim()) throw new Error('缺少 confirmationRequestId，请重新预览后确认上传');

  const adapter = input.adapter ?? getGoogleSheetsAdapter();
  const db = input.db ?? getDb();
  const updateSet = new Set(input.updateOrderIds ?? []);
  const selectedIds = [...new Set(input.orderIds)];

  const storedPreview = getPreview(input.previewId);
  if (!storedPreview) {
    throw new Error('预览已过期或不存在，请重新预览');
  }
  assertPreviewMatchesConfirm({
    preview: storedPreview,
    previewId: input.previewId,
    planFingerprint: input.planFingerprint,
    confirmationRequestId: input.confirmationRequestId,
    spreadsheetId: settings.spreadsheetId,
    orderDate: input.orderDate,
    orderIds: selectedIds,
  });

  const requestKey = buildConfirmationIdempotencyKey({
    previewId: input.previewId,
    confirmationRequestId: input.confirmationRequestId,
    planFingerprint: input.planFingerprint,
    updateOrderIds: [...updateSet],
  });

  const existingRequest = getSyncRequest(requestKey);
  if (existingRequest?.state === 'COMPLETED') {
    return {
      ...(existingRequest.result as SyncExecuteResult),
      requestKey,
      status: 'REUSED',
      message: '已恢复相同请求的原结果（未再次写入）',
    };
  }
  if (existingRequest?.state === 'RUNNING') {
    throw new Error('相同同步请求正在执行中，请稍候');
  }
  beginSyncRequest(requestKey);

  try {
    const meta = await ensureManagedSheets(adapter, settings.spreadsheetId);
    const state = await readSheetState(adapter, settings.spreadsheetId, { allowCreateSheets: true });
    const currentSnapshotHash = hashVisibleSnapshot(state.visibleValues);
    if (currentSnapshotHash !== storedPreview.visibleSnapshotHash) {
      throw new Error('可见资料已变化，请重新预览');
    }

    const orders = buildProductDataOrders(input.orderDate, selectedIds, db, {
      trackingMode: 'google_sheets_courier_only',
    });
    const items = classifySelectedOrders(orders, state.visibleValues, state.snapshots);
    // Guard: live classification must still match the preview plan.
    for (const previewItem of storedPreview.items) {
      const live = items.find((item) => item.orderId === previewItem.orderId);
      if (!live || live.reconcileStatus !== previewItem.reconcileStatus || live.payloadHash !== previewItem.payloadHash) {
        throw new Error('同步计划与当前可见资料不一致，请重新预览');
      }
    }
    const orderById = new Map(orders.map((order) => [order.orderId, order]));
    const snapshotMap = new Map(state.snapshots.map((snapshot) => [snapshot.orderId, snapshot]));
    const now = new Date().toISOString();

    let uploadedOrders = 0;
    let uploadedRows = 0;
    let updatedOrders = 0;
    let updatedRows = 0;
    let skippedOrders = 0;
    let changedNotUpdated = 0;
    let missingRestoredOrders = 0;
    let missingRestoredRows = 0;
    let logRepairedOrders = 0;
    let ambiguousOrders = 0;

    const visibleWrites: Array<{ order: ProductDataOrder; mode: 'insert' | 'replace' }> = [];
    const logUpdates: ProductDataOrder[] = [];
    const verifyOrders: ProductDataOrder[] = [];

    for (const item of items) {
      const order = orderById.get(item.orderId);
      if (!order) continue;
      const prior = snapshotMap.get(order.orderId);

      switch (item.reconcileStatus) {
        case 'PRE_CUTOFF_EXCLUDED':
          // Retired visible history remains in DB/log for audit, but is never
          // restored to JC产品资料 by a normal selected-order sync.
          skippedOrders += 1;
          break;
        case 'EXACT_VISIBLE_MATCH':
          skippedOrders += 1;
          break;
        case 'LOG_MISSING_BUT_VISIBLE': {
          const dateSequence = prior?.dateSequence ?? nextDateSequence([...snapshotMap.values()], order.orderDate);
          snapshotMap.set(order.orderId, snapshotFromOrder({
            order,
            payloadHash: item.payloadHash,
            dateSequence,
            firstSyncedAt: prior?.firstSyncedAt || now,
            lastSyncedAt: now,
          }));
          logRepairedOrders += 1;
          logUpdates.push(order);
          break;
        }
        case 'NEW_ORDER': {
          visibleWrites.push({ order, mode: 'insert' });
          const dateSequence = nextDateSequence([...snapshotMap.values()], order.orderDate);
          snapshotMap.set(order.orderId, snapshotFromOrder({
            order,
            payloadHash: item.payloadHash,
            dateSequence,
            firstSyncedAt: now,
            lastSyncedAt: now,
          }));
          uploadedOrders += 1;
          uploadedRows += estimatedRowsForOrder(order);
          verifyOrders.push(order);
          logUpdates.push(order);
          break;
        }
        case 'MISSING_VISIBLE_ORDER': {
          // Only selected orders reach this path — never restore unselected history.
          visibleWrites.push({ order, mode: 'insert' });
          const dateSequence = prior?.dateSequence ?? nextDateSequence([...snapshotMap.values()], order.orderDate);
          snapshotMap.set(order.orderId, snapshotFromOrder({
            order,
            payloadHash: item.payloadHash,
            dateSequence,
            firstSyncedAt: prior?.firstSyncedAt || now,
            lastSyncedAt: now,
          }));
          missingRestoredOrders += 1;
          missingRestoredRows += estimatedRowsForOrder(order);
          verifyOrders.push(order);
          logUpdates.push(order);
          break;
        }
        case 'VISIBLE_ORDER_CHANGED':
        case 'VISIBLE_ORDER_PARTIAL': {
          if (!updateSet.has(order.orderId)) {
            changedNotUpdated += 1;
            break;
          }
          visibleWrites.push({ order, mode: 'replace' });
          const dateSequence = prior?.dateSequence ?? nextDateSequence([...snapshotMap.values()], order.orderDate);
          snapshotMap.set(order.orderId, snapshotFromOrder({
            order,
            payloadHash: item.payloadHash,
            dateSequence,
            firstSyncedAt: prior?.firstSyncedAt || now,
            lastSyncedAt: now,
          }));
          updatedOrders += 1;
          updatedRows += estimatedRowsForOrder(order);
          verifyOrders.push(order);
          logUpdates.push(order);
          break;
        }
        case 'VISIBLE_DUPLICATE_AMBIGUOUS':
          ambiguousOrders += 1;
          break;
        default:
          changedNotUpdated += 1;
          break;
      }
    }

    if (visibleWrites.length > 0) {
      const previousValues = state.visibleValues.length > 0
        ? state.visibleValues
        : [PRODUCT_DATA_HEADERS.slice()];
      const previousRowCount = previousValues.length;
      const nextValues = applyVisibleMutations({
        values: previousValues,
        writes: visibleWrites,
      });
      await writeVisibleReconciled(adapter, settings.spreadsheetId, previousRowCount, nextValues);
      const ok = await verifyVisibleOrders(
        adapter,
        settings.spreadsheetId,
        verifyOrders,
        previousValues,
      );
      if (!ok) {
        const result: SyncExecuteResult = {
          requestKey,
          status: 'WRITE_UNVERIFIED',
          uploadedOrders,
          uploadedRows,
          updatedOrders,
          updatedRows,
          skippedOrders,
          changedNotUpdated,
          missingRestoredOrders,
          missingRestoredRows,
          logRepairedOrders: 0,
          ambiguousOrders,
          failedOrders: 0,
          writeUnverified: true,
          spreadsheetId: settings.spreadsheetId,
          spreadsheetTitle: meta.title,
          message: '可见资料已提交写入，但写后读取验证无法确认。同步记录未更新。请先打开 Google Sheet 检查，系统不会自动重试。',
        };
        completeSyncRequest(requestKey, result);
        return result;
      }
    }

    if (logUpdates.length > 0) {
      const nextSnapshots = [...snapshotMap.values()].sort(
        (a, b) => a.orderDate.localeCompare(b.orderDate) || a.dateSequence - b.dateSequence || a.orderId - b.orderId,
      );
      await writeSyncLogSnapshots(adapter, settings.spreadsheetId, nextSnapshots);
    }

    const result: SyncExecuteResult = {
      requestKey,
      status: 'COMPLETED',
      uploadedOrders,
      uploadedRows,
      updatedOrders,
      updatedRows,
      skippedOrders,
      changedNotUpdated,
      missingRestoredOrders,
      missingRestoredRows,
      logRepairedOrders,
      ambiguousOrders,
      failedOrders: 0,
      writeUnverified: false,
      spreadsheetId: settings.spreadsheetId,
      spreadsheetTitle: meta.title,
      message: missingRestoredOrders > 0
        ? `同步完成（目标表缺失补回 ${missingRestoredOrders} 个订单）`
        : logRepairedOrders > 0 && uploadedOrders === 0 && updatedOrders === 0
          ? `同步记录已修复 ${logRepairedOrders} 个订单`
          : '同步完成',
    };
    completeSyncRequest(requestKey, result);
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    failSyncRequest(requestKey, message);
    throw error;
  }
}

export async function executeGoogleSheetsSync(
  input: Parameters<typeof executeGoogleSheetsSyncUnlocked>[0],
): Promise<SyncExecuteResult> {
  return withGoogleSheetsUploadLock('manual-google-sheets-sync', () =>
    executeGoogleSheetsSyncUnlocked(input));
}

/** Exported for test-connection — may create managed sheets (explicit user action). */
export async function ensureGoogleSheetsManagedTabs(adapter?: GoogleSheetsAdapter, spreadsheetId?: string) {
  const settings = readLocalSettings();
  const id = spreadsheetId ?? settings?.spreadsheetId;
  if (!id) throw new Error('尚未设置目标 Google Sheets 链接');
  return ensureManagedSheets(adapter ?? getGoogleSheetsAdapter(), id);
}

/** Exported for tests — ensures normal sync never targets a full visible clear range. */
export function isForbiddenFullVisibleClearRange(range: string): boolean {
  return range.replace(/\s/g, '') === VISIBLE_FULL_CLEAR_RANGE.replace(/\s/g, '');
}

export function getStatusSummary() {
  const settings = readLocalSettings();
  const tokens = readTokens();
  const serviceAccount = readServiceAccountMetadata();
  const authMode = getGoogleSheetsAuthMode();
  return {
    oauthConfigured: isGoogleSheetsOAuthConfigured() || isGoogleSheetsFakeMode(),
    oauthTokenStored: hasStoredTokens(),
    serviceAccountImported: hasImportedServiceAccount(),
    serviceAccountActive: authMode === 'service_account',
    credentialStatus: serviceAccount.credentialStatus,
    connectionStatus: serviceAccount.connectionStatus,
    serviceAccountEmail: serviceAccount.clientEmail,
    serviceAccountProjectId: serviceAccount.projectId,
    authMode,
    connected: hasGoogleSheetsAuth(),
    fakeMode: isGoogleSheetsFakeMode(),
    connectedEmail: authMode === 'service_account'
      ? serviceAccount.clientEmail
      : authMode === 'oauth' || authMode === 'fake'
        ? tokens?.email ?? settings?.connectedEmail ?? null
        : null,
    spreadsheetId: settings?.spreadsheetId ?? null,
    spreadsheetTitle: settings?.spreadsheetTitle ?? null,
    spreadsheetUrl: settings?.spreadsheetUrl ?? null,
    visibleSheet: GOOGLE_VISIBLE_SHEET_TITLE,
    syncLogSheet: GOOGLE_SYNC_LOG_SHEET_TITLE,
    managementNote: 'JC产品资料分页由 JC Local System 管理。可见分页是资料是否存在的依据；请不要手动修改 A:G。其他自定义资料请放在其他分页。',
  };
}
