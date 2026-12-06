export type OrderedAtPrecision = 'date' | 'minute' | 'second';

export interface ParsedSourceOrderedAt {
  original: string;
  normalized: string;
  date: string;
  time: string | null;
  precision: OrderedAtPrecision;
}

export interface ChronologicalOrder {
  orderedAt?: string | null;
  orderNo?: string | null;
  orderId?: number | string | null;
}

export interface OrderedCalendarRange {
  start: string;
  endInclusive: string;
  endExclusive: string;
  timeZone: 'Asia/Kuala_Lumpur';
}

const ORDERED_AT_RE =
  /^(\d{4})[-/](\d{2})[-/](\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/;

function validCalendarDate(year: number, month: number, day: number): boolean {
  const check = new Date(Date.UTC(year, month - 1, day));
  return check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day;
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/** Parse a source-local order date/time without locale or timezone conversion. */
export function parseSourceOrderedAt(value: unknown): ParsedSourceOrderedAt | null {
  if (typeof value !== 'string') return null;
  const original = value.trim();
  const match = original.match(ORDERED_AT_RE);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!validCalendarDate(year, month, day)) return null;

  const date = `${match[1]}-${match[2]}-${match[3]}`;
  if (match[4] == null) {
    return { original, normalized: date, date, time: null, precision: 'date' };
  }

  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] == null ? null : Number(match[6]);
  if (hour > 23 || minute > 59 || (second != null && second > 59)) return null;
  const time = second == null
    ? `${match[4]}:${match[5]}`
    : `${match[4]}:${match[5]}:${match[6]}`;
  return {
    original,
    normalized: `${date} ${time}`,
    date,
    time,
    precision: second == null ? 'minute' : 'second',
  };
}

export function getOrderedDate(value: unknown): string | null {
  return parseSourceOrderedAt(value)?.date ?? null;
}

export function getOrderedTime(value: unknown): string | null {
  return parseSourceOrderedAt(value)?.time ?? null;
}

/** Calendar-only half-open range. The strings intentionally have no timezone semantics. */
export function buildOrderedDateRange(date: string): { start: string; endExclusive: string } {
  const parsed = parseSourceOrderedAt(date);
  if (!parsed || parsed.time != null) throw new Error('下单日期必须为 YYYY-MM-DD');
  const [year, month, day] = parsed.date.split('-').map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  const endExclusive = [
    String(next.getUTCFullYear()).padStart(4, '0'),
    String(next.getUTCMonth() + 1).padStart(2, '0'),
    String(next.getUTCDate()).padStart(2, '0'),
  ].join('-');
  return { start: parsed.date, endExclusive };
}

function shiftCalendarDate(date: string, days: number): string {
  const parsed = parseSourceOrderedAt(date);
  if (!parsed || parsed.time != null) throw new Error('下单日期必须为 YYYY-MM-DD');
  const [year, month, day] = parsed.date.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return [
    String(shifted.getUTCFullYear()).padStart(4, '0'),
    String(shifted.getUTCMonth() + 1).padStart(2, '0'),
    String(shifted.getUTCDate()).padStart(2, '0'),
  ].join('-');
}

/** Malaysia calendar today plus the preceding six complete calendar dates. */
export function buildMalaysiaRecentSevenDayRange(now: Date = new Date()): OrderedCalendarRange {
  if (Number.isNaN(now.valueOf())) throw new Error('当前时间无效');
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kuala_Lumpur',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value;
  const today = `${value('year')}-${value('month')}-${value('day')}`;
  if (!parseSourceOrderedAt(today)) throw new Error('无法计算 Malaysia 最近 7 天日期');
  return {
    start: shiftCalendarDate(today, -6),
    endInclusive: today,
    endExclusive: shiftCalendarDate(today, 1),
    timeZone: 'Asia/Kuala_Lumpur',
  };
}

export function compareOrdersChronologically(
  left: ChronologicalOrder,
  right: ChronologicalOrder,
): number {
  const a = parseSourceOrderedAt(left.orderedAt);
  const b = parseSourceOrderedAt(right.orderedAt);
  if (!a && b) return 1;
  if (a && !b) return -1;
  if (a && b) {
    const byDate = compareText(a.date, b.date);
    if (byDate !== 0) return byDate;
    if (a.time == null && b.time != null) return 1;
    if (a.time != null && b.time == null) return -1;
    if (a.time != null && b.time != null) {
      const byTime = compareText(a.time, b.time);
      if (byTime !== 0) return byTime;
    }
  }
  const byOrderNo = compareText(String(left.orderNo ?? ''), String(right.orderNo ?? ''));
  if (byOrderNo !== 0) return byOrderNo;
  if (typeof left.orderId === 'number' && typeof right.orderId === 'number') {
    return left.orderId - right.orderId;
  }
  return compareText(String(left.orderId ?? ''), String(right.orderId ?? ''));
}

export function sortOrdersChronologically<T extends ChronologicalOrder>(orders: readonly T[]): T[] {
  return [...orders].sort(compareOrdersChronologically);
}
