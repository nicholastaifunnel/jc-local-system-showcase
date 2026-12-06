import { parseSourceOrderedAt } from '@/lib/order-chronology';

/**
 * One-time visible-history maintenance cutover. Daily sync never deletes rows;
 * this guard only prevents older sync metadata from restoring retired history.
 */
export const GOOGLE_SHEETS_VISIBLE_HISTORY_CUTOFF = '2026-08-15';

export function isOnOrAfterGoogleSheetsVisibleHistoryCutoff(orderDate: string): boolean {
  const parsed = parseSourceOrderedAt(orderDate);
  return Boolean(
    parsed
    && parsed.time == null
    && parsed.date >= GOOGLE_SHEETS_VISIBLE_HISTORY_CUTOFF,
  );
}
