import crypto from 'crypto';
import { sortOrdersChronologically } from '../order-chronology';

/** Shared product-data column headers for Excel and Google Sheets. */
export const PRODUCT_DATA_HEADERS = [
  '下单日期',
  '订单单号',
  '包裹 Tracking',
  '直播短名',
  '数量',
  '本钱/件（RM）',
  '卖价/件（RM）',
] as const;

export const PRODUCT_DATA_SHEET_TITLE = '产品资料';
export const GOOGLE_VISIBLE_SHEET_TITLE = 'JC产品资料';
export const GOOGLE_SYNC_LOG_SHEET_TITLE = '_JC_SYNC_LOG';
export const PRODUCT_DATA_SYNC_VERSION = 1;

export interface ProductDataLine {
  shortName: string;
  quantity: number;
  unitCostMyr: number | null;
  sellingPriceMyr: number | null;
}

export interface ProductDataOrder {
  orderId: number;
  orderDate: string;
  /** Source-local datetime used for ordering; date-only legacy values remain supported. */
  orderedAt?: string | null;
  orderNo: string;
  trackings: string[];
  products: ProductDataLine[];
}

/** One aligned display row for a single order (Excel or Sheets). */
export interface ProductDataAlignedRow {
  orderId: number;
  orderDate: string;
  orderNo: string;
  displayOrderDate: string;
  displayOrderNo: string;
  displayTracking: string;
  shortName: string;
  quantity: number | null;
  unitCostMyr: number | null;
  sellingPriceMyr: number | null;
  startsOrder: boolean;
  endsOrder: boolean;
  isDateSeparator: boolean;
  lineIndex: number;
}

export interface ProductDataPayloadHashInput {
  orderId: number;
  orderNo: string;
  orderDate: string;
  trackings: string[];
  products: Array<{
    shortName: string;
    quantity: number;
    unitCostMyr: number | null;
    sellingPriceMyr: number | null;
  }>;
}

/** Google Sheets visual grouping: only a changed contiguous order date is shown. */
export function shouldDisplayGroupedOrderDate(
  effectiveDate: string | null,
  orderDate: string,
): boolean {
  return effectiveDate !== orderDate;
}

/** Canonical JSON for hashing — distinguishes NULL vs 0 selling price. */
export function canonicalizeProductDataPayload(input: ProductDataPayloadHashInput): string {
  return JSON.stringify({
    orderId: input.orderId,
    orderNo: input.orderNo,
    orderDate: input.orderDate,
    trackings: input.trackings,
    products: input.products.map((product) => ({
      shortName: product.shortName,
      quantity: product.quantity,
      unitCostMyr: product.unitCostMyr,
      sellingPriceMyr: product.sellingPriceMyr,
    })),
  });
}

export function hashProductDataPayload(input: ProductDataPayloadHashInput): string {
  return crypto.createHash('sha256').update(canonicalizeProductDataPayload(input)).digest('hex');
}

export function productDataOrderToHashInput(order: ProductDataOrder): ProductDataPayloadHashInput {
  return {
    orderId: order.orderId,
    orderNo: order.orderNo,
    orderDate: order.orderDate,
    trackings: order.trackings,
    products: order.products.map((product) => ({
      shortName: product.shortName,
      quantity: product.quantity,
      unitCostMyr: product.unitCostMyr,
      sellingPriceMyr: product.sellingPriceMyr,
    })),
  };
}

/**
 * Align one order's products and trackings to max(products, trackings) rows.
 * Product facts are never duplicated for extra tracking rows.
 */
export function alignProductDataOrderRows(
  order: ProductDataOrder,
  options: { showDate: boolean },
): ProductDataAlignedRow[] {
  const rowCount = Math.max(order.products.length, order.trackings.length, 1);
  const rows: ProductDataAlignedRow[] = [];
  for (let index = 0; index < rowCount; index += 1) {
    const product = order.products[index];
    rows.push({
      orderId: order.orderId,
      orderDate: order.orderDate,
      orderNo: order.orderNo,
      displayOrderDate: options.showDate && index === 0 ? order.orderDate : '',
      displayOrderNo: index === 0 ? order.orderNo : '',
      displayTracking: order.trackings[index] ?? '',
      shortName: product?.shortName ?? '',
      quantity: product?.quantity ?? null,
      unitCostMyr: product?.unitCostMyr ?? null,
      sellingPriceMyr: product ? product.sellingPriceMyr : null,
      startsOrder: index === 0,
      endsOrder: index === rowCount - 1,
      isDateSeparator: false,
      lineIndex: index,
    });
  }
  return rows;
}

/**
 * Build Excel rows for a single-date export:
 * date appears only on the first data row of the whole workbook.
 */
export function buildProductDataExcelRows(orders: ProductDataOrder[]): ProductDataAlignedRow[] {
  const result: ProductDataAlignedRow[] = [];
  let firstWorkbookRow = true;
  const chronological = sortOrdersChronologically(orders.map((order) => ({
    ...order,
    orderedAt: order.orderedAt ?? order.orderDate,
  })));
  for (const order of chronological) {
    const rows = alignProductDataOrderRows(order, { showDate: firstWorkbookRow });
    firstWorkbookRow = false;
    result.push(...rows);
  }
  return result;
}

export interface SyncedOrderPlacement {
  order: ProductDataOrder;
  dateSequence: number;
  payloadHash: string;
}

/**
 * Build Google Sheets visible A:G from a full synced snapshot.
 * - Dates ascending
 * - Same-day orders contiguous by dateSequence
 * - Exactly one blank separator row between different date blocks
 * - Date shown once per date block (first data row of that date)
 */
export function buildGoogleSheetVisibleRows(placements: SyncedOrderPlacement[]): ProductDataAlignedRow[] {
  const sorted = [...placements].sort((a, b) => {
    const byDate = a.order.orderDate.localeCompare(b.order.orderDate);
    if (byDate !== 0) return byDate;
    return a.dateSequence - b.dateSequence || a.order.orderId - b.order.orderId;
  });
  const result: ProductDataAlignedRow[] = [];
  let previousDate: string | null = null;
  for (const placement of sorted) {
    if (previousDate !== null && previousDate !== placement.order.orderDate) {
      result.push({
        orderId: 0,
        orderDate: '',
        orderNo: '',
        displayOrderDate: '',
        displayOrderNo: '',
        displayTracking: '',
        shortName: '',
        quantity: null,
        unitCostMyr: null,
        sellingPriceMyr: null,
        startsOrder: false,
        endsOrder: false,
        isDateSeparator: true,
        lineIndex: -1,
      });
    }
    const showDate = shouldDisplayGroupedOrderDate(previousDate, placement.order.orderDate);
    result.push(...alignProductDataOrderRows(placement.order, { showDate }));
    previousDate = placement.order.orderDate;
  }
  return result;
}

export function visibleRowToSheetValues(row: ProductDataAlignedRow): Array<string | number | null> {
  if (row.isDateSeparator) return ['', '', '', '', '', '', ''];
  return [
    row.displayOrderDate,
    row.displayOrderNo,
    row.displayTracking,
    row.shortName,
    row.quantity,
    row.unitCostMyr,
    row.sellingPriceMyr,
  ];
}

export function headersMatchProductData(headers: unknown[]): boolean {
  if (!Array.isArray(headers) || headers.length < PRODUCT_DATA_HEADERS.length) return false;
  return PRODUCT_DATA_HEADERS.every((header, index) => String(headers[index] ?? '').trim() === header);
}
