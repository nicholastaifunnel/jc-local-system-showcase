import ExcelJS from 'exceljs';
import type Database from 'better-sqlite3';
import { getDb } from './db';
import {
  PRODUCT_DATA_HEADERS,
  PRODUCT_DATA_SHEET_TITLE,
  buildProductDataExcelRows,
  type ProductDataAlignedRow,
  type ProductDataLine,
  type ProductDataOrder,
} from './product-data/canonical';
import {
  projectCourierTrackingNumbersForGoogleSheets,
  type TrackingKind,
  type TypedTrackingValue,
} from './product-data/google-sheets-tracking';
import {
  buildOrderedDateRange,
  compareOrdersChronologically,
  getOrderedDate,
  getOrderedTime,
  sortOrdersChronologically,
} from './order-chronology';

const ORDER_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ORDER_IDS = 500;
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export interface OrderProductExportOrder {
  orderId: number;
  orderDate: string;
  orderTime: string | null;
  orderedAt: string;
  orderNo: string;
  productCount: number;
  trackingCount: number;
  totalQuantity: number;
  missingShortNameCount: number;
}

export interface OrderProductExportRow {
  orderId: number;
  orderDate: string;
  orderedAt?: string;
  orderNo: string;
  tracking: string;
  shortName: string;
  quantity: number;
  unitCostMyr: number | null;
  sellingPriceMyr: number | null;
}

interface ProductFactRow {
  order_id: number;
  ordered_at: string;
  order_no_original: string;
  product_id: number;
  pdf_item_index: number;
  short_name: string;
  original_quantity: number;
  reference_unit_cost_myr: number | null;
  selling_price_myr: number | null;
}

interface TrackingFactRow {
  product_id: number;
  logistics_section_index: number;
  id: number;
  waybill_raw: string;
  waybill_normalized: string;
  logistics_number_raw: string;
  logistics_number_normalized: string;
}

interface OrderIdentifierRow {
  order_id: number;
  id: number;
  type: string;
  original_value: string;
  normalized_value: string;
}

interface TrackingValue {
  raw: string;
  normalized: string;
  kind: TrackingKind;
}

export type ProductDataTrackingMode = 'all' | 'google_sheets_courier_only';

interface WorkbookResult {
  buffer: Buffer;
  filename: string;
  rowCount: number;
}

export type AlignedOrderProductExcelRow = ProductDataAlignedRow;

function originalPurchaseProductPredicate(alias = 'p'): string {
  return `${alias}.pdf_item_index > 0
    AND ${alias}.source_type NOT IN ('bundle', 'split_child', 'manual_receiving')
    AND NOT EXISTS (SELECT 1 FROM product_splits ps WHERE ps.child_product_id = ${alias}.id)`;
}

export function isValidOrderDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ORDER_DATE_RE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const check = new Date(Date.UTC(year, month - 1, day));
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day;
}

export function sourceOrderDateToBusinessDate(value: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  if (/Z$|[+-]\d{2}:\d{2}$/.test(value)) {
    const instant = new Date(value);
    if (!Number.isNaN(instant.valueOf())) return new Date(instant.valueOf() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  }
  return /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null;
}

export function assertValidOrderDate(value: unknown): asserts value is string {
  if (!isValidOrderDate(value)) throw new Error('下单日期必须为 YYYY-MM-DD');
}

export function validateSelectedOrderIds(value: unknown): number[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error('请选择至少一个订单');
  if (value.length > MAX_ORDER_IDS) throw new Error(`一次最多导出 ${MAX_ORDER_IDS} 个订单`);
  if (!value.every((id) => Number.isInteger(id) && Number(id) > 0)) throw new Error('订单选择无效');
  const ids = value as number[];
  if (new Set(ids).size !== ids.length) throw new Error('订单选择不能重复');
  return ids;
}

export function escapeExcelText(value: string | null | undefined): string {
  const text = value?.trim() ?? '';
  return /^[=+\-@]/.test(text) ? `'${text}` : text;
}

export function mergeTrackingFacts(values: Array<{ raw: string | null | undefined; normalized?: string | null | undefined; kind?: TrackingKind }>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const display = value.raw?.trim() ?? '';
    const key = (value.normalized || display).trim().toUpperCase();
    if (!display || !key || seen.has(key)) continue;
    seen.add(key);
    result.push(display);
  }
  return result;
}

function mergeTrackingsForMode(
  values: TrackingValue[],
  mode: ProductDataTrackingMode,
): string[] {
  if (mode === 'google_sheets_courier_only') {
    return projectCourierTrackingNumbersForGoogleSheets(values as TypedTrackingValue[]);
  }
  return mergeTrackingFacts(values);
}

export function alignOrderProductExcelRows(rows: OrderProductExportRow[]): AlignedOrderProductExcelRow[] {
  const byOrder = new Map<number, ProductDataOrder>();
  const orderIds: number[] = [];
  for (const row of rows) {
    let order = byOrder.get(row.orderId);
    if (!order) {
      order = {
        orderId: row.orderId,
        orderDate: row.orderDate,
        orderedAt: row.orderedAt ?? row.orderDate,
        orderNo: row.orderNo,
        trackings: row.tracking.split('\n').filter(Boolean),
        products: [],
      };
      byOrder.set(row.orderId, order);
      orderIds.push(row.orderId);
    }
    order.products.push({
      shortName: row.shortName,
      quantity: row.quantity,
      unitCostMyr: row.unitCostMyr,
      sellingPriceMyr: row.sellingPriceMyr,
    });
  }
  return buildProductDataExcelRows(orderIds.map((id) => byOrder.get(id)!));
}

export function makeOrderProductExcelFilename(orderDate: string, orderCount: number): string {
  assertValidOrderDate(orderDate);
  if (!Number.isInteger(orderCount) || orderCount <= 0) throw new Error('订单数量无效');
  return `产品资料_${orderDate}_${orderCount}个订单.xlsx`;
}

export function getOrderProductExcelMimeType(): string {
  return XLSX_MIME;
}

function readOriginalPurchaseProductsInRange(
  start: string,
  endExclusive: string,
  orderIds: number[],
  db: Database.Database,
): ProductFactRow[] {
  const placeholders = orderIds.map(() => '?').join(',');
  const rows = db.prepare(
    `SELECT o.id AS order_id,
            o.ordered_at,
            o.order_no_original,
            p.id AS product_id, p.pdf_item_index, p.short_name,
            p.original_quantity, p.reference_unit_cost_myr, p.selling_price_myr
       FROM orders o
       JOIN source_documents sd ON sd.id = o.document_id AND sd.parse_status = 'success'
       JOIN products p ON p.order_id = o.id AND ${originalPurchaseProductPredicate('p')}
      WHERE o.ordered_at >= ?
        AND o.ordered_at < ?
        AND o.id IN (${placeholders})
        AND trim(o.order_no_original) != ''
      ORDER BY o.id ASC, p.pdf_item_index ASC, p.id ASC`,
  ).all(start, endExclusive, ...orderIds) as ProductFactRow[];
  return rows.sort((left, right) =>
    compareOrdersChronologically(
      { orderedAt: left.ordered_at, orderNo: left.order_no_original, orderId: left.order_id },
      { orderedAt: right.ordered_at, orderNo: right.order_no_original, orderId: right.order_id },
    ) ||
    left.pdf_item_index - right.pdf_item_index ||
    left.product_id - right.product_id);
}

function productTrackings(productIds: number[], db: Database.Database): Map<number, TrackingValue[]> {
  if (productIds.length === 0) return new Map();
  const placeholders = productIds.map(() => '?').join(',');
  const rows = db.prepare(
    `SELECT product_id, logistics_section_index, id,
            waybill_raw, waybill_normalized, logistics_number_raw, logistics_number_normalized
       FROM product_source_logistics
      WHERE product_id IN (${placeholders})
      ORDER BY product_id ASC, logistics_section_index ASC, id ASC`,
  ).all(...productIds) as TrackingFactRow[];
  const result = new Map<number, TrackingValue[]>();
  const seenByProduct = new Map<number, Set<string>>();
  for (const row of rows) {
    const seen = seenByProduct.get(row.product_id) ?? new Set<string>();
    seenByProduct.set(row.product_id, seen);
    const values: Array<[string, string, TrackingKind]> = [
      [row.waybill_raw, row.waybill_normalized, 'waybill'],
      [row.logistics_number_raw, row.logistics_number_normalized, 'logistics'],
    ];
    for (const [raw, normalized, kind] of values) {
      const display = raw.trim();
      const key = (normalized || display).trim().toUpperCase();
      if (!display || !key || seen.has(key)) continue;
      seen.add(key);
      const list = result.get(row.product_id) ?? [];
      list.push({ raw: display, normalized: normalized || display, kind });
      result.set(row.product_id, list);
    }
  }
  return result;
}

function orderIdentifierTrackings(orderIds: number[], db: Database.Database): Map<number, TrackingValue[]> {
  if (orderIds.length === 0) return new Map();
  const placeholders = orderIds.map(() => '?').join(',');
  const rows = db.prepare(
    `SELECT order_id, id, type, original_value, normalized_value
       FROM order_identifiers
      WHERE order_id IN (${placeholders})
        AND type IN ('tracking_no', 'logistics_order_no')
      ORDER BY order_id ASC, id ASC`,
  ).all(...orderIds) as OrderIdentifierRow[];
  const candidates = new Map<number, TrackingValue[]>();
  for (const row of rows) {
    const list = candidates.get(row.order_id) ?? [];
    list.push({
      raw: row.original_value,
      normalized: row.normalized_value,
      kind: row.type === 'logistics_order_no' ? 'logistics' : 'waybill',
    });
    candidates.set(row.order_id, list);
  }
  return candidates;
}

function getRowsForEligibleOrdersInRange(
  start: string,
  endExclusive: string,
  orderIds: number[],
  db: Database.Database,
  trackingMode: ProductDataTrackingMode = 'all',
): OrderProductExportRow[] {
  const products = readOriginalPurchaseProductsInRange(start, endExclusive, orderIds, db);
  const foundOrderIds = new Set(products.map((row) => row.order_id));
  if (foundOrderIds.size !== orderIds.length || !orderIds.every((id) => foundOrderIds.has(id))) {
    throw new Error('所选订单不属于当前下单日期或没有原始采购商品');
  }
  const byProduct = productTrackings(products.map((row) => row.product_id), db);
  const identifiersByOrder = orderIdentifierTrackings(orderIds, db);
  const trackingByOrder = new Map<number, TrackingValue[]>();
  for (const product of products) {
    const current = trackingByOrder.get(product.order_id) ?? [];
    current.push(...(byProduct.get(product.product_id) ?? []));
    trackingByOrder.set(product.order_id, current);
  }
  for (const orderId of orderIds) {
    const current = trackingByOrder.get(orderId) ?? [];
    current.push(...(identifiersByOrder.get(orderId) ?? []));
    trackingByOrder.set(orderId, current);
  }
  return products.map((product) => {
    const tracking = mergeTrackingsForMode(
      trackingByOrder.get(product.order_id) ?? [],
      trackingMode,
    ).join('\n');
    return {
      orderId: product.order_id,
      orderDate: getOrderedDate(product.ordered_at) ?? '',
      orderedAt: product.ordered_at,
      orderNo: product.order_no_original,
      tracking,
      shortName: product.short_name,
      quantity: product.original_quantity,
      unitCostMyr: product.reference_unit_cost_myr,
      sellingPriceMyr: product.selling_price_myr,
    };
  });
}

function getRowsForEligibleOrders(
  orderDate: string,
  orderIds: number[],
  db: Database.Database,
  trackingMode: ProductDataTrackingMode = 'all',
): OrderProductExportRow[] {
  const range = buildOrderedDateRange(orderDate);
  return getRowsForEligibleOrdersInRange(
    range.start,
    range.endExclusive,
    orderIds,
    db,
    trackingMode,
  );
}

/** Build canonical ProductDataOrder snapshots for selected order IDs on one date. */
export function buildProductDataOrders(
  orderDate: string,
  orderIds: number[],
  db: Database.Database = getDb(),
  options?: { trackingMode?: ProductDataTrackingMode },
): ProductDataOrder[] {
  assertValidOrderDate(orderDate);
  const trackingMode = options?.trackingMode ?? 'all';
  const rows = getRowsForEligibleOrders(orderDate, orderIds, db, trackingMode);
  const byOrder = new Map<number, ProductDataOrder>();
  const orderedIds: number[] = [];
  for (const row of rows) {
    let order = byOrder.get(row.orderId);
    if (!order) {
      order = {
        orderId: row.orderId,
        orderDate: row.orderDate,
        orderedAt: row.orderedAt,
        orderNo: row.orderNo,
        trackings: row.tracking.split('\n').filter(Boolean),
        products: [],
      };
      byOrder.set(row.orderId, order);
      orderedIds.push(row.orderId);
    }
    const line: ProductDataLine = {
      shortName: row.shortName,
      quantity: row.quantity,
      unitCostMyr: row.unitCostMyr,
      sellingPriceMyr: row.sellingPriceMyr,
    };
    order.products.push(line);
  }
  return orderedIds.map((id) => byOrder.get(id)!);
}

export function listOrderProductExportOrders(orderDate: string, db: Database.Database = getDb()): OrderProductExportOrder[] {
  assertValidOrderDate(orderDate);
  const range = buildOrderedDateRange(orderDate);
  return listOrderProductExportOrdersInRange(range.start, range.endExclusive, db);
}

/**
 * The shared successful-PDF eligibility source used by both the existing
 * single-day page and the recent-seven-day Google Sheets entry point.
 */
export function listOrderProductExportOrdersInRange(
  start: string,
  endExclusive: string,
  db: Database.Database = getDb(),
): OrderProductExportOrder[] {
  assertValidOrderDate(start);
  assertValidOrderDate(endExclusive);
  if (start >= endExclusive) throw new Error('下单日期范围无效');
  const orderIds = db.prepare(
    `SELECT DISTINCT o.id
       FROM orders o
       JOIN source_documents sd ON sd.id = o.document_id AND sd.parse_status = 'success'
       JOIN products p ON p.order_id = o.id AND ${originalPurchaseProductPredicate('p')}
      WHERE o.ordered_at >= ?
        AND o.ordered_at < ?
        AND trim(o.order_no_original) != ''
      ORDER BY o.id ASC`,
  ).all(start, endExclusive).map((row) => Number((row as { id: number }).id));
  if (orderIds.length === 0) return [];
  const rows = getRowsForEligibleOrdersInRange(start, endExclusive, orderIds, db);
  const byOrder = new Map<number, OrderProductExportOrder>();
  for (const row of rows) {
    const current = byOrder.get(row.orderId) ?? {
      orderId: row.orderId,
      orderDate: row.orderDate,
      orderTime: getOrderedTime(row.orderedAt),
      orderedAt: row.orderedAt ?? row.orderDate,
      orderNo: row.orderNo,
      productCount: 0,
      trackingCount: 0,
      totalQuantity: 0,
      missingShortNameCount: 0,
    };
    current.productCount += 1;
    current.totalQuantity += row.quantity;
    if (!row.shortName.trim()) current.missingShortNameCount += 1;
    byOrder.set(row.orderId, current);
  }
  for (const order of byOrder.values()) {
    const trackings = new Set(rows
      .filter((row) => row.orderId === order.orderId)
      .flatMap((row) => row.tracking.split('\n').filter(Boolean).map((value) => value.toUpperCase())));
    order.trackingCount = trackings.size;
  }
  return sortOrdersChronologically([...byOrder.values()]);
}

export function getSelectedOrderProductExportRows(
  orderDate: string,
  orderIds: unknown,
  db: Database.Database = getDb(),
): OrderProductExportRow[] {
  assertValidOrderDate(orderDate);
  return getRowsForEligibleOrders(orderDate, validateSelectedOrderIds(orderIds), db);
}

export async function buildSelectedOrderProductExcel(
  orderDate: string,
  orderIds: unknown,
  db: Database.Database = getDb(),
): Promise<WorkbookResult> {
  assertValidOrderDate(orderDate);
  const selectedIds = validateSelectedOrderIds(orderIds);
  const rows = alignOrderProductExcelRows(getRowsForEligibleOrders(orderDate, selectedIds, db));
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'JC Local System';
  const sheet = workbook.addWorksheet(PRODUCT_DATA_SHEET_TITLE, {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  sheet.columns = [
    { header: PRODUCT_DATA_HEADERS[0], key: 'orderDate', width: 14 },
    { header: PRODUCT_DATA_HEADERS[1], key: 'orderNo', width: 26 },
    { header: PRODUCT_DATA_HEADERS[2], key: 'tracking', width: 30 },
    { header: PRODUCT_DATA_HEADERS[3], key: 'shortName', width: 48 },
    { header: PRODUCT_DATA_HEADERS[4], key: 'quantity', width: 12 },
    { header: PRODUCT_DATA_HEADERS[5], key: 'unitCostMyr', width: 16 },
    { header: PRODUCT_DATA_HEADERS[6], key: 'sellingPriceMyr', width: 16 },
  ];
  const header = sheet.getRow(1);
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
  header.alignment = { vertical: 'middle', horizontal: 'center' };
  header.height = 22;
  const thin = { style: 'thin' as const, color: { argb: 'FF64748B' } };
  const medium = { style: 'medium' as const, color: { argb: 'FF475569' } };
  for (let column = 1; column <= 7; column += 1) {
    header.getCell(column).border = { top: thin, left: thin, right: thin, bottom: thin };
  }

  for (const row of rows) {
    const inserted = sheet.addRow({
      orderDate: row.displayOrderDate,
      orderNo: escapeExcelText(row.displayOrderNo),
      tracking: escapeExcelText(row.displayTracking),
      shortName: escapeExcelText(row.shortName),
      quantity: row.quantity,
      unitCostMyr: row.unitCostMyr,
      // NULL selling price must remain a truly empty cell (not 0, not text).
      sellingPriceMyr: row.sellingPriceMyr === null || row.sellingPriceMyr === undefined
        ? undefined
        : row.sellingPriceMyr,
    });
    inserted.height = 24;
    inserted.getCell('orderDate').numFmt = '@';
    inserted.getCell('orderNo').numFmt = '@';
    inserted.getCell('tracking').numFmt = '@';
    inserted.getCell('shortName').numFmt = '@';
    inserted.getCell('quantity').numFmt = '0';
    inserted.getCell('unitCostMyr').numFmt = '"RM" 0.00';
    inserted.getCell('sellingPriceMyr').numFmt = '"RM" 0.00';
    // Clear NULL selling-price cells so ExcelJS does not materialize empty strings.
    if (row.sellingPriceMyr === null || row.sellingPriceMyr === undefined) {
      inserted.getCell('sellingPriceMyr').value = null;
    }
    for (let column = 1; column <= 7; column += 1) {
      const cell = inserted.getCell(column);
      cell.border = { top: thin, left: thin, right: thin, bottom: row.endsOrder ? medium : thin };
      cell.alignment = {
        horizontal: column === 5 || column === 6 || column === 7 ? 'right' : 'left',
        vertical: 'middle',
        wrapText: false,
      };
    }
    if (row.startsOrder) inserted.getCell('orderNo').font = { bold: true };
  }
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  return { buffer, filename: makeOrderProductExcelFilename(orderDate, selectedIds.length), rowCount: rows.length };
}
