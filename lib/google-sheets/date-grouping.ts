import { parseSourceOrderedAt } from '@/lib/order-chronology';
import {
  alignProductDataOrderRows,
  PRODUCT_DATA_HEADERS,
  shouldDisplayGroupedOrderDate,
  visibleRowToSheetValues,
  type ProductDataOrder,
} from '@/lib/product-data/canonical';
import type { SheetCellValue } from './adapter';

export const GOOGLE_SHEET_LAST_DATE_INVALID = 'GOOGLE_SHEET_LAST_DATE_INVALID';

export interface GoogleSheetDateBoundaryPlan {
  displayedDate: string;
  includesDateLabel: boolean;
  includesDateSeparator: boolean;
  nextEffectiveDate: string;
}

function invalidLastDate(message: string): Error {
  return new Error(`${GOOGLE_SHEET_LAST_DATE_INVALID}: ${message}`);
}

export function normalizeGoogleSheetDateCell(
  value: unknown,
  context: string,
): string | null {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') {
    throw invalidLastDate(`${context} 不是可安全识别的文字日期`);
  }
  const text = value.trim();
  if (!text) return null;
  const parsed = parseSourceOrderedAt(text);
  if (!parsed || parsed.time != null) {
    throw invalidLastDate(`${context} 无法确认日期：${text}`);
  }
  return parsed.date;
}

/**
 * Read the effective date inherited by the end of the visible data area.
 * Trailing blank date cells and fully blank rows do not reset the group.
 */
export function findLastEffectiveGoogleSheetDate(
  values: SheetCellValue[][],
  dateColumnIndex: number,
): string | null {
  if (!Number.isInteger(dateColumnIndex) || dateColumnIndex < 0) {
    throw invalidLastDate('正式日期列映射无效');
  }
  for (let rowIndex = values.length - 1; rowIndex >= 1; rowIndex -= 1) {
    const value = values[rowIndex]?.[dateColumnIndex];
    if (value == null || (typeof value === 'string' && !value.trim())) continue;
    return normalizeGoogleSheetDateCell(value, `Google Sheet 第 ${rowIndex + 1} 行`);
  }
  return null;
}

export function hasGoogleSheetBusinessRows(values: SheetCellValue[][]): boolean {
  return values.slice(1).some((row) =>
    row.slice(0, PRODUCT_DATA_HEADERS.length).some((cell) =>
      cell != null && String(cell).trim() !== ''));
}

export function buildGoogleSheetBlankSeparatorRow(): SheetCellValue[] {
  return PRODUCT_DATA_HEADERS.map(() => '');
}

export function planGoogleSheetDateBoundary(input: {
  effectiveDate: string | null;
  orderDate: string;
  hasExistingBusinessRows: boolean;
  context: string;
}): GoogleSheetDateBoundaryPlan {
  const orderDate = normalizeGoogleSheetDateCell(input.orderDate, input.context);
  if (!orderDate) throw invalidLastDate(`${input.context} 日期为空`);
  const includesDateLabel = shouldDisplayGroupedOrderDate(input.effectiveDate, orderDate);
  return {
    displayedDate: includesDateLabel ? orderDate : '',
    includesDateLabel,
    includesDateSeparator: input.hasExistingBusinessRows && includesDateLabel,
    nextEffectiveDate: orderDate,
  };
}

export function buildGoogleSheetAppendOrderRows(
  order: ProductDataOrder,
  effectiveDate: string | null,
  options?: { hasExistingBusinessRows?: boolean },
): {
  rows: SheetCellValue[][];
  productRows: SheetCellValue[][];
  displayedDate: string;
  includesDateLabel: boolean;
  includesDateSeparator: boolean;
  nextEffectiveDate: string;
} {
  const boundary = planGoogleSheetDateBoundary({
    effectiveDate,
    orderDate: order.orderDate,
    hasExistingBusinessRows: options?.hasExistingBusinessRows ?? effectiveDate != null,
    context: `订单 ${order.orderNo}`,
  });
  const productRows = alignProductDataOrderRows(order, {
    showDate: boundary.includesDateLabel,
  }).map((row) => visibleRowToSheetValues(row));
  return {
    rows: boundary.includesDateSeparator
      ? [buildGoogleSheetBlankSeparatorRow(), ...productRows]
      : productRows,
    productRows,
    ...boundary,
  };
}
