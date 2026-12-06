import { describe, expect, it } from 'vitest';
import {
  buildMalaysiaRecentSevenDayRange,
  buildOrderedDateRange,
  compareOrdersChronologically,
  getOrderedDate,
  getOrderedTime,
  parseSourceOrderedAt,
  sortOrdersChronologically,
} from '@/lib/order-chronology';

describe('source order chronology', () => {
  it('parses source-local date, minute, second, slash and T formats without timezone conversion', () => {
    expect(parseSourceOrderedAt('2026-07-23')).toMatchObject({
      normalized: '2026-07-23',
      date: '2026-07-23',
      time: null,
      precision: 'date',
    });
    expect(parseSourceOrderedAt('2026-07-23 09:15')).toMatchObject({
      normalized: '2026-07-23 09:15',
      time: '09:15',
      precision: 'minute',
    });
    expect(parseSourceOrderedAt('2026/07/23 09:15:30')?.normalized).toBe('2026-07-23 09:15:30');
    expect(parseSourceOrderedAt('2026-07-23T18:20:00')?.normalized).toBe('2026-07-23 18:20:00');
    expect(getOrderedDate('2026-07-23 23:59:59')).toBe('2026-07-23');
    expect(getOrderedTime('2026-07-23')).toBeNull();
    expect(parseSourceOrderedAt('2026-02-29')).toBeNull();
    expect(parseSourceOrderedAt('2026-07-23 24:00:00')).toBeNull();
  });

  it('builds calendar-only half-open ranges across month, year and leap-day boundaries', () => {
    expect(buildOrderedDateRange('2026-07-31')).toEqual({
      start: '2026-07-31',
      endExclusive: '2026-08-01',
    });
    expect(buildOrderedDateRange('2026-12-31')).toEqual({
      start: '2026-12-31',
      endExclusive: '2027-01-01',
    });
    expect(buildOrderedDateRange('2028-02-29')).toEqual({
      start: '2028-02-29',
      endExclusive: '2028-03-01',
    });
    expect(() => buildOrderedDateRange('2026-07-31 10:00:00')).toThrow('下单日期必须');
  });

  it('builds Malaysia today plus the previous six calendar days, not 168 hours', () => {
    expect(buildMalaysiaRecentSevenDayRange(new Date('2026-07-28T15:59:59.000Z'))).toEqual({
      start: '2026-07-22',
      endInclusive: '2026-07-28',
      endExclusive: '2026-07-29',
      timeZone: 'Asia/Kuala_Lumpur',
    });
    expect(buildMalaysiaRecentSevenDayRange(new Date('2026-07-28T16:00:00.000Z'))).toEqual({
      start: '2026-07-23',
      endInclusive: '2026-07-29',
      endExclusive: '2026-07-30',
      timeZone: 'Asia/Kuala_Lumpur',
    });
  });

  it('sorts valid dates, same-day times, date-only, missing dates and stable ties', () => {
    const input = [
      { orderId: 5, orderNo: 'E', orderedAt: null },
      { orderId: 4, orderNo: 'D', orderedAt: '2026-07-23' },
      { orderId: 1, orderNo: 'A', orderedAt: '2026-07-23 15:30:10' },
      { orderId: 2, orderNo: 'B', orderedAt: '2026-07-22 18:00:00' },
      { orderId: 3, orderNo: 'C', orderedAt: '2026-07-23 08:15:00' },
    ];
    const sorted = sortOrdersChronologically(input);
    expect(sorted.map((item) => item.orderNo)).toEqual(['B', 'C', 'A', 'D', 'E']);
    expect(input.map((item) => item.orderNo)).toEqual(['E', 'D', 'A', 'B', 'C']);
    expect(compareOrdersChronologically(
      { orderId: 9, orderNo: 'SAME', orderedAt: '2026-07-23 09:00:00' },
      { orderId: 10, orderNo: 'SAME', orderedAt: '2026-07-23 09:00:00' },
    )).toBeLessThan(0);
  });
});
