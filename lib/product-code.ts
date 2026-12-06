export interface CodeSuggestion {
  next: string | null;
  width: number;
  prefix: string;
  numericTail: number | null;
}

const SIMPLE_NUMERIC_RE = /^(\d+)$/;
const PREFIX_NUMERIC_RE = /^([A-Za-z]*?)(\d+)$/;

export function parseProductCode(code: string): { prefix: string; numeric: string; width: number } | null {
  const trimmed = code.trim();
  if (!trimmed) return null;

  const simple = trimmed.match(SIMPLE_NUMERIC_RE);
  if (simple) {
    return { prefix: '', numeric: simple[1], width: simple[1].length };
  }

  const prefixed = trimmed.match(PREFIX_NUMERIC_RE);
  if (prefixed) {
    return { prefix: prefixed[1], numeric: prefixed[2], width: prefixed[2].length };
  }

  return null;
}

export function suggestNextCode(lastConfirmedCode: string): string | null {
  const parsed = parseProductCode(lastConfirmedCode);
  if (!parsed) return null;
  const nextNum = (parseInt(parsed.numeric, 10) + 1).toString().padStart(parsed.width, '0');
  return `${parsed.prefix}${nextNum}`;
}

function pickHighestNumericCode(usedCodes: string[]): string | null {
  let best: { code: string; numeric: number } | null = null;

  for (const raw of usedCodes) {
    const code = raw.trim();
    if (!code) continue;
    const parsed = parseProductCode(code);
    if (!parsed) continue;
    const numeric = parseInt(parsed.numeric, 10);
    if (!best || numeric > best.numeric) {
      best = { code, numeric };
    }
  }

  return best?.code ?? null;
}

export function getNextSuggestedCode(
  _shipmentId: number,
  usedCodes: string[],
  storedSuggestion: string | null,
): string | null {
  const usedSet = new Set(usedCodes.map((c) => c.trim()).filter(Boolean));

  let candidate: string | null = null;
  if (storedSuggestion?.trim()) {
    candidate = storedSuggestion.trim();
  } else {
    const base = pickHighestNumericCode(usedCodes);
    if (!base) return null;
    candidate = suggestNextCode(base);
  }

  while (candidate && usedSet.has(candidate)) {
    candidate = suggestNextCode(candidate);
  }

  return candidate;
}

export function findDuplicateCodes(codes: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const code of codes) {
    const c = code.trim();
    if (!c) continue;
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  const dups = new Map<string, number>();
  for (const [code, count] of counts) {
    if (count > 1) dups.set(code, count);
  }
  return dups;
}
