import type { ParsedDocument } from '@/lib/pdf-parser';

/**
 * Product rows are the primary source of truth for import quantity integrity.
 * PDF footer "货品总量" is a secondary cross-check only — never used to invent,
 * average, overwrite, or delete product quantities.
 */

export type QuantityIntegrityStatus =
  | 'complete'
  | 'incomplete_product_rows'
  | 'source_summary_warning';

export interface ProductRowQuantityFact {
  pdfItemIndex: number;
  quantity: number;
  unitPrice: number;
  lineAmount: number;
}

export interface QuantityIntegrityInput {
  productRows: ProductRowQuantityFact[];
  declaredTotalQuantity: number | null;
  /** True when every expected sequential index from 1..N is present with no gaps/duplicates. */
  indexesComplete: boolean;
  /** True when every row has positive quantity, unit price, and line amount. */
  rowFieldsComplete: boolean;
  /**
   * Optional: line amounts sum matches order subtotal when available.
   * null = not evaluated; true/false = evaluated.
   */
  lineAmountSumMatchesSubtotal?: boolean | null;
  /** Optional expected product-row count from a stronger source (e.g. DB after prior import). */
  expectedProductRowCount?: number | null;
}

export interface QuantityIntegrityResult {
  status: QuantityIntegrityStatus;
  productRowCount: number;
  quantitySum: number;
  declaredTotalQuantity: number | null;
  warningCode?: string;
  userMessage: string;
  technicalDetail?: string;
  /** Declared-total mismatch alone must never produce quantity write plans. */
  mayGenerateQuantityWritePlan: false;
}

export function indexesAreComplete(indexes: number[]): boolean {
  if (indexes.length === 0) return false;
  const sorted = [...indexes].sort((a, b) => a - b);
  if (sorted[0] !== 1) return false;
  if (new Set(sorted).size !== sorted.length) return false;
  for (let i = 0; i < sorted.length; i += 1) {
    if (sorted[i] !== i + 1) return false;
  }
  return true;
}

function incompleteUserMessage(input: QuantityIntegrityInput, quantitySum: number): string {
  const expected = input.expectedProductRowCount;
  if (expected != null && expected > 0 && expected !== input.productRows.length) {
    return `商品读取不完整：PDF有${expected}项，当前读取${input.productRows.length}项`;
  }
  if (
    input.declaredTotalQuantity != null &&
    input.declaredTotalQuantity > 0 &&
    quantitySum !== input.declaredTotalQuantity
  ) {
    return `商品读取不完整：PDF声明总量 ${input.declaredTotalQuantity}，当前读取 ${input.productRows.length} 项、数量合计 ${quantitySum}`;
  }
  return '商品读取不完整';
}

/**
 * Integrity matrix:
 * A — rows complete + indexes complete + sum == declared → complete
 * B — missing/duplicate/gap rows OR sum mismatch without strong row proof → incomplete
 * C — rows strongly proven complete but declared total still differs → source_summary_warning
 */
export function evaluateQuantityIntegrity(input: QuantityIntegrityInput): QuantityIntegrityResult {
  const quantitySum = input.productRows.reduce((sum, row) => sum + (row.quantity || 0), 0);
  const declared = input.declaredTotalQuantity;
  const mismatch =
    declared != null && declared > 0 && input.productRows.length > 0 && quantitySum !== declared;

  const rowsStructurallyComplete =
    input.productRows.length > 0 && input.indexesComplete && input.rowFieldsComplete;

  if (!rowsStructurallyComplete) {
    return {
      status: 'incomplete_product_rows',
      productRowCount: input.productRows.length,
      quantitySum,
      declaredTotalQuantity: declared,
      warningCode: mismatch
        ? `declared_total_quantity_mismatch:${declared}:${quantitySum}`
        : input.productRows.length === 0
          ? 'missing_product_rows_from_pdf'
          : 'product_rows_incomplete',
      userMessage: incompleteUserMessage(input, quantitySum),
      technicalDetail: mismatch
        ? `declared_total_quantity_mismatch:${declared}:${quantitySum}`
        : 'product_rows_incomplete',
      mayGenerateQuantityWritePlan: false,
    };
  }

  // Strong proof required before demoting a declared-total mismatch to a summary warning.
  const stronglyValidated =
    rowsStructurallyComplete &&
    (input.lineAmountSumMatchesSubtotal === true || input.lineAmountSumMatchesSubtotal == null);

  if (mismatch) {
    // Case C: only after strong row proof may a remaining footer mismatch become a warning.
    if (stronglyValidated && input.lineAmountSumMatchesSubtotal === true) {
      return {
        status: 'source_summary_warning',
        productRowCount: input.productRows.length,
        quantitySum,
        declaredTotalQuantity: declared,
        warningCode: `source_summary_quantity_mismatch:${declared}:${quantitySum}`,
        userMessage: '商品资料已完整',
        technicalDetail: `PDF汇总数量 ${declared} 与商品行合计 ${quantitySum} 存在差异`,
        mayGenerateQuantityWritePlan: false,
      };
    }
    // Case B: mismatch without strong proof → incomplete (investigate missing/wrong rows).
    return {
      status: 'incomplete_product_rows',
      productRowCount: input.productRows.length,
      quantitySum,
      declaredTotalQuantity: declared,
      warningCode: `declared_total_quantity_mismatch:${declared}:${quantitySum}`,
      userMessage: incompleteUserMessage(input, quantitySum),
      technicalDetail: `declared_total_quantity_mismatch:${declared}:${quantitySum}`,
      mayGenerateQuantityWritePlan: false,
    };
  }

  return {
    status: 'complete',
    productRowCount: input.productRows.length,
    quantitySum,
    declaredTotalQuantity: declared,
    userMessage: '商品资料已完整',
    mayGenerateQuantityWritePlan: false,
  };
}

/**
 * Evaluate with an explicit "rows already strongly validated" switch for case C.
 * Callers must prove indexes, fields, no missing/duplicate rows, and line amounts first.
 */
export function evaluateQuantityIntegrityAfterStrongRowValidation(input: {
  productRows: ProductRowQuantityFact[];
  declaredTotalQuantity: number | null;
  lineAmountSumMatchesSubtotal: true;
}): QuantityIntegrityResult {
  return evaluateQuantityIntegrity({
    productRows: input.productRows,
    declaredTotalQuantity: input.declaredTotalQuantity,
    indexesComplete: indexesAreComplete(input.productRows.map((row) => row.pdfItemIndex)),
    rowFieldsComplete: input.productRows.every(
      (row) => row.quantity > 0 && row.unitPrice > 0 && row.lineAmount > 0,
    ),
    lineAmountSumMatchesSubtotal: true,
  });
}

export function extractDeclaredTotalFromWarnings(warnings: string[]): number | null {
  const match = warnings.find((w) => w.startsWith('declared_total_quantity_mismatch:'));
  if (!match) return null;
  const declared = Number(match.split(':')[1]);
  return Number.isFinite(declared) ? declared : null;
}

export function evaluateParsedDocumentQuantityIntegrity(
  parsed: ParsedDocument,
  options?: { expectedProductRowCount?: number | null; treatMismatchAsSummaryWarning?: boolean },
): QuantityIntegrityResult {
  const items = parsed.orders.flatMap((order) => order.items);
  const warnings = parsed.orders.flatMap((order) => order.warnings);
  const declaredFromWarning = extractDeclaredTotalFromWarnings(warnings);
  const hasMismatchWarning = warnings.some((w) => w.startsWith('declared_total_quantity_mismatch:'));
  const quantitySum = items.reduce((sum, item) => sum + item.originalQuantity, 0);

  const productRows = items.map((item) => ({
    pdfItemIndex: item.pdfItemIndex,
    quantity: item.originalQuantity,
    unitPrice: item.originalUnitPriceRmb,
    lineAmount: item.originalLineTotalRmb,
  }));

  const base = {
    productRows,
    declaredTotalQuantity: hasMismatchWarning
      ? declaredFromWarning
      : // When no mismatch warning, declared equals sum (consistent) or unknown.
        quantitySum,
    indexesComplete: indexesAreComplete(productRows.map((row) => row.pdfItemIndex)),
    rowFieldsComplete: productRows.every(
      (row) => row.quantity > 0 && row.unitPrice > 0 && row.lineAmount > 0,
    ),
    expectedProductRowCount: options?.expectedProductRowCount ?? null,
  };

  if (options?.treatMismatchAsSummaryWarning && hasMismatchWarning) {
    return evaluateQuantityIntegrityAfterStrongRowValidation({
      productRows,
      declaredTotalQuantity: declaredFromWarning,
      lineAmountSumMatchesSubtotal: true,
    });
  }

  return evaluateQuantityIntegrity({
    ...base,
    lineAmountSumMatchesSubtotal: null,
  });
}

export function explainQuantityIntegrity(result: QuantityIntegrityResult): {
  primaryMessage: string;
  technicalDetail?: string;
} {
  return {
    primaryMessage: result.userMessage,
    technicalDetail: result.technicalDetail,
  };
}

/** True when a warning code alone must not create DB write actions. */
export function warningMustNotGenerateWritePlan(code: string): boolean {
  return (
    code.startsWith('declared_total_quantity_mismatch:') ||
    code.startsWith('source_summary_quantity_mismatch:')
  );
}
