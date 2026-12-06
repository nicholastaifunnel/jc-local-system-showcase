import type { ProductLine } from './types.js';

export interface PrintProductRow {
  ordinal: number;
  itemCode: string;
  productTitle: string;
  specification: string;
  quantity: string;
  unitPrice: string;
}

export interface PrintProductMatch {
  printRows: PrintProductRow[];
  printOrderToDetailIndices: number[];
}

export type PrintSpecificationComparisonAdjustment = 'PRINT_DUPLICATED_TRAILING_W';

export interface PrintSpecificationComparison {
  equivalent: boolean;
  expectedComparable: string;
  detectedComparable: string;
  comparisonAdjustment: PrintSpecificationComparisonAdjustment | null;
}

export function normalizeProductFact(value: unknown): string {
  return String(value ?? '').normalize('NFKC')
    .replace(/[：﹕]/g, ':')
    .replace(/\s+/g, '')
    .toLocaleLowerCase('zh-CN');
}

export function normalizeComparableSpecification(value: unknown): string {
  const normalized = String(value ?? '').normalize('NFKC').trim();
  return normalized === '--' ? '' : normalized;
}

export function comparePrintSpecifications(
  expected: unknown,
  detectedPrint: unknown
): PrintSpecificationComparison {
  const expectedComparable = normalizeProductFact(normalizeComparableSpecification(expected));
  const detectedComparable = normalizeProductFact(normalizeComparableSpecification(detectedPrint));
  if (expectedComparable === detectedComparable) {
    return {
      equivalent: true,
      expectedComparable,
      detectedComparable,
      comparisonAdjustment: null
    };
  }

  const printArtifactCandidate = /\d+(?:\.\d+)?w(?!w)/gu;
  for (const measurement of expectedComparable.matchAll(printArtifactCandidate)) {
    if (measurement.index == null) continue;
    const insertionIndex = measurement.index + measurement[0].length;
    const expectedWithDuplicatedPrintW =
      `${expectedComparable.slice(0, insertionIndex)}w${expectedComparable.slice(insertionIndex)}`;
    if (expectedWithDuplicatedPrintW === detectedComparable) {
      return {
        equivalent: true,
        expectedComparable,
        detectedComparable,
        comparisonAdjustment: 'PRINT_DUPLICATED_TRAILING_W'
      };
    }
  }

  return {
    equivalent: false,
    expectedComparable,
    detectedComparable,
    comparisonAdjustment: null
  };
}

export function comparableProductSignature(input: {
  itemCode: string;
  productTitle: string;
  specification: string;
  quantity: string;
}): string {
  return [
    normalizeProductFact(input.itemCode).replace(/[^\p{L}\p{N}]+/gu, ''),
    normalizeProductFact(input.productTitle),
    normalizeProductFact(normalizeComparableSpecification(input.specification)),
    normalizeProductFact(input.quantity)
  ].join('|');
}

function trailingItemCode(specification: string): { core: string; itemCode: string } {
  const markers = [...specification.matchAll(/(?:^|\s)货号\s*[:：]\s*/gu)];
  const marker = markers.at(-1);
  if (marker?.index == null) return { core: specification.trim(), itemCode: '' };
  const itemCode = specification.slice(marker.index + marker[0].length).trim();
  if (!itemCode) return { core: specification.trim(), itemCode: '' };
  return {
    core: specification.slice(0, marker.index).trim(),
    itemCode
  };
}

export function detailItemCode(specification: string): string {
  return trailingItemCode(specification).itemCode;
}

export function detailSpecificationCore(specification: string): string {
  return trailingItemCode(specification).core;
}

function sameProduct(printRow: PrintProductRow, detail: ProductLine): boolean {
  if (normalizeProductFact(printRow.productTitle) !== normalizeProductFact(detail.productTitle)) return false;
  const specificationComparison = comparePrintSpecifications(
    detailSpecificationCore(detail.specification),
    printRow.specification
  );
  if (!specificationComparison.equivalent) return false;
  if (normalizeProductFact(printRow.quantity) !== normalizeProductFact(detail.quantity)) return false;
  const code = detailItemCode(detail.specification);
  if (specificationComparison.comparisonAdjustment) {
    return Boolean(printRow.itemCode) &&
      Boolean(code) &&
      normalizeProductFact(printRow.itemCode) === normalizeProductFact(code);
  }
  return !printRow.itemCode ||
    !code ||
    normalizeProductFact(printRow.itemCode) === normalizeProductFact(code);
}

export function matchPrintProducts(
  printRows: PrintProductRow[],
  detailProducts: ProductLine[]
): PrintProductMatch {
  if (printRows.length !== detailProducts.length) throw new Error('PRODUCT_ORDER_MISMATCH');
  const expectedOrdinals = printRows.map((_, index) => index + 1);
  if (printRows.some((row, index) => row.ordinal !== expectedOrdinals[index])) {
    throw new Error('PRINT_PRODUCT_ORDINAL_INVALID');
  }
  const unused = new Set(detailProducts.map((_, index) => index));
  const mapping: number[] = [];
  for (const row of printRows) {
    const candidates = [...unused].filter((index) => sameProduct(row, detailProducts[index]!));
    if (candidates.length !== 1) {
      throw new Error(candidates.length === 0 ? 'PRODUCT_ORDER_MISMATCH' : 'PRINT_PRODUCT_MATCH_AMBIGUOUS');
    }
    const match = candidates[0]!;
    unused.delete(match);
    mapping.push(match);
  }
  if (unused.size !== 0) throw new Error('PRODUCT_ORDER_MISMATCH');
  return { printRows, printOrderToDetailIndices: mapping };
}
