const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const LINE_BREAK_OR_TAB = /[\r\n\t]/;

export class LiveNameSuffixValidationError extends Error {
  constructor() {
    super('直播名称补充只能填写一行，最多24个字。');
  }
}

/** Normalizes the separately stored, product-level live-name addition. */
export function normalizeLiveNameSuffix(value: unknown): string {
  const input = typeof value === 'string' ? value : '';
  if (LINE_BREAK_OR_TAB.test(input) || CONTROL_CHARACTERS.test(input)) {
    throw new LiveNameSuffixValidationError();
  }

  let normalized = input.trim();
  if (
    normalized.length >= 2 &&
    ((normalized.startsWith('(') && normalized.endsWith(')')) ||
      (normalized.startsWith('（') && normalized.endsWith('）')))
  ) {
    normalized = normalized.slice(1, -1).trim();
  }

  if ([...normalized].length > 24) throw new LiveNameSuffixValidationError();
  return normalized;
}

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Combines an existing name fallback with a suffix without persisting a stale display cache. */
export function composeLiveDisplayName(baseName: string | null | undefined, suffix: unknown): string {
  const base = (baseName ?? '').trim();
  const normalizedSuffix = normalizeLiveNameSuffix(suffix);
  if (!base || !normalizedSuffix) return base;

  const duplicateSuffix = new RegExp(`[（(]${escapeRegex(normalizedSuffix)}[）)]$`);
  if (duplicateSuffix.test(base)) return base;
  return `${base}（${normalizedSuffix}）`;
}
