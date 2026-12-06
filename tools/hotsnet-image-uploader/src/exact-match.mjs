export function normalizeProductCode(value) {
  return String(value ?? '').trim();
}
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function containsExactProductCode(rowText, productCode) {
  const code = normalizeProductCode(productCode);
  if (!code) return false;

  const boundary = '[^A-Za-z0-9_-]';
  const pattern = new RegExp(`(?:^|${boundary})${escapeRegExp(code)}(?=$|${boundary})`);
  return pattern.test(String(rowText ?? ''));
}

export function decideExactMatch(rowTexts, productCode) {
  const rows = Array.from(rowTexts ?? []);
  if (rows.length === 0) {
    return { matched: false, reason: 'SEARCH_RESULT_ZERO', index: -1 };
  }
  if (rows.length > 1) {
    return { matched: false, reason: 'SEARCH_RESULT_AMBIGUOUS', index: -1 };
  }
  if (!containsExactProductCode(rows[0], productCode)) {
    return { matched: false, reason: 'SEARCH_RESULT_NOT_EXACT', index: -1 };
  }
  return { matched: true, reason: '', index: 0 };
}
