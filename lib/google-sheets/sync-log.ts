import {
  GOOGLE_SYNC_LOG_SHEET_TITLE,
  PRODUCT_DATA_SYNC_VERSION,
  type ProductDataLine,
  type ProductDataOrder,
} from '@/lib/product-data/canonical';
import type { SheetCellValue } from './adapter';

export const SYNC_LOG_HEADERS = [
  'sync_version',
  'order_id',
  'order_number',
  'order_date',
  'date_sequence',
  'payload_hash',
  'line_index',
  'tracking',
  'short_name',
  'quantity',
  'reference_unit_cost_myr',
  'selling_price_myr',
  'first_synced_at',
  'last_synced_at',
] as const;

export interface SyncLogLine {
  syncVersion: number;
  orderId: number;
  orderNumber: string;
  orderDate: string;
  dateSequence: number;
  payloadHash: string;
  lineIndex: number;
  tracking: string;
  shortName: string;
  quantity: number | null;
  unitCostMyr: number | null;
  sellingPriceMyr: number | null;
  firstSyncedAt: string;
  lastSyncedAt: string;
}

export interface SyncLogOrderSnapshot {
  orderId: number;
  orderNumber: string;
  orderDate: string;
  dateSequence: number;
  payloadHash: string;
  firstSyncedAt: string;
  lastSyncedAt: string;
  order: ProductDataOrder;
  lines: SyncLogLine[];
}

export function syncLogHeadersMatch(headers: unknown[]): boolean {
  if (!Array.isArray(headers) || headers.length < SYNC_LOG_HEADERS.length) return false;
  return SYNC_LOG_HEADERS.every((header, index) => String(headers[index] ?? '').trim() === header);
}

function encodePrice(value: number | null): string {
  if (value === null || value === undefined) return '';
  return String(value);
}

function decodePrice(raw: SheetCellValue | undefined): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = typeof raw === 'number' ? raw : Number(String(raw));
  if (!Number.isFinite(num)) throw new Error('_JC_SYNC_LOG 卖价字段损坏');
  return num;
}

function decodeNullableNumber(raw: SheetCellValue | undefined): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = typeof raw === 'number' ? raw : Number(String(raw));
  if (!Number.isFinite(num)) throw new Error('_JC_SYNC_LOG 数字字段损坏');
  return num;
}

export function parseSyncLogValues(values: SheetCellValue[][]): SyncLogOrderSnapshot[] {
  if (values.length === 0) return [];
  const [header, ...rows] = values;
  if (!syncLogHeadersMatch(header)) {
    throw new Error('_JC_SYNC_LOG 结构损坏或表头不一致，禁止盲目重新上传。请先人工检查隐藏分页。');
  }
  const lines: SyncLogLine[] = rows
    .filter((row) => row.some((cell) => cell !== null && cell !== undefined && String(cell).trim() !== ''))
    .map((row) => {
      const orderId = Number(row[1]);
      if (!Number.isInteger(orderId) || orderId <= 0) {
        throw new Error('_JC_SYNC_LOG 存在无效 order_id，禁止继续同步。');
      }
      return {
        syncVersion: Number(row[0]) || PRODUCT_DATA_SYNC_VERSION,
        orderId,
        orderNumber: String(row[2] ?? ''),
        orderDate: String(row[3] ?? ''),
        dateSequence: Number(row[4]),
        payloadHash: String(row[5] ?? ''),
        lineIndex: Number(row[6]),
        tracking: String(row[7] ?? ''),
        shortName: String(row[8] ?? ''),
        quantity: decodeNullableNumber(row[9]),
        unitCostMyr: decodeNullableNumber(row[10]),
        sellingPriceMyr: decodePrice(row[11]),
        firstSyncedAt: String(row[12] ?? ''),
        lastSyncedAt: String(row[13] ?? ''),
      };
    });

  const byOrder = new Map<number, SyncLogLine[]>();
  for (const line of lines) {
    const list = byOrder.get(line.orderId) ?? [];
    list.push(line);
    byOrder.set(line.orderId, list);
  }

  const snapshots: SyncLogOrderSnapshot[] = [];
  for (const [orderId, orderLines] of byOrder) {
    orderLines.sort((a, b) => a.lineIndex - b.lineIndex);
    const first = orderLines[0];
    if (!first.payloadHash || !first.orderDate || !Number.isInteger(first.dateSequence)) {
      throw new Error(`_JC_SYNC_LOG 订单 ${orderId} 记录不完整，禁止继续同步。`);
    }
    if (orderLines.some((line) => line.payloadHash !== first.payloadHash || line.dateSequence !== first.dateSequence)) {
      throw new Error(`_JC_SYNC_LOG 订单 ${orderId} 行间 hash/sequence 不一致，禁止继续同步。`);
    }
    const trackings = orderLines.map((line) => line.tracking).filter(Boolean);
    // Reconstruct products from lines that have shortName or quantity (product rows / mixed rows).
    // Tracking-only lines have empty shortName and null quantity.
    const products: ProductDataLine[] = [];
    for (const line of orderLines) {
      if (line.shortName || line.quantity != null || line.unitCostMyr != null || line.sellingPriceMyr != null) {
        products.push({
          shortName: line.shortName,
          quantity: line.quantity ?? 0,
          unitCostMyr: line.unitCostMyr,
          sellingPriceMyr: line.sellingPriceMyr,
        });
      }
    }
    const order: ProductDataOrder = {
      orderId,
      orderDate: first.orderDate,
      orderNo: first.orderNumber,
      trackings,
      products,
    };
    snapshots.push({
      orderId,
      orderNumber: first.orderNumber,
      orderDate: first.orderDate,
      dateSequence: first.dateSequence,
      payloadHash: first.payloadHash,
      firstSyncedAt: first.firstSyncedAt,
      lastSyncedAt: first.lastSyncedAt,
      order,
      lines: orderLines,
    });
  }
  return snapshots.sort((a, b) => a.orderDate.localeCompare(b.orderDate) || a.dateSequence - b.dateSequence || a.orderId - b.orderId);
}

export function buildSyncLogValues(snapshots: SyncLogOrderSnapshot[]): SheetCellValue[][] {
  const rows: SheetCellValue[][] = [SYNC_LOG_HEADERS.slice()];
  for (const snapshot of snapshots) {
    for (const line of snapshot.lines) {
      rows.push([
        line.syncVersion,
        line.orderId,
        line.orderNumber,
        line.orderDate,
        line.dateSequence,
        line.payloadHash,
        line.lineIndex,
        line.tracking,
        line.shortName,
        line.quantity,
        line.unitCostMyr,
        encodePrice(line.sellingPriceMyr),
        line.firstSyncedAt,
        line.lastSyncedAt,
      ]);
    }
  }
  return rows;
}

export function buildSyncLogLinesForOrder(input: {
  order: ProductDataOrder;
  payloadHash: string;
  dateSequence: number;
  firstSyncedAt: string;
  lastSyncedAt: string;
}): SyncLogLine[] {
  const rowCount = Math.max(input.order.products.length, input.order.trackings.length, 1);
  const lines: SyncLogLine[] = [];
  for (let index = 0; index < rowCount; index += 1) {
    const product = input.order.products[index];
    lines.push({
      syncVersion: PRODUCT_DATA_SYNC_VERSION,
      orderId: input.order.orderId,
      orderNumber: input.order.orderNo,
      orderDate: input.order.orderDate,
      dateSequence: input.dateSequence,
      payloadHash: input.payloadHash,
      lineIndex: index,
      tracking: input.order.trackings[index] ?? '',
      shortName: product?.shortName ?? '',
      quantity: product?.quantity ?? null,
      unitCostMyr: product?.unitCostMyr ?? null,
      sellingPriceMyr: product ? product.sellingPriceMyr : null,
      firstSyncedAt: input.firstSyncedAt,
      lastSyncedAt: input.lastSyncedAt,
    });
  }
  return lines;
}

export function syncLogSheetRange(): string {
  return `'${GOOGLE_SYNC_LOG_SHEET_TITLE}'!A:N`;
}
