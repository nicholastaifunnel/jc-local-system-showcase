/**
 * Tracking normalization per JC Local System V1 spec:
 * NFKC, trim, collapse internal whitespace, uppercase ASCII, preserve leading zeros/hyphens/underscores.
 */
export function normalizeTracking(value: string): string {
  return value
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, '')
    .replace(/[a-z]/g, (c) => c.toUpperCase());
}

export function normalizeOrderNo(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, '');
}
