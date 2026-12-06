export function formatFullOrderNumber(orderNo: string | null | undefined): string {
  const value = orderNo?.trim() ?? '';
  if (!value || value === '__manual__') return '';
  return value;
}

/** Privacy mask for pages that still need obscured order numbers. Not used on receiving list. */
export function formatMaskedOrderNumber(orderNo: string | null | undefined): string {
  const value = orderNo?.trim() ?? '';
  if (!value || value === '__manual__') return '';
  if (value.length <= 8) return value;
  return `${value.slice(0, 4)}${'*'.repeat(Math.min(value.length - 8, 12))}${value.slice(-4)}`;
}

/** @deprecated Prefer formatMaskedOrderNumber for clarity. Kept for existing callers. */
export function maskOrderNumber(orderNo: string | null | undefined): string {
  return formatMaskedOrderNumber(orderNo);
}

export function uniqueOrderNumbers(values: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value?.trim();
    if (!trimmed || trimmed === '__manual__' || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

/** Receiving list / detail label: full single order number, or multi-order summary. */
export function formatOrderNumberLabel(orderNumbers: string[]): string {
  if (orderNumbers.length === 0) return '无';
  if (orderNumbers.length === 1) return formatFullOrderNumber(orderNumbers[0]);
  return `${orderNumbers.length}个来源订单`;
}
