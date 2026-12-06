import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { ensureGoogleSheetsAppDataDir, getGoogleSheetsAppDataDir } from './config';
import type { SheetCellValue } from './adapter';
import type { VisibleReconcileStatus } from './visible-reconciliation';

export const PREVIEW_PLAN_VERSION = 1;
export const PREVIEW_TTL_MS = 60 * 60 * 1000;

export interface StoredPreviewPlanItem {
  orderId: number;
  orderNo: string;
  orderDate: string;
  orderTime: string | null;
  orderedAt: string;
  status: string;
  reconcileStatus: VisibleReconcileStatus | 'PRE_CUTOFF_EXCLUDED';
  payloadHash: string;
  estimatedRows: number;
}

export interface StoredPreview {
  previewId: string;
  planFingerprint: string;
  spreadsheetId: string;
  visibleSheet: string;
  orderDate: string;
  orderIds: number[];
  visibleSnapshotHash: string;
  items: StoredPreviewPlanItem[];
  createdAt: string;
  expiresAt: string;
}

function storePath(): string {
  return path.join(getGoogleSheetsAppDataDir(), 'sync-previews.json');
}

function readAll(): Record<string, StoredPreview> {
  const file = storePath();
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, StoredPreview>;
  } catch {
    return {};
  }
}

function writeAll(data: Record<string, StoredPreview>): void {
  ensureGoogleSheetsAppDataDir();
  const file = storePath();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

export function hashVisibleSnapshot(values: SheetCellValue[][]): string {
  const canonical = JSON.stringify(values.map((row) => row.map((cell) => (
    cell === null || cell === undefined ? '' : cell
  ))));
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function buildPlanFingerprint(input: {
  spreadsheetId: string;
  visibleSheet: string;
  orderDate: string;
  orderIds: number[];
  visibleSnapshotHash: string;
  items: Array<{
    orderId: number;
    reconcileStatus: string;
    payloadHash: string;
    estimatedRows: number;
  }>;
}): string {
  const canonical = JSON.stringify({
    version: PREVIEW_PLAN_VERSION,
    spreadsheetId: input.spreadsheetId,
    visibleSheet: input.visibleSheet,
    orderDate: input.orderDate,
    orderIds: [...input.orderIds].sort((a, b) => a - b),
    visibleSnapshotHash: input.visibleSnapshotHash,
    items: [...input.items]
      .sort((a, b) => a.orderId - b.orderId)
      .map((item) => ({
        orderId: item.orderId,
        reconcileStatus: item.reconcileStatus,
        payloadHash: item.payloadHash,
        estimatedRows: item.estimatedRows,
      })),
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

/** Idempotency key for one confirmation attempt against one preview plan. */
export function buildConfirmationIdempotencyKey(input: {
  previewId: string;
  confirmationRequestId: string;
  planFingerprint: string;
  updateOrderIds: number[];
}): string {
  const canonical = JSON.stringify({
    previewId: input.previewId,
    confirmationRequestId: input.confirmationRequestId,
    planFingerprint: input.planFingerprint,
    updateOrderIds: [...input.updateOrderIds].sort((a, b) => a - b),
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function createPreviewId(): string {
  return crypto.randomUUID();
}

export function savePreview(input: {
  spreadsheetId: string;
  visibleSheet: string;
  orderDate: string;
  orderIds: number[];
  visibleSnapshotHash: string;
  items: StoredPreviewPlanItem[];
}): StoredPreview {
  const previewId = createPreviewId();
  const planItems: StoredPreviewPlanItem[] = input.items.map((item) => ({
    orderId: item.orderId,
    orderNo: item.orderNo,
    orderDate: item.orderDate,
    orderTime: item.orderTime,
    orderedAt: item.orderedAt,
    status: item.status,
    reconcileStatus: item.reconcileStatus,
    payloadHash: item.payloadHash,
    estimatedRows: item.estimatedRows,
  }));
  const planFingerprint = buildPlanFingerprint({
    spreadsheetId: input.spreadsheetId,
    visibleSheet: input.visibleSheet,
    orderDate: input.orderDate,
    orderIds: input.orderIds,
    visibleSnapshotHash: input.visibleSnapshotHash,
    items: planItems,
  });
  const now = Date.now();
  const record: StoredPreview = {
    previewId,
    planFingerprint,
    spreadsheetId: input.spreadsheetId,
    visibleSheet: input.visibleSheet,
    orderDate: input.orderDate,
    orderIds: [...input.orderIds],
    visibleSnapshotHash: input.visibleSnapshotHash,
    items: planItems,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + PREVIEW_TTL_MS).toISOString(),
  };
  const all = readAll();
  // Drop expired entries opportunistically.
  for (const [id, preview] of Object.entries(all)) {
    if (Date.parse(preview.expiresAt) <= now) delete all[id];
  }
  all[previewId] = record;
  writeAll(all);
  return record;
}

export function getPreview(previewId: string): StoredPreview | null {
  const all = readAll();
  const preview = all[previewId];
  if (!preview) return null;
  if (Date.parse(preview.expiresAt) <= Date.now()) {
    delete all[previewId];
    writeAll(all);
    return null;
  }
  return preview;
}

export function assertPreviewMatchesConfirm(input: {
  preview: StoredPreview;
  previewId: string;
  planFingerprint: string;
  confirmationRequestId: string;
  spreadsheetId: string;
  orderDate: string;
  orderIds: number[];
}): void {
  if (!input.confirmationRequestId || typeof input.confirmationRequestId !== 'string') {
    throw new Error('缺少 confirmationRequestId，请重新预览后确认上传');
  }
  if (input.preview.previewId !== input.previewId) {
    throw new Error('预览与确认请求不匹配，请重新预览');
  }
  if (input.preview.planFingerprint !== input.planFingerprint) {
    throw new Error('同步计划已变化，请重新预览');
  }
  if (input.preview.spreadsheetId !== input.spreadsheetId) {
    throw new Error('目标 Google Sheet 已变化，请重新预览');
  }
  if (input.preview.orderDate !== input.orderDate) {
    throw new Error('下单日期已变化，请重新预览');
  }
  const a = [...input.preview.orderIds].sort((x, y) => x - y).join(',');
  const b = [...input.orderIds].sort((x, y) => x - y).join(',');
  if (a !== b) {
    throw new Error('选中订单已变化，请重新预览');
  }
}
