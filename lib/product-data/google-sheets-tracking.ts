/**
 * Google Sheets–specific Tracking projection.
 * Keeps courier waybills; excludes 1688 logistics numbers (LP…).
 * Does not mutate stored DB facts — projection only.
 */

export type TrackingKind = 'waybill' | 'logistics' | 'unknown';

export interface TypedTrackingValue {
  raw: string;
  normalized?: string | null;
  kind?: TrackingKind;
}

/** Known 1688 logistics-number pattern (extra safety when type metadata is missing). */
export function isKnownLogisticsNumber(value: string): boolean {
  const normalized = value.trim().toUpperCase();
  return /^LP[0-9A-Z]+$/.test(normalized);
}

export function isCourierTrackingNumber(entry: TypedTrackingValue | string): boolean {
  if (typeof entry === 'string') {
    return !isKnownLogisticsNumber(entry);
  }
  if (entry.kind === 'logistics') return false;
  if (entry.kind === 'waybill') return true;
  return !isKnownLogisticsNumber(entry.raw);
}

/**
 * Project courier waybill numbers for Google Sheets 包裹 Tracking.
 * - Prefer explicit kind metadata (waybill include / logistics exclude)
 * - LP… fallback exclude when kind is missing/unknown
 * - Preserve first-seen order; dedupe by normalized key
 */
export function projectCourierTrackingNumbersForGoogleSheets(
  entries: Array<TypedTrackingValue | string>,
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of entries) {
    const typed: TypedTrackingValue = typeof entry === 'string'
      ? { raw: entry, kind: 'unknown' }
      : entry;
    const display = typed.raw?.trim() ?? '';
    if (!display) continue;
    if (!isCourierTrackingNumber(typed)) continue;
    const key = (typed.normalized || display).trim().toUpperCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(display);
  }
  return result;
}
