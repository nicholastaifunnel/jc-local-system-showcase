import {
  alignProductDataOrderRows,
  hashProductDataPayload,
  productDataOrderToHashInput,
  visibleRowToSheetValues,
  type ProductDataOrder,
  type ProductDataAlignedRow,
} from '@/lib/product-data/canonical';
import { isKnownLogisticsNumber } from '@/lib/product-data/google-sheets-tracking';
import type { SheetCellValue } from './adapter';
import {
  buildGoogleSheetBlankSeparatorRow,
  planGoogleSheetDateBoundary,
} from './date-grouping';

export type VisibleReconcileStatus =
  | 'NEW_ORDER'
  | 'EXACT_VISIBLE_MATCH'
  | 'MISSING_VISIBLE_ORDER'
  | 'VISIBLE_ORDER_CHANGED'
  | 'VISIBLE_ORDER_PARTIAL'
  | 'VISIBLE_DUPLICATE_AMBIGUOUS'
  | 'LOG_MISSING_BUT_VISIBLE';

export interface VisibleOrderBlock {
  orderNo: string;
  /** Canonical inherited date for this block (display A may be blank). */
  orderDate: string;
  /** Inclusive row index in the full values grid (0 = header). */
  startRow: number;
  /** Exclusive end row index. */
  endRow: number;
  rows: SheetCellValue[][];
  productRowCount: number;
}

export interface VisibleClassification {
  status: VisibleReconcileStatus;
  orderId: number;
  orderNo: string;
  orderDate: string;
  payloadHash: string;
  existingHash?: string;
  changedFields?: string[];
  estimatedRows: number;
  visibleBlockCount: number;
  logPresent: boolean;
}

function cellText(value: SheetCellValue | undefined): string {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function isBlankRow(row: SheetCellValue[] | undefined): boolean {
  if (!row || row.length === 0) return true;
  return row.every((cell) => cellText(cell) === '');
}

function hasProductFacts(row: SheetCellValue[]): boolean {
  return Boolean(
    cellText(row[3])
    || cellText(row[4])
    || cellText(row[5])
    || cellText(row[6])
    || cellText(row[2]),
  );
}

function decodeNullableNumber(raw: SheetCellValue | undefined): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  return Number.isFinite(num) ? num : null;
}

function cloneRow(row: SheetCellValue[]): SheetCellValue[] {
  return row.map((cell) => (cell === undefined ? null : cell));
}

/**
 * Parse JC产品资料 A:G into order blocks.
 * - Non-empty 订单单号 starts a block
 * - A-column date starts / updates the current date group
 * - Blank A inherits the current date group (display format ≠ missing date)
 * - Fully blank rows end the order block AND clear the date group
 *   (next group must start with an explicit A date)
 */
export function parseVisibleOrderBlocks(values: SheetCellValue[][]): VisibleOrderBlock[] {
  if (values.length <= 1) return [];
  const blocks: VisibleOrderBlock[] = [];
  let current: VisibleOrderBlock | null = null;
  let currentDateGroup: string | null = null;

  const flush = () => {
    if (current) blocks.push(current);
    current = null;
  };

  for (let index = 1; index < values.length; index += 1) {
    const row = values[index] ?? [];
    if (isBlankRow(row)) {
      flush();
      // Blank separator ends the date group; next group needs an explicit A date.
      currentDateGroup = null;
      continue;
    }
    const cellDate = cellText(row[0]);
    if (cellDate) currentDateGroup = cellDate;

    const orderNo = cellText(row[1]);
    if (orderNo) {
      flush();
      current = {
        orderNo,
        orderDate: cellDate || currentDateGroup || '',
        startRow: index,
        endRow: index + 1,
        rows: [cloneRow(row)],
        productRowCount: cellText(row[3]) || decodeNullableNumber(row[4]) != null ? 1 : 0,
      };
      continue;
    }
    if (current && hasProductFacts(row)) {
      current.rows.push(cloneRow(row));
      current.endRow = index + 1;
      if (cellText(row[3]) || decodeNullableNumber(row[4]) != null) {
        current.productRowCount += 1;
      }
      if (!current.orderDate) current.orderDate = cellDate || currentDateGroup || '';
      continue;
    }
    flush();
  }
  flush();
  return blocks;
}

export function reconstructOrderFromVisibleBlock(
  block: VisibleOrderBlock,
  orderId: number,
  fallbackDate: string,
): ProductDataOrder {
  const trackings: string[] = [];
  const products: ProductDataOrder['products'] = [];
  for (const row of block.rows) {
    const tracking = cellText(row[2]);
    if (tracking) trackings.push(tracking);
    const shortName = cellText(row[3]);
    const quantity = decodeNullableNumber(row[4]);
    const unitCost = decodeNullableNumber(row[5]);
    const selling = decodeNullableNumber(row[6]);
    if (shortName || quantity != null || unitCost != null || selling != null) {
      products.push({
        shortName,
        quantity: quantity ?? 0,
        unitCostMyr: unitCost,
        sellingPriceMyr: selling,
      });
    }
  }
  return {
    orderId,
    orderDate: block.orderDate || fallbackDate,
    orderNo: block.orderNo,
    trackings,
    products,
  };
}

function diffChangedFields(existing: ProductDataOrder, next: ProductDataOrder): string[] {
  const fields: string[] = [];
  if (existing.orderNo !== next.orderNo) fields.push('订单单号');
  if (existing.orderDate !== next.orderDate) fields.push('下单日期');
  if (JSON.stringify(existing.trackings) !== JSON.stringify(next.trackings)) fields.push('Tracking');
  if (existing.products.length !== next.products.length) {
    fields.push('商品行数');
  } else {
    for (let i = 0; i < existing.products.length; i += 1) {
      if (existing.products[i].shortName !== next.products[i].shortName) fields.push('直播短名');
      if (existing.products[i].quantity !== next.products[i].quantity) fields.push('数量');
      if (existing.products[i].unitCostMyr !== next.products[i].unitCostMyr) fields.push('本钱');
      if (existing.products[i].sellingPriceMyr !== next.products[i].sellingPriceMyr) fields.push('卖价');
    }
  }
  return [...new Set(fields)];
}

export function classifyVisibleOrder(input: {
  order: ProductDataOrder;
  blocks: VisibleOrderBlock[];
  logPresent: boolean;
  logHash?: string;
}): VisibleClassification {
  const payloadHash = hashProductDataPayload(productDataOrderToHashInput(input.order));
  const matches = input.blocks.filter((block) => block.orderNo === input.order.orderNo);
  const estimatedRows = Math.max(input.order.products.length, input.order.trackings.length, 1);
  const base = {
    orderId: input.order.orderId,
    orderNo: input.order.orderNo,
    orderDate: input.order.orderDate,
    payloadHash,
    estimatedRows,
    visibleBlockCount: matches.length,
    logPresent: input.logPresent,
    existingHash: input.logHash,
  };

  if (matches.length > 1) {
    return { ...base, status: 'VISIBLE_DUPLICATE_AMBIGUOUS' };
  }
  if (matches.length === 0) {
    return {
      ...base,
      status: input.logPresent ? 'MISSING_VISIBLE_ORDER' : 'NEW_ORDER',
    };
  }

  // Keep inherited visible date — do not force local date (hides wrong date-group placement).
  const reconstructed = reconstructOrderFromVisibleBlock(
    matches[0],
    input.order.orderId,
    input.order.orderDate,
  );
  const visibleHash = hashProductDataPayload(productDataOrderToHashInput(reconstructed));
  const changed = diffChangedFields(reconstructed, input.order);

  if (visibleHash === payloadHash || changed.length === 0) {
    const logNeedsRepair = !input.logPresent
      || (input.logHash != null && input.logHash !== payloadHash);
    return {
      ...base,
      status: logNeedsRepair ? 'LOG_MISSING_BUT_VISIBLE' : 'EXACT_VISIBLE_MATCH',
      existingHash: visibleHash,
    };
  }
  if (reconstructed.products.length !== input.order.products.length) {
    return {
      ...base,
      status: 'VISIBLE_ORDER_PARTIAL',
      existingHash: visibleHash,
      changedFields: changed,
    };
  }
  return {
    ...base,
    status: 'VISIBLE_ORDER_CHANGED',
    existingHash: visibleHash,
    changedFields: changed,
  };
}

function alignedToSheetRow(row: ProductDataAlignedRow): SheetCellValue[] {
  return visibleRowToSheetValues(row).map((value) => (value === null || value === undefined ? '' : value));
}

function orderSheetRows(order: ProductDataOrder, showDate: boolean): SheetCellValue[][] {
  return alignProductDataOrderRows(order, { showDate }).map(alignedToSheetRow);
}

function dateOfBlock(block: VisibleOrderBlock): string {
  return block.orderDate || cellText(block.rows[0]?.[0]);
}

/** True when insertAt would be the first order of `orderDate` (needs A-column date). */
export function shouldShowDateAt(values: SheetCellValue[][], insertAt: number, orderDate: string): boolean {
  const blocks = parseVisibleOrderBlocks(values);
  const previousBlock = blocks
    .filter((block) => block.startRow < insertAt)
    .sort((a, b) => b.startRow - a.startRow)[0];
  return planGoogleSheetDateBoundary({
    effectiveDate: previousBlock ? dateOfBlock(previousBlock) : null,
    orderDate,
    hasExistingBusinessRows: previousBlock != null,
    context: `日期组 ${orderDate}`,
  }).includesDateLabel;
}

/**
 * Locate an existing date group or the insertion point for a new date.
 * Date groups are contiguous order blocks sharing the same inherited date, separated by blank rows.
 */
export function findDateGroupBounds(values: SheetCellValue[][], orderDate: string): {
  found: boolean;
  startRow: number;
  endRow: number;
  needsLeadingBlank: boolean;
  needsTrailingBlank: boolean;
} {
  const blocks = parseVisibleOrderBlocks(values);
  const groupBlocks = blocks.filter((block) => dateOfBlock(block) === orderDate);

  if (groupBlocks.length > 0) {
    const startRow = Math.min(...groupBlocks.map((block) => block.startRow));
    let endRow = Math.max(...groupBlocks.map((block) => block.endRow));
    // Extend through contiguous same-date blocks until blank or different date.
    while (endRow < values.length) {
      if (isBlankRow(values[endRow])) break;
      const orderNo = cellText(values[endRow]?.[1]);
      const date = cellText(values[endRow]?.[0]);
      if (orderNo && date && date !== orderDate) break;
      if (orderNo) {
        let cursor = endRow + 1;
        while (cursor < values.length && !isBlankRow(values[cursor]) && !cellText(values[cursor]?.[1])) {
          cursor += 1;
        }
        endRow = cursor;
        continue;
      }
      break;
    }
    return {
      found: true,
      startRow,
      endRow,
      needsLeadingBlank: false,
      needsTrailingBlank: false,
    };
  }

  let insertAt = values.length;
  let prevDate: string | null = null;
  for (const block of blocks) {
    const d = dateOfBlock(block);
    if (!d) continue;
    if (d > orderDate) {
      insertAt = block.startRow;
      break;
    }
    prevDate = d;
    insertAt = block.endRow;
  }

  const boundary = planGoogleSheetDateBoundary({
    effectiveDate: prevDate,
    orderDate,
    hasExistingBusinessRows: prevDate != null,
    context: `日期组 ${orderDate}`,
  });
  let needsLeadingBlank = boundary.includesDateSeparator && insertAt > 1;
  let needsTrailingBlank = false;
  if (insertAt < values.length) {
    if (isBlankRow(values[insertAt])) {
      // Existing separator can serve as the leading blank.
      needsLeadingBlank = false;
    } else {
      needsTrailingBlank = true;
    }
  }

  return {
    found: false,
    startRow: insertAt,
    endRow: insertAt,
    needsLeadingBlank,
    needsTrailingBlank,
  };
}

function insertOrderIntoValues(
  values: SheetCellValue[][],
  order: ProductDataOrder,
  options: { insertAt?: number; preferGroupEnd?: boolean },
): SheetCellValue[][] {
  const bounds = findDateGroupBounds(values, order.orderDate);
  if (bounds.found) {
    const insertAt = options.insertAt != null
      ? Math.min(Math.max(options.insertAt, bounds.startRow), bounds.endRow)
      : bounds.endRow;
    const showDate = shouldShowDateAt(values, insertAt, order.orderDate);
    const newRows = orderSheetRows(order, showDate);
    return [...values.slice(0, insertAt), ...newRows, ...values.slice(insertAt)];
  }

  const rowsToInsert: SheetCellValue[][] = [];
  let insertAt = bounds.startRow;
  if (bounds.needsLeadingBlank) {
    if (insertAt < values.length && isBlankRow(values[insertAt])) {
      insertAt += 1;
    } else if (!(insertAt > 0 && isBlankRow(values[insertAt - 1]))) {
      rowsToInsert.push(buildGoogleSheetBlankSeparatorRow());
    }
  }
  rowsToInsert.push(...orderSheetRows(order, true));
  if (bounds.needsTrailingBlank) {
    rowsToInsert.push(buildGoogleSheetBlankSeparatorRow());
  }
  return [...values.slice(0, insertAt), ...rowsToInsert, ...values.slice(insertAt)];
}

/**
 * After removing an order that carried (or headed) a date group, stamp the date
 * onto the next contiguous order so remaining same-day siblings do not float.
 */
function ensureDateHeaderAfterRemoval(
  values: SheetCellValue[][],
  atRow: number,
  dateToPreserve: string,
): SheetCellValue[][] {
  if (!dateToPreserve || atRow >= values.length) return values;
  if (isBlankRow(values[atRow])) return values;
  const orderNo = cellText(values[atRow]?.[1]);
  if (!orderNo) return values;
  if (cellText(values[atRow]?.[0])) return values;
  return values.map((row, index) => {
    if (index !== atRow) return row;
    const copy = [...row];
    while (copy.length < 7) copy.push('');
    copy[0] = dateToPreserve;
    return copy;
  });
}

/** True when a contiguous section before insertAt already shows an A-column date. */
function hasDateHeaderBefore(values: SheetCellValue[][], insertAt: number): boolean {
  for (let index = insertAt - 1; index >= 1; index -= 1) {
    if (isBlankRow(values[index])) return false;
    if (cellText(values[index]?.[0])) return true;
  }
  return false;
}

/**
 * Apply selected-order mutations onto a copy of the current visible sheet values.
 * Never restores orders that are absent from `values` unless they are in `writes`.
 *
 * Replaces run in descending visible-row order so earlier indices stay stable.
 * Same-date replaces keep relative position; wrong-date blocks relocate into the
 * canonical date group (old block always removed first — never append-only).
 */
export function applyVisibleMutations(input: {
  values: SheetCellValue[][];
  writes: Array<{ order: ProductDataOrder; mode: 'insert' | 'replace' }>;
}): SheetCellValue[][] {
  let values = input.values.map((row) => row.map((cell) => (cell === undefined ? null : cell)));
  if (values.length === 0) {
    values = [['下单日期', '订单单号', '包裹 Tracking', '直播短名', '数量', '本钱/件（RM）', '卖价/件（RM）']];
  }

  const initialBlocks = parseVisibleOrderBlocks(values);
  const replaces = input.writes.filter((write) => write.mode === 'replace');
  const inserts = input.writes.filter((write) => write.mode === 'insert');
  replaces.sort((a, b) => {
    const aRow = initialBlocks.find((block) => block.orderNo === a.order.orderNo)?.startRow ?? 0;
    const bRow = initialBlocks.find((block) => block.orderNo === b.order.orderNo)?.startRow ?? 0;
    return bRow - aRow;
  });

  for (const write of [...replaces, ...inserts]) {
    const blocks = parseVisibleOrderBlocks(values);
    const matches = blocks.filter((block) => block.orderNo === write.order.orderNo);

    if (write.mode === 'replace') {
      if (matches.length !== 1) {
        throw new Error(`无法安全替换订单 ${write.order.orderNo}：可见区块数量为 ${matches.length}`);
      }
      const block = matches[0];
      const inheritedDate = dateOfBlock(block);
      const sameDate = inheritedDate === write.order.orderDate;
      // Always remove the old block first — never leave a duplicate behind.
      values = [...values.slice(0, block.startRow), ...values.slice(block.endRow)];
      if (sameDate) {
        // In-place: keep relative position. Do not use findDateGroupBounds here —
        // removing the date-header order would temporarily hide the group and
        // cause an append at the group end (or a brand-new date group).
        const insertAt = block.startRow;
        const showDate = !hasDateHeaderBefore(values, insertAt);
        const newRows = orderSheetRows(write.order, showDate);
        values = [...values.slice(0, insertAt), ...newRows, ...values.slice(insertAt)];
      } else {
        if (inheritedDate) {
          values = ensureDateHeaderAfterRemoval(values, block.startRow, inheritedDate);
        }
        values = insertOrderIntoValues(values, write.order, { preferGroupEnd: true });
      }
      continue;
    }

    if (matches.length > 0) {
      throw new Error(`订单 ${write.order.orderNo} 已在可见表中，不能按新增插入`);
    }
    values = insertOrderIntoValues(values, write.order, { preferGroupEnd: true });
  }

  return values;
}

export function estimatedRowsForOrder(order: ProductDataOrder): number {
  return Math.max(order.products.length, order.trackings.length, 1);
}

/** Sheet-wide layout checks used by read-after-write verification. */
export function validateVisibleDateGrouping(values: SheetCellValue[][]): {
  ok: boolean;
  reason?: string;
} {
  if (values.length <= 1) return { ok: true };
  const blocks = parseVisibleOrderBlocks(values);
  let previousDate = '';
  let previousEnd = 1;
  for (const block of blocks) {
    const date = dateOfBlock(block);
    if (!date) {
      return { ok: false, reason: `订单 ${block.orderNo} 缺少可继承的日期组` };
    }
    if (previousDate && date < previousDate) {
      return { ok: false, reason: '日期组未按从旧到新排序' };
    }
    if (previousDate && date !== previousDate) {
      // Exactly one blank separator between different date groups.
      const gap = block.startRow - previousEnd;
      if (gap !== 1 || !isBlankRow(values[previousEnd])) {
        return { ok: false, reason: '不同日期之间必须恰好一个空白行' };
      }
    } else if (previousDate && date === previousDate) {
      if (block.startRow !== previousEnd) {
        return { ok: false, reason: '同一日期内的订单之间不得插入空白行' };
      }
    }
    previousDate = date;
    previousEnd = block.endRow;
  }
  return { ok: true };
}

export function blockContainsLogisticsNumber(block: VisibleOrderBlock): boolean {
  return block.rows.some((row) => {
    const tracking = cellText(row[2]);
    return tracking !== '' && isKnownLogisticsNumber(tracking);
  });
}

export function hashVisibleOrderBlocks(
  blocks: VisibleOrderBlock[],
): Map<string, string> {
  const map = new Map<string, string>();
  for (const block of blocks) {
    const reconstructed = reconstructOrderFromVisibleBlock(block, 0, block.orderDate || '');
    map.set(block.orderNo, hashProductDataPayload(productDataOrderToHashInput(reconstructed)));
  }
  return map;
}
