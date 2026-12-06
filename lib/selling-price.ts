export type SellingPriceParseResult =
  | { ok: true; value: number | null }
  | { ok: false; error: string };

/** NULL / undefined = 未填写. 0 is a valid explicit price. */
export function isMissingSellingPrice(value: number | null | undefined): boolean {
  return value === null || value === undefined;
}

export function formatSellingPriceDisplay(value: number | null | undefined): string {
  if (isMissingSellingPrice(value)) return '未填写';
  return `RM${Number(value).toFixed(2)}`;
}

export function roundMoneyMyr(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Parse a user-entered selling price.
 * Empty / whitespace → null (clear / 未填写).
 * Rejects negatives, NaN, Infinity.
 */
export function parseSellingPriceInput(raw: string | null | undefined): SellingPriceParseResult {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  const trimmed = String(raw).trim();
  if (trimmed === '') return { ok: true, value: null };
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return { ok: false, error: '卖价必须是有效数字' };
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    return { ok: false, error: '卖价必须是有效数字' };
  }
  if (num < 0) {
    return { ok: false, error: '卖价不能为负数' };
  }
  return { ok: true, value: roundMoneyMyr(num) };
}

export function assertSellingPricePayload(
  sellingPriceMyr: unknown,
): SellingPriceParseResult {
  if (sellingPriceMyr === null) return { ok: true, value: null };
  if (typeof sellingPriceMyr !== 'number' || !Number.isFinite(sellingPriceMyr)) {
    return { ok: false, error: '卖价必须是数字或 null' };
  }
  if (sellingPriceMyr < 0) {
    return { ok: false, error: '卖价不能为负数' };
  }
  return { ok: true, value: roundMoneyMyr(sellingPriceMyr) };
}
