import crypto from 'crypto';
import { parseSourceOrderedAt } from '@/lib/order-chronology';
import {
  PRODUCT_DATA_HEADERS,
  alignProductDataOrderRows,
  visibleRowToSheetValues,
  type ProductDataOrder,
} from '@/lib/product-data/canonical';
import type { SheetCellValue } from './adapter';
import { GOOGLE_SHEETS_VISIBLE_HISTORY_CUTOFF } from './visible-history-policy';

export const GOOGLE_SHEET_CHRONOLOGICAL_INSERT_BLOCKED =
  'GOOGLE_SHEET_CHRONOLOGICAL_INSERT_BLOCKED';
export const ONE_TIME_SHEET_REORDER_BLOCKED = 'ONE_TIME_SHEET_REORDER_BLOCKED';

const COLUMN_COUNT = PRODUCT_DATA_HEADERS.length;
const SCIENTIFIC_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)[eE][+-]?\d+$/;
const STRICT_DECIMAL_RE = /^([+-]?)(\d*)(?:\.(\d*))?$/;
const NUMERIC_BUSINESS_COLUMN_INDEXES = new Set([4, 5, 6]);

export interface StrictVisibleOrderBlock {
  orderNo: string;
  orderDate: string;
  startRow: number;
  endRow: number;
  rows: SheetCellValue[][];
  businessHash: string;
}

export interface StrictVisibleDateGroup {
  orderDate: string;
  startRow: number;
  endRow: number;
  blocks: StrictVisibleOrderBlock[];
}

export interface StrictVisibleLayout {
  values: SheetCellValue[][];
  blocks: StrictVisibleOrderBlock[];
  groups: StrictVisibleDateGroup[];
}

export interface ChronologicalInsertPlan {
  status: 'READY_TO_INSERT' | 'SHEET_ORDER_EXISTS_SKIP_ENTIRE_ORDER';
  orderNo: string;
  orderDate: string;
  startRowIndex: number;
  rows: SheetCellValue[][];
  productRowCount: number;
  displayedDate: string;
  includesDateSeparator: boolean;
  expectedValues: SheetCellValue[][];
}

export interface OneTimeOrderChronology {
  orderNo: string;
  orderedAt: string | null;
  source?: 'DB' | 'PDF_RECOVERED';
}

export interface OneTimeReorderPlan {
  beforeValues: SheetCellValue[][];
  afterValues: SheetCellValue[][];
  beforeOrderSequence: string[];
  afterOrderSequence: string[];
  dateOnlyStableDates: string[];
  preciseDates: string[];
  businessHashes: Record<string, string>;
  orderCount: number;
  dataRowCountBefore: number;
  dataRowCountAfter: number;
  dateGroupCount: number;
  cutoffDate: string;
  deletedPreCutoffOrders: number;
  deletedPreCutoffRows: number;
  retainedOrders: number;
  retainedRowsBefore: number;
}

function blocked(code: string, message: string): never {
  throw new Error(`${code}: ${message}`);
}

function cellText(value: SheetCellValue | undefined): string {
  return value == null ? '' : String(value).trim();
}

export function normalizeVisibleValues(values: SheetCellValue[][]): SheetCellValue[][] {
  const normalized = values.map((row) =>
    Array.from({ length: COLUMN_COUNT }, (_, index) => row[index] ?? ''));
  while (normalized.length > 1 && isBlankRow(normalized.at(-1))) normalized.pop();
  return normalized;
}

function canonicalDecimal(value: string): string | null {
  const match = STRICT_DECIMAL_RE.exec(value);
  if (!match || (!match[2] && !match[3])) return null;
  const integer = (match[2] || '0').replace(/^0+(?=\d)/, '');
  const fraction = (match[3] || '').replace(/0+$/, '');
  const unsigned = fraction ? `${integer}.${fraction}` : integer;
  return unsigned === '0' ? '0' : `${match[1] === '-' ? '-' : ''}${unsigned}`;
}

/**
 * Google Values API may return formatted strings for numeric business cells.
 * Only E:G receive numeric semantics; order ids and all text/date columns keep
 * their original types so unsafe order-number representations still fail closed.
 */
export function normalizeVisibleSnapshotForComparison(
  values: SheetCellValue[][],
): unknown[][] {
  return normalizeVisibleValues(values).map((row) => row.map((value, columnIndex) => {
    if (!NUMERIC_BUSINESS_COLUMN_INDEXES.has(columnIndex) || value === '') return value;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return value;
      const canonical = canonicalDecimal(String(value));
      return canonical == null ? value : { numeric: canonical };
    }
    if (typeof value === 'string') {
      const canonical = canonicalDecimal(value);
      return canonical == null ? value : { numeric: canonical };
    }
    return value;
  }));
}

export function hashVisibleSnapshot(values: SheetCellValue[][]): string {
  return crypto.createHash('sha256')
    .update(JSON.stringify(normalizeVisibleSnapshotForComparison(values)))
    .digest('hex');
}

function isBlankRow(row: SheetCellValue[] | undefined): boolean {
  return !row || Array.from({ length: COLUMN_COUNT }, (_, index) => cellText(row[index]))
    .every((value) => value === '');
}

function requireHeader(values: SheetCellValue[][], code: string): void {
  const header = values[0] ?? [];
  if (!PRODUCT_DATA_HEADERS.every((expected, index) => cellText(header[index]) === expected)) {
    blocked(code, 'JC产品资料 A:G 标题与系统规格不一致');
  }
}

function requireOrderNo(value: SheetCellValue | undefined, rowNumber: number, code: string): string {
  if (typeof value === 'number') {
    blocked(code, `第 ${rowNumber} 行订单编号为数字格式，无法安全识别`);
  }
  const orderNo = cellText(value);
  if (!orderNo || SCIENTIFIC_NUMBER_RE.test(orderNo)) {
    blocked(code, `第 ${rowNumber} 行订单编号无效或为科学计数法`);
  }
  return orderNo;
}

function requireDate(value: SheetCellValue | undefined, context: string, code: string): string {
  if (typeof value !== 'string') blocked(code, `${context} 不是文字日期`);
  const parsed = parseSourceOrderedAt(value.trim());
  if (!parsed || parsed.time != null) blocked(code, `${context} 不是有效 YYYY-MM-DD 日期`);
  return parsed.date;
}

function hashBusinessRows(rows: SheetCellValue[][]): string {
  const business = rows.map((row) =>
    Array.from({ length: COLUMN_COUNT - 1 }, (_, index) => row[index + 1] ?? ''));
  return crypto.createHash('sha256').update(JSON.stringify(business)).digest('hex');
}

/** Strict parser for the already-normalized, future daily-insert layout. */
export function parseStrictVisibleLayout(valuesInput: SheetCellValue[][]): StrictVisibleLayout {
  const code = GOOGLE_SHEET_CHRONOLOGICAL_INSERT_BLOCKED;
  const values = normalizeVisibleValues(valuesInput);
  requireHeader(values, code);
  const blocks: StrictVisibleOrderBlock[] = [];
  const groups: StrictVisibleDateGroup[] = [];
  const seen = new Set<string>();
  let currentDate: string | null = null;
  let currentBlock: StrictVisibleOrderBlock | null = null;
  let blankCount = 0;

  const flushBlock = () => {
    if (!currentBlock) return;
    currentBlock.businessHash = hashBusinessRows(currentBlock.rows);
    blocks.push(currentBlock);
    currentBlock = null;
  };

  for (let index = 1; index < values.length; index += 1) {
    const row = values[index];
    if (isBlankRow(row)) {
      flushBlock();
      blankCount += 1;
      currentDate = null;
      continue;
    }

    const orderCell = cellText(row[1]);
    const dateCell = cellText(row[0]);
    if (!orderCell) {
      if (!currentBlock) blocked(code, `第 ${index + 1} 行不是订单起始行，也不是完整空白行`);
      if (dateCell) blocked(code, `第 ${index + 1} 行在订单区块中重复显示日期`);
      currentBlock.rows.push(row);
      currentBlock.endRow = index + 1;
      blankCount = 0;
      continue;
    }

    flushBlock();
    const orderNo = requireOrderNo(row[1], index + 1, code);
    if (seen.has(orderNo)) blocked(code, `订单 ${orderNo} 在可见 Sheet 中重复出现`);
    seen.add(orderNo);

    if (dateCell) {
      const nextDate = requireDate(row[0], `第 ${index + 1} 行下单日期`, code);
      const previousGroup = groups.at(-1);
      if (previousGroup) {
        if (blankCount !== 1) blocked(code, '不同日期之间必须恰好一个 A:G 空白行');
        if (nextDate <= previousGroup.orderDate) {
          blocked(code, nextDate === previousGroup.orderDate
            ? `日期 ${nextDate} 出现分离区块`
            : '日期组未按从旧到新排列');
        }
      } else if (blankCount > 0) {
        blocked(code, '首个日期组前存在多余空白行');
      }
      currentDate = nextDate;
      groups.push({ orderDate: nextDate, startRow: index, endRow: index + 1, blocks: [] });
    } else {
      if (blankCount > 0 || !currentDate || groups.length === 0) {
        blocked(code, `第 ${index + 1} 行订单 ${orderNo} 缺少可继承的日期组`);
      }
    }

    const group = groups.at(-1);
    if (!group || group.orderDate !== currentDate) blocked(code, `订单 ${orderNo} 的日期边界无法确认`);
    currentBlock = {
      orderNo,
      orderDate: currentDate,
      startRow: index,
      endRow: index + 1,
      rows: [row],
      businessHash: '',
    };
    group.blocks.push(currentBlock);
    group.endRow = index + 1;
    blankCount = 0;
  }
  flushBlock();
  if (blankCount > 0 && blocks.length > 0) blocked(code, '资料区末尾存在多余空白行');
  for (const group of groups) {
    const last = group.blocks.at(-1);
    if (last) group.endRow = last.endRow;
  }
  return { values, blocks, groups };
}

function orderRows(order: ProductDataOrder, showDate: boolean): SheetCellValue[][] {
  return alignProductDataOrderRows(order, { showDate }).map((row) =>
    visibleRowToSheetValues(row).map((value) => value ?? ''));
}

const BLANK_ROW = () => PRODUCT_DATA_HEADERS.map(() => '');

export function planChronologicalOrderInsert(
  valuesInput: SheetCellValue[][],
  order: ProductDataOrder,
): ChronologicalInsertPlan {
  const layout = parseStrictVisibleLayout(valuesInput);
  const parsed = parseSourceOrderedAt(order.orderDate);
  if (!parsed || parsed.time != null) {
    blocked(GOOGLE_SHEET_CHRONOLOGICAL_INSERT_BLOCKED, `订单 ${order.orderNo} 日期无效`);
  }
  const existing = layout.blocks.filter((block) => block.orderNo === order.orderNo);
  if (existing.length > 0) {
    return {
      status: 'SHEET_ORDER_EXISTS_SKIP_ENTIRE_ORDER',
      orderNo: order.orderNo,
      orderDate: parsed.date,
      startRowIndex: existing[0].startRow,
      rows: [],
      productRowCount: 0,
      displayedDate: '',
      includesDateSeparator: false,
      expectedValues: layout.values,
    };
  }

  const matching = layout.groups.find((group) => group.orderDate === parsed.date);
  let startRowIndex: number;
  let rows: SheetCellValue[][];
  let displayedDate = '';
  let includesDateSeparator = false;
  const productsWithoutDate = orderRows(order, false);

  if (matching) {
    startRowIndex = matching.endRow;
    rows = productsWithoutDate;
  } else if (layout.groups.length === 0) {
    startRowIndex = 1;
    displayedDate = parsed.date;
    rows = orderRows(order, true);
  } else {
    const nextGroup = layout.groups.find((group) => group.orderDate > parsed.date);
    displayedDate = parsed.date;
    includesDateSeparator = true;
    if (!nextGroup) {
      startRowIndex = layout.values.length;
      rows = [BLANK_ROW(), ...orderRows(order, true)];
    } else if (nextGroup === layout.groups[0]) {
      startRowIndex = 1;
      rows = [...orderRows(order, true), BLANK_ROW()];
    } else {
      // The existing separator remains before the new group; add one after it.
      startRowIndex = nextGroup.startRow;
      rows = [...orderRows(order, true), BLANK_ROW()];
    }
  }

  const expectedValues = [
    ...layout.values.slice(0, startRowIndex),
    ...rows,
    ...layout.values.slice(startRowIndex),
  ];
  parseStrictVisibleLayout(expectedValues);
  return {
    status: 'READY_TO_INSERT',
    orderNo: order.orderNo,
    orderDate: parsed.date,
    startRowIndex,
    rows,
    productRowCount: productsWithoutDate.length,
    displayedDate,
    includesDateSeparator,
    expectedValues,
  };
}

interface LooseBusinessBlock {
  orderNo: string;
  originalIndex: number;
  rows: SheetCellValue[][];
  businessHash: string;
}

function parseLooseBusinessBlocks(valuesInput: SheetCellValue[][]): {
  values: SheetCellValue[][];
  blocks: LooseBusinessBlock[];
} {
  const code = ONE_TIME_SHEET_REORDER_BLOCKED;
  const values = normalizeVisibleValues(valuesInput);
  requireHeader(values, code);
  const blocks: LooseBusinessBlock[] = [];
  let current: LooseBusinessBlock | null = null;
  const flush = () => {
    if (!current) return;
    current.businessHash = hashBusinessRows(current.rows);
    blocks.push(current);
    current = null;
  };
  for (let index = 1; index < values.length; index += 1) {
    const row = values[index];
    if (isBlankRow(row)) {
      flush();
      continue;
    }
    if (cellText(row[1])) {
      flush();
      current = {
        orderNo: requireOrderNo(row[1], index + 1, code),
        originalIndex: blocks.length,
        rows: [row],
        businessHash: '',
      };
      continue;
    }
    if (!current) blocked(code, `第 ${index + 1} 行无法归属到唯一订单区块`);
    if (cellText(row[0]) && row.slice(1).every((cell) => cellText(cell) === '')) {
      blocked(code, `第 ${index + 1} 行只有日期、无法归属到唯一订单区块`);
    }
    current.rows.push(row);
  }
  flush();
  return { values, blocks };
}

export function planOneTimeHistoricalReorder(input: {
  values: SheetCellValue[][];
  chronology: OneTimeOrderChronology[];
  cutoffDate?: string;
}): OneTimeReorderPlan {
  const parsed = parseLooseBusinessBlocks(input.values);
  const counts = new Map<string, number>();
  for (const block of parsed.blocks) counts.set(block.orderNo, (counts.get(block.orderNo) ?? 0) + 1);
  const duplicates = [...counts.entries()].filter(([, count]) => count > 1).map(([orderNo]) => orderNo);
  if (duplicates.length > 0) {
    blocked(ONE_TIME_SHEET_REORDER_BLOCKED, `Sheet 存在重复订单：${duplicates.join(', ')}`);
  }
  const chronologyCounts = new Map<string, number>();
  const chronology = new Map<string, OneTimeOrderChronology>();
  for (const fact of input.chronology) {
    const orderNo = fact.orderNo.trim();
    chronologyCounts.set(orderNo, (chronologyCounts.get(orderNo) ?? 0) + 1);
    chronology.set(orderNo, fact);
  }
  const unmatched = parsed.blocks
    .filter((block) => !chronology.has(block.orderNo) || chronologyCounts.get(block.orderNo) !== 1)
    .map((block) => block.orderNo);
  if (unmatched.length > 0) {
    blocked(ONE_TIME_SHEET_REORDER_BLOCKED, `Sheet 订单无法唯一匹配系统日期：${unmatched.join(', ')}`);
  }

  const cutoffDate = input.cutoffDate ?? GOOGLE_SHEETS_VISIBLE_HISTORY_CUTOFF;
  const cutoff = parseSourceOrderedAt(cutoffDate);
  if (!cutoff || cutoff.time != null) {
    blocked(ONE_TIME_SHEET_REORDER_BLOCKED, `历史 cutover 日期无效：${cutoffDate}`);
  }
  const allEnriched = parsed.blocks.map((block) => {
    const fact = chronology.get(block.orderNo)!;
    const orderedAt = parseSourceOrderedAt(fact.orderedAt);
    if (!orderedAt) blocked(ONE_TIME_SHEET_REORDER_BLOCKED, `订单 ${block.orderNo} 下单日期无效`);
    return { ...block, orderedAt };
  });
  const deleted = allEnriched.filter((block) => block.orderedAt.date < cutoff.date);
  const enriched = allEnriched.filter((block) => block.orderedAt.date >= cutoff.date);
  const byDate = new Map<string, typeof enriched>();
  for (const block of enriched) {
    const list = byDate.get(block.orderedAt.date) ?? [];
    list.push(block);
    byDate.set(block.orderedAt.date, list);
  }
  const dateOnlyStableDates: string[] = [];
  const preciseDates: string[] = [];
  const sortedBlocks: typeof enriched = [];
  for (const date of [...byDate.keys()].sort()) {
    const sameDate = byDate.get(date)!;
    if (sameDate.some((block) => block.orderedAt.time == null)) {
      dateOnlyStableDates.push(date);
      sameDate.sort((left, right) => left.originalIndex - right.originalIndex);
    } else {
      preciseDates.push(date);
      sameDate.sort((left, right) =>
        left.orderedAt.time!.localeCompare(right.orderedAt.time!)
        || left.orderNo.localeCompare(right.orderNo)
        || left.originalIndex - right.originalIndex);
    }
    sortedBlocks.push(...sameDate);
  }

  const afterValues: SheetCellValue[][] = [parsed.values[0].slice()];
  let previousDate: string | null = null;
  for (const block of sortedBlocks) {
    const date = block.orderedAt.date;
    if (previousDate != null && previousDate !== date) afterValues.push(BLANK_ROW());
    for (let index = 0; index < block.rows.length; index += 1) {
      const row = block.rows[index].slice();
      row[0] = previousDate !== date && index === 0 ? date : '';
      afterValues.push(row);
    }
    previousDate = date;
  }

  const strict = parseStrictVisibleLayout(afterValues);
  const afterHashes = new Map(strict.blocks.map((block) => [block.orderNo, block.businessHash]));
  for (const block of enriched) {
    if (afterHashes.get(block.orderNo) !== block.businessHash) {
      blocked(ONE_TIME_SHEET_REORDER_BLOCKED, `订单 ${block.orderNo} A:G 业务内容 hash 不一致`);
    }
  }
  const beforeOrderSequence = [...enriched]
    .sort((left, right) => left.originalIndex - right.originalIndex)
    .map((block) => block.orderNo);
  const afterOrderSequence = sortedBlocks.map((block) => block.orderNo);
  if (beforeOrderSequence.length !== afterOrderSequence.length) {
    blocked(ONE_TIME_SHEET_REORDER_BLOCKED, '重排前后订单数量不一致');
  }
  return {
    beforeValues: parsed.values,
    afterValues,
    beforeOrderSequence,
    afterOrderSequence,
    dateOnlyStableDates,
    preciseDates,
    businessHashes: Object.fromEntries(enriched.map((block) => [block.orderNo, block.businessHash])),
    orderCount: enriched.length,
    dataRowCountBefore: Math.max(parsed.values.length - 1, 0),
    dataRowCountAfter: Math.max(afterValues.length - 1, 0),
    dateGroupCount: byDate.size,
    cutoffDate: cutoff.date,
    deletedPreCutoffOrders: deleted.length,
    deletedPreCutoffRows: deleted.reduce((sum, block) => sum + block.rows.length, 0),
    retainedOrders: enriched.length,
    retainedRowsBefore: enriched.reduce((sum, block) => sum + block.rows.length, 0),
  };
}

export function sheetCellToUserEnteredValue(value: SheetCellValue): Record<string, unknown> {
  if (typeof value === 'number') return { numberValue: value };
  if (typeof value === 'boolean') return { boolValue: value };
  return { stringValue: value == null ? '' : String(value) };
}

export function buildAtomicInsertRequests(input: {
  sheetId: number;
  plan: ChronologicalInsertPlan;
}): unknown[] {
  if (input.plan.status !== 'READY_TO_INSERT' || input.plan.rows.length === 0) return [];
  const start = input.plan.startRowIndex;
  const end = start + input.plan.rows.length;
  return [
    {
      insertDimension: {
        range: { sheetId: input.sheetId, dimension: 'ROWS', startIndex: start, endIndex: end },
        inheritFromBefore: start > 1,
      },
    },
    {
      updateCells: {
        range: {
          sheetId: input.sheetId,
          startRowIndex: start,
          endRowIndex: end,
          startColumnIndex: 0,
          endColumnIndex: COLUMN_COUNT,
        },
        rows: input.plan.rows.map((row) => ({
          values: row.map((value) => ({ userEnteredValue: sheetCellToUserEnteredValue(value) })),
        })),
        fields: 'userEnteredValue',
      },
    },
  ];
}
