import { describe, expect, it } from 'vitest';
import {
  dedupeFilename,
  formatPdfDownloadName,
  sortPdfLibraryDocumentsChronologically,
} from '@/lib/pdf-download-name';

describe('TC39: PDF download name uses date, order count, RMB total', () => {
  it('formats single-day download filename', () => {
    const name = formatPdfDownloadName({
      dateBasis: 'ordered_at',
      orderedAt: '2026-07-09T10:00:00Z',
      shippedAt: null,
      importedAt: '2026-07-10T10:00:00Z',
      orderCount: 3,
      totalRmb: 1250.6,
      orderDateMin: '2026-07-09',
      orderDateMax: '2026-07-09',
    });
    expect(name).toBe('2026-07-09_3单_RMB1250.60.pdf');
  });
});

describe('TC40: cross-day PDF uses date range', () => {
  it('uses min至max when order dates span multiple days', () => {
    const name = formatPdfDownloadName({
      dateBasis: 'ordered_at',
      orderedAt: '2026-07-09T10:00:00Z',
      shippedAt: null,
      importedAt: '2026-07-10T10:00:00Z',
      orderCount: 3,
      totalRmb: 1250.6,
      orderDateMin: '2026-07-08',
      orderDateMax: '2026-07-09',
    });
    expect(name).toBe('2026-07-08至2026-07-09_3单_RMB1250.60.pdf');
  });
});

describe('date basis fallback', () => {
  it('falls back to imported_at when ordered_at missing', () => {
    const name = formatPdfDownloadName({
      dateBasis: 'ordered_at',
      orderedAt: null,
      shippedAt: null,
      importedAt: '2026-07-10T08:00:00Z',
      orderCount: 1,
      totalRmb: 99,
      orderDateMin: null,
      orderDateMax: null,
    });
    expect(name).toMatch(/^2026-07-10_/);
  });

  it('dedupes colliding download names', () => {
    const existing = ['2026-07-09_3单_RMB1250.60.pdf'];
    expect(dedupeFilename('2026-07-09_3单_RMB1250.60.pdf', existing)).toBe(
      '2026-07-09_3单_RMB1250.60_02.pdf',
    );
  });

  it('sorts a selected PDF batch by the shared source chronology without mutating selection order', () => {
    const input = [
      { id: 4, ordered_at_min: null, order_no_min: 'E' },
      { id: 3, ordered_at_min: '2026-07-23', order_no_min: 'D' },
      { id: 1, ordered_at_min: '2026-07-23 15:30:10', order_no_min: 'A' },
      { id: 2, ordered_at_min: '2026-07-23 08:15:00', order_no_min: 'C' },
      { id: 5, ordered_at_min: '2026-07-22 18:00:00', order_no_min: 'B' },
    ];
    expect(sortPdfLibraryDocumentsChronologically(input).map((row) => row.order_no_min))
      .toEqual(['B', 'C', 'A', 'D', 'E']);
    expect(input.map((row) => row.order_no_min)).toEqual(['E', 'D', 'A', 'C', 'B']);
  });
});
