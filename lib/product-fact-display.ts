/**
 * Canonical product fact display helpers.
 * Full original name and full specification are source-of-truth fields.
 * Legacy color must never be appended to specification for display.
 */

export interface ProductFactFields {
  originalName?: string | null;
  originalSpec?: string | null;
  originalColor?: string | null;
  shortName?: string | null;
}

export interface ProductFactDisplay {
  fullName: string;
  specification: string;
  /** Always empty for display — color stays inside specification when present. */
  separateColor: string;
}

export function formatProductFactDisplay(input: ProductFactFields): ProductFactDisplay {
  const fullName = (input.originalName ?? '').trim();
  const specification = (input.originalSpec ?? '').trim();
  return {
    fullName,
    specification,
    separateColor: '',
  };
}

/** Count "颜色：" / "颜色:" occurrences in a display string (for regression guards). */
export function countColorLabelOccurrences(text: string): number {
  const matches = text.match(/颜色\s*[：:]/g);
  return matches?.length ?? 0;
}
