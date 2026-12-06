import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { Frame, Page } from 'playwright';
import type { CollectorConfig } from './config.js';
import type { CollectorDatabase, StoredOrder } from './database.js';
import { validatePrintUrl } from './core.js';
import { atomicWrite } from './storage.js';
import {
  comparableProductSignature,
  comparePrintSpecifications,
  detailItemCode,
  detailSpecificationCore,
  normalizeComparableSpecification,
  normalizeProductFact
} from './print-products.js';
import type { PrintSpecificationComparisonAdjustment } from './print-products.js';
import type { ProductLine } from './types.js';

export const PRINT_DIAGNOSTIC_ERROR_CODES = new Set([
  'PRODUCT_ORDER_MISMATCH',
  'PRINT_PAGE_STRUCTURE_UNKNOWN'
]);

const PRIVATE_PLACEHOLDERS = {
  buyer: '[REDACTED_BUYER]',
  phone: '[REDACTED_PHONE]',
  address: '[REDACTED_ADDRESS]',
  logistics: '[REDACTED_LOGISTICS]',
  secret: '[REDACTED_SECRET]',
  url: '[REDACTED_URL]'
} as const;

interface RawCell {
  text: string;
  rowSpan: number;
  colSpan: number;
  tag: string;
  className: string;
  id: string;
  data: Record<string, string>;
}

interface RawRow {
  rowIndex: number;
  section: 'THEAD' | 'TBODY' | 'TFOOT' | 'TABLE';
  text: string;
  hidden: boolean;
  display: string;
  visibility: string;
  ariaHidden: string | null;
  directCells: RawCell[];
  gridCells: Array<RawCell | null>;
}

export interface RawTable {
  frameIndex: number;
  frameUrl: string;
  tableIndex: number;
  className: string;
  id: string;
  hidden: boolean;
  display: string;
  visibility: string;
  ariaHidden: string | null;
  rows: RawRow[];
}

export interface ExpectedDiagnosticProduct {
  ordinal: number;
  itemCode: string;
  normalizedItemCode: string;
  productTitle: string;
  specification: string;
  specificationRaw: string;
  specificationComparable: string;
  quantity: string;
  signature: string;
  signatureRaw: string;
  signatureComparable: string;
  comparisonAdjustment: PrintSpecificationComparisonAdjustment | null;
  comparisonNotes: string[];
}

export interface DetectedDiagnosticProduct extends ExpectedDiagnosticProduct {
  tableIndex: number;
  rowIndex: number;
  frameIndex: number;
  rowSpan: number[];
  colSpan: number[];
  hidden: boolean;
  display: string;
  visibility: string;
  ariaHidden: string | null;
  suspectedTotalRow: boolean;
  suspectedGiftRow: boolean;
  suspectedBlankContinuationRow: boolean;
  suspectedDuplicateRow: boolean;
  matchResult: 'MATCHED' | 'MATCHED_WITH_PRINT_ARTIFACT_NORMALIZATION' | 'UNMATCHED' | 'HIDDEN';
  mismatchReasons: string[];
}

export interface ProductStructure {
  expectedProducts: ExpectedDiagnosticProduct[];
  detectedPrintProducts: DetectedDiagnosticProduct[];
  visibleDetectedPrintProducts: DetectedDiagnosticProduct[];
  mismatchReasons: string[];
}

export interface ReadinessObservation {
  elapsedMs: number;
  documentReadyState: string;
  fontsReady: boolean;
  orderIdPresent: boolean;
  productTablePresent: boolean;
  detectedProductRows: number;
  loading: boolean;
  bodyHeight: number;
  scrollHeight: number;
  frameCount: number;
  iframeCount: number;
  tableCount: number;
  signature: string;
}

export interface DiagnosticDatabaseSnapshot {
  logicalSha256: string;
  orders: number;
  allocations: number;
  processedHistory: number;
  targetOrder: {
    revision: number;
    collectionStatus: string;
    productLineCount: number;
    imageCompleteCount: number;
    pdfStatus: string;
    manifestStatus: string;
    complete: number;
    manualIgnored: number;
    lastError: string | null;
    lastCheckedAt: string;
  };
  retryRuns: number;
  targetAllocationCount: number;
}

export interface ProductionDatabaseSnapshot {
  path: string;
  size: number;
  mtime: string;
  sha256: string;
  integrity: string;
  foreignKeyCheckCount: number;
  userVersion: number;
  orders: number;
  products: number;
}

export interface PrintDiagnosticResult {
  orderId: string;
  outputDirectory: string;
  summaryPath: string;
  summaryText: string;
  stable: boolean;
  mismatchReasons: string[];
}

interface FrameInspection {
  frameIndex: number;
  frameUrl: string;
  title: string;
  bodyText: string;
  orderTime: string | null;
  shippingTime: string | null;
  bodyHeight: number;
  scrollHeight: number;
  iframeCount: number;
  tables: RawTable[];
  sanitizedHtml: string;
  hasOrderTotal: boolean;
  hasActualPayment: boolean;
  hasBuyerMessage: boolean;
  loginRequired: boolean;
  captcha: boolean;
  errorContent: boolean;
  loading: boolean;
}

function jsonText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function fileSha256(filename: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
}

function valueSha256(value: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function timestampDirectoryName(now: Date): string {
  return now.toISOString().replace(/[-:.]/g, '');
}

function sanitizeUrl(value: string, orderId: string): string {
  try {
    const url = new URL(value);
    const safe = new URL(`${url.protocol}//${url.host}${url.pathname}`);
    if (url.searchParams.get('order_id') === orderId) safe.searchParams.set('order_id', orderId);
    if (!/\.1688\.com$/i.test(url.hostname) && url.searchParams.has('scenario')) {
      safe.searchParams.set('scenario', url.searchParams.get('scenario') ?? '');
    }
    return safe.toString();
  } catch {
    return '(invalid)';
  }
}

export function sanitizeDiagnosticHtml(html: string, orderId: string): string {
  const protectedOrder = `__PRINT_DIAGNOSTIC_ORDER_${crypto
    .createHash('sha256')
    .update(orderId)
    .digest('hex')
    .slice(0, 16)}__`;
  return html
    .replaceAll(orderId, protectedOrder)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript\s*>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(
      /\s+(?:src|srcset|href|action|formaction)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
      ` data-redacted-url="${PRIVATE_PLACEHOLDERS.url}"`
    )
    .replace(
      /\s+(?:data-[\w-]*(?:token|cookie|session|credential|auth)[\w-]*|nonce)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
      ` data-redacted-secret="${PRIVATE_PLACEHOLDERS.secret}"`
    )
    .replace(/1[3-9]\d{9}/g, PRIVATE_PLACEHOLDERS.phone)
    .replace(/(?:\+?60[\s-]?)?0?1\d(?:[\s-]?\d){7,9}/g, PRIVATE_PLACEHOLDERS.phone)
    .replaceAll(protectedOrder, orderId);
}

function assertSanitized(html: string): void {
  if (/<script\b/i.test(html)) throw new Error('DIAGNOSTIC_SANITIZER_SCRIPT_REMAINED');
  if (/\bon[a-z]+\s*=/i.test(html)) throw new Error('DIAGNOSTIC_SANITIZER_HANDLER_REMAINED');
  if (/(?:cookie|authorization|access[_-]?token)\s*[:=]\s*["'][^"']+/i.test(html)) {
    throw new Error('DIAGNOSTIC_SANITIZER_SECRET_REMAINED');
  }
  if (/1[3-9]\d{9}/.test(html)) throw new Error('DIAGNOSTIC_SANITIZER_PHONE_REMAINED');
}

function normalizedItemCode(value: string): string {
  return normalizeProductFact(value).replace(/[^\p{L}\p{N}]+/gu, '');
}

function rawProductSignature(input: {
  itemCode: string;
  productTitle: string;
  specification: string;
  quantity: string;
}): string {
  return [
    normalizedItemCode(input.itemCode),
    normalizeProductFact(input.productTitle),
    normalizeProductFact(input.specification),
    normalizeProductFact(input.quantity)
  ].join('|');
}

export function expectedDiagnosticProducts(products: ProductLine[]): ExpectedDiagnosticProduct[] {
  return products.map((product, index) => {
    const itemCode = detailItemCode(product.specification);
    const specification = detailSpecificationCore(product.specification);
    const specificationComparable = normalizeComparableSpecification(specification);
    const signatureRaw = rawProductSignature({
      itemCode,
      productTitle: product.productTitle,
      specification,
      quantity: product.quantity
    });
    const signatureComparable = comparableProductSignature({
      itemCode,
      productTitle: product.productTitle,
      specification,
      quantity: product.quantity
    });
    return {
      ordinal: index + 1,
      itemCode,
      normalizedItemCode: normalizedItemCode(itemCode),
      productTitle: product.productTitle,
      specification,
      specificationRaw: specification,
      specificationComparable,
      quantity: product.quantity,
      signature: signatureComparable,
      signatureRaw,
      signatureComparable,
      comparisonAdjustment: null,
      comparisonNotes: []
    };
  });
}

function headerColumn(headers: string[], patterns: RegExp[]): number {
  return headers.findIndex((header) => patterns.some((pattern) => pattern.test(header)));
}

function expandedHeader(table: RawTable): string[] {
  const headerRows = table.rows.filter((row) => row.section === 'THEAD');
  const source = headerRows.at(-1) ?? table.rows[0];
  return (source?.gridCells ?? []).map((cell) => normalizeProductFact(cell?.text ?? ''));
}

function rowClassification(row: RawRow): {
  suspectedTotalRow: boolean;
  suspectedGiftRow: boolean;
  suspectedBlankContinuationRow: boolean;
} {
  const compact = normalizeProductFact(row.text);
  return {
    suspectedTotalRow: /(?:合计|总计|实付款|应付款|运费|优惠)/.test(compact),
    suspectedGiftRow: /(?:赠品|赠送|礼品)/.test(compact),
    suspectedBlankContinuationRow: row.directCells.length > 0 &&
      row.directCells.filter((cell) => normalizeProductFact(cell.text)).length <= 2
  };
}

export function analyzeProductStructure(
  tables: RawTable[],
  products: ProductLine[]
): ProductStructure {
  const expectedProducts = expectedDiagnosticProducts(products);
  const detected: DetectedDiagnosticProduct[] = [];
  for (const table of tables) {
    const headers = expandedHeader(table);
    const ordinalColumn = headerColumn(headers, [/^序号$/, /^编号$/]);
    const itemCodeColumn = headerColumn(headers, [/^货号$/, /商品编码/, /货品编码/]);
    const titleColumn = headerColumn(headers, [/货品名称/, /商品名称/, /^货品$/, /^商品$/]);
    const specificationColumn = headerColumn(headers, [/^规格/, /属性/]);
    const quantityColumn = headerColumn(headers, [/^数量/, /^采购数量/]);
    const unitPriceColumn = headerColumn(headers, [/^单价/, /价格/]);
    if ([titleColumn, quantityColumn].some((column) => column < 0)) continue;
    for (const row of table.rows.filter((candidate) => candidate.section !== 'THEAD')) {
      const classify = rowClassification(row);
      const title = row.gridCells[titleColumn]?.text?.trim() ?? '';
      const quantity = row.gridCells[quantityColumn]?.text?.trim() ?? '';
      const specification = specificationColumn >= 0
        ? row.gridCells[specificationColumn]?.text?.trim() ?? ''
        : '';
      const itemCode = itemCodeColumn >= 0
        ? row.gridCells[itemCodeColumn]?.text?.trim() ?? ''
        : '';
      const unitPrice = unitPriceColumn >= 0
        ? row.gridCells[unitPriceColumn]?.text?.trim() ?? ''
        : '';
      const ordinalText = ordinalColumn >= 0
        ? row.gridCells[ordinalColumn]?.text ?? ''
        : '';
      if (classify.suspectedTotalRow) continue;
      if (!title && !quantity && !specification && !itemCode) continue;
      const ordinal = Number.parseInt(ordinalText, 10);
      const specificationComparable = normalizeComparableSpecification(specification);
      const signatureRaw = rawProductSignature({
        itemCode,
        productTitle: title,
        specification,
        quantity
      });
      const signatureComparable = comparableProductSignature({
        itemCode,
        productTitle: title,
        specification,
        quantity
      });
      const comparisonNotes = normalizeProductFact(specification) === '--' &&
        specificationComparable === ''
        ? ['SPECIFICATION_PLACEHOLDER_NORMALIZED']
        : [];
      detected.push({
        ordinal: Number.isSafeInteger(ordinal) ? ordinal : detected.length + 1,
        itemCode,
        normalizedItemCode: normalizedItemCode(itemCode),
        productTitle: title,
        specification,
        specificationRaw: specification,
        specificationComparable,
        quantity,
        signature: signatureComparable,
        signatureRaw,
        signatureComparable,
        comparisonAdjustment: null,
        comparisonNotes,
        tableIndex: table.tableIndex,
        rowIndex: row.rowIndex,
        frameIndex: table.frameIndex,
        rowSpan: row.directCells.map((cell) => cell.rowSpan),
        colSpan: row.directCells.map((cell) => cell.colSpan),
        hidden: table.hidden || row.hidden,
        display: row.display,
        visibility: row.visibility,
        ariaHidden: row.ariaHidden,
        suspectedTotalRow: false,
        suspectedGiftRow: classify.suspectedGiftRow,
        suspectedBlankContinuationRow: classify.suspectedBlankContinuationRow || (!title && Boolean(quantity)),
        suspectedDuplicateRow: false,
        matchResult: table.hidden || row.hidden ? 'HIDDEN' : 'UNMATCHED',
        mismatchReasons: unitPrice || title || quantity ? [] : ['UNKNOWN_STRUCTURE']
      });
    }
  }
  const signatureCounts = new Map<string, number>();
  for (const product of detected.filter((entry) => !entry.hidden)) {
    signatureCounts.set(product.signature, (signatureCounts.get(product.signature) ?? 0) + 1);
  }
  for (const product of detected) {
    product.suspectedDuplicateRow = !product.hidden &&
      product.signature.length > 3 &&
      (signatureCounts.get(product.signature) ?? 0) > 1;
    if (product.suspectedDuplicateRow) product.mismatchReasons.push('DUPLICATE_PRINT_PRODUCT');
  }
  const visible = detected.filter((entry) => !entry.hidden);
  const unmatchedExpected = new Set(expectedProducts.map((entry) => entry.ordinal - 1));
  for (const printed of visible) {
    const exact = expectedProducts.findIndex(
      (expected, index) => unmatchedExpected.has(index) && expected.signature === printed.signature
    );
    if (exact >= 0) {
      unmatchedExpected.delete(exact);
      printed.matchResult = 'MATCHED';
      continue;
    }
    const adjusted = expectedProducts.findIndex((expected, index) => {
      if (!unmatchedExpected.has(index) ||
          !expected.normalizedItemCode ||
          expected.normalizedItemCode !== printed.normalizedItemCode ||
          normalizeProductFact(expected.productTitle) !== normalizeProductFact(printed.productTitle) ||
          normalizeProductFact(expected.quantity) !== normalizeProductFact(printed.quantity)) {
        return false;
      }
      return comparePrintSpecifications(
        expected.specificationRaw,
        printed.specificationRaw
      ).comparisonAdjustment === 'PRINT_DUPLICATED_TRAILING_W';
    });
    if (adjusted >= 0) {
      unmatchedExpected.delete(adjusted);
      printed.matchResult = 'MATCHED_WITH_PRINT_ARTIFACT_NORMALIZATION';
      printed.comparisonAdjustment = 'PRINT_DUPLICATED_TRAILING_W';
      printed.comparisonNotes.push('PRINT_DUPLICATED_TRAILING_W');
      continue;
    }
    const factMatch = expectedProducts.findIndex((expected, index) =>
      unmatchedExpected.has(index) &&
      normalizeProductFact(expected.productTitle) === normalizeProductFact(printed.productTitle) &&
      normalizeProductFact(expected.specificationComparable) ===
        normalizeProductFact(printed.specificationComparable) &&
      normalizeProductFact(expected.quantity) === normalizeProductFact(printed.quantity)
    );
    if (factMatch >= 0) {
      printed.mismatchReasons.push('PRODUCT_CODE_NORMALIZATION_DIFFERENCE');
      continue;
    }
    const quantityMismatch = expectedProducts.some((expected) =>
      normalizeProductFact(expected.productTitle) === normalizeProductFact(printed.productTitle) &&
      normalizeProductFact(expected.specificationComparable) ===
        normalizeProductFact(printed.specificationComparable) &&
      normalizeProductFact(expected.quantity) !== normalizeProductFact(printed.quantity)
    );
    if (quantityMismatch) printed.mismatchReasons.push('QUANTITY_MISMATCH');
    if (printed.suspectedBlankContinuationRow) printed.mismatchReasons.push('SPLIT_PRODUCT_ROW');
    if (printed.mismatchReasons.length === 0) printed.mismatchReasons.push('EXPECTED_PRODUCT_NOT_FOUND');
  }
  const mismatchReasons = new Set<string>();
  if (visible.length !== expectedProducts.length) {
    mismatchReasons.add(`EXPECTED_${expectedProducts.length}_DETECTED_${visible.length}`);
  }
  if (unmatchedExpected.size > 0) mismatchReasons.add('EXPECTED_PRODUCT_NOT_FOUND');
  if (detected.some((entry) => entry.hidden)) mismatchReasons.add('HIDDEN_ROW_PRESENT');
  for (const row of detected) for (const reason of row.mismatchReasons) mismatchReasons.add(reason);
  if (
    mismatchReasons.size === 0 &&
    visible.some((entry, index) => {
      const expected = expectedProducts[index];
      if (!expected) return true;
      if (entry.signature === expected.signature) return false;
      return !(
        entry.matchResult === 'MATCHED_WITH_PRINT_ARTIFACT_NORMALIZATION' &&
        entry.normalizedItemCode === expected.normalizedItemCode &&
        normalizeProductFact(entry.productTitle) === normalizeProductFact(expected.productTitle) &&
        normalizeProductFact(entry.quantity) === normalizeProductFact(expected.quantity) &&
        comparePrintSpecifications(
          expected.specificationRaw,
          entry.specificationRaw
        ).comparisonAdjustment === 'PRINT_DUPLICATED_TRAILING_W'
      );
    }) &&
    visible.every((entry) => expectedProducts.some((expected) =>
      entry.signature === expected.signature ||
      (
        entry.matchResult === 'MATCHED_WITH_PRINT_ARTIFACT_NORMALIZATION' &&
        entry.normalizedItemCode === expected.normalizedItemCode &&
        normalizeProductFact(entry.productTitle) === normalizeProductFact(expected.productTitle) &&
        normalizeProductFact(entry.quantity) === normalizeProductFact(expected.quantity) &&
        comparePrintSpecifications(
          expected.specificationRaw,
          entry.specificationRaw
        ).comparisonAdjustment === 'PRINT_DUPLICATED_TRAILING_W'
      )
    ))
  ) {
    mismatchReasons.add('ORDER_DIFFERENCE_ONLY');
  }
  if (detected.length === 0) mismatchReasons.add('UNKNOWN_STRUCTURE');
  return {
    expectedProducts,
    detectedPrintProducts: detected,
    visibleDetectedPrintProducts: visible,
    mismatchReasons: [...mismatchReasons]
  };
}

async function inspectFrame(frame: Frame, frameIndex: number, orderId: string): Promise<FrameInspection> {
  const inspected = await frame.evaluate(({ diagnosticOrderId, diagnosticFrameIndex }) => {
    const normalize = (value: string) => value.replace(/\s+/g, ' ').trim();
    const privateLabels = /(?:买家会员名|买家信息|收件人|收货人|联系人|联系电话|手机|电话|收货地址|详细地址|物流单号|运单号|快递单号)/;
    const replacementFor = (text: string) => {
      if (/(?:电话|手机|联系)/.test(text)) return '[REDACTED_PHONE]';
      if (/(?:地址)/.test(text)) return '[REDACTED_ADDRESS]';
      if (/(?:物流|运单|快递单)/.test(text)) return '[REDACTED_LOGISTICS]';
      return '[REDACTED_BUYER]';
    };
    const visibility = (element: Element) => {
      const html = element as HTMLElement;
      const style = getComputedStyle(element);
      const hidden = html.hidden || style.display === 'none' || style.visibility === 'hidden' ||
        element.getAttribute('aria-hidden') === 'true' || element.getClientRects().length === 0;
      return {
        hidden,
        display: style.display,
        visibility: style.visibility,
        ariaHidden: element.getAttribute('aria-hidden')
      };
    };
    const tables = Array.from(document.querySelectorAll('table')).map((table, tableIndex) => {
      const rows = Array.from(table.querySelectorAll('tr'));
      const grid: Array<Array<RawCell | null>> = Array.from({ length: rows.length }, () => []);
      const directRows: RawRow[] = [];
      rows.forEach((row, rowIndex) => {
        const cells = Array.from(row.querySelectorAll(':scope > th, :scope > td')).map((cell) => {
          const data = Object.fromEntries(Array.from(cell.attributes)
            .filter((attribute) => attribute.name.startsWith('data-') &&
              !/(?:token|cookie|session|auth|credential)/i.test(attribute.name))
            .map((attribute) => [attribute.name, attribute.value]));
          return {
            text: normalize(cell.textContent ?? ''),
            rowSpan: Math.max(1, Number((cell as HTMLTableCellElement).rowSpan) || 1),
            colSpan: Math.max(1, Number((cell as HTMLTableCellElement).colSpan) || 1),
            tag: cell.tagName,
            className: (cell as HTMLElement).className,
            id: (cell as HTMLElement).id,
            data
          } satisfies RawCell;
        });
        let column = 0;
        for (const cell of cells) {
          while (grid[rowIndex]![column]) column += 1;
          for (let rowOffset = 0; rowOffset < cell.rowSpan; rowOffset += 1) {
            const targetRow = rowIndex + rowOffset;
            if (rows[targetRow]?.parentElement !== row.parentElement) break;
            if (!grid[targetRow]) grid[targetRow] = [];
            for (let columnOffset = 0; columnOffset < cell.colSpan; columnOffset += 1) {
              grid[targetRow]![column + columnOffset] = cell;
            }
          }
          column += cell.colSpan;
        }
        const section = row.parentElement?.tagName;
        directRows.push({
          rowIndex,
          section: section === 'THEAD' || section === 'TBODY' || section === 'TFOOT'
            ? section
            : 'TABLE',
          text: normalize(row.textContent ?? ''),
          ...visibility(row),
          directCells: cells,
          gridCells: []
        });
      });
      directRows.forEach((row, index) => {
        row.gridCells = grid[index] ?? [];
      });
      return {
        frameIndex: diagnosticFrameIndex,
        frameUrl: location.href,
        tableIndex,
        className: (table as HTMLElement).className,
        id: (table as HTMLElement).id,
        ...visibility(table),
        rows: directRows
      } satisfies RawTable;
    });
    const bodyText = document.body?.innerText ?? '';
    const clone = document.documentElement.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('script, noscript').forEach((element) => element.remove());
    clone.querySelectorAll('*').forEach((element) => {
      for (const attribute of Array.from(element.attributes)) {
        if (/^on/i.test(attribute.name)) element.removeAttribute(attribute.name);
        else if (/^(?:src|srcset|href|action|formaction)$/i.test(attribute.name)) {
          element.setAttribute('data-redacted-url', '[REDACTED_URL]');
          element.removeAttribute(attribute.name);
        } else if (/(?:token|cookie|session|auth|credential|nonce)/i.test(attribute.name)) {
          element.setAttribute('data-redacted-secret', '[REDACTED_SECRET]');
          element.removeAttribute(attribute.name);
        }
      }
    });
    clone.querySelectorAll(
      '.cell-info-box.buyer, [data-buyer-info], [data-receiver], [data-address], [data-logistics]'
    ).forEach((element) => {
      element.textContent = replacementFor(element.textContent ?? '');
    });
    clone.querySelectorAll('tr, li, p, div, section, address').forEach((element) => {
      const text = normalize(element.textContent ?? '');
      if (privateLabels.test(text) && element.children.length <= 8) {
        element.textContent = replacementFor(text);
      }
    });
    const bodyHeight = Math.ceil(document.body?.getBoundingClientRect().height ?? 0);
    const scrollHeight = Math.max(
      document.documentElement?.scrollHeight ?? 0,
      document.body?.scrollHeight ?? 0
    );
    return {
      frameIndex: diagnosticFrameIndex,
      frameUrl: location.href,
      title: document.title,
      bodyText,
      orderTime: bodyText.match(/下单时间\s*[:：]?\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})/)?.[1] ?? null,
      shippingTime: bodyText.match(/发货时间\s*[:：]?\s*(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})/)?.[1] ?? null,
      bodyHeight,
      scrollHeight,
      iframeCount: document.querySelectorAll('iframe').length,
      tables,
      sanitizedHtml: `<!doctype html>\n${clone.outerHTML}`,
      hasOrderTotal: /(?:货品合计|商品合计|合计)/.test(bodyText),
      hasActualPayment: /(?:实付款|实际付款|应付金额)/.test(bodyText),
      hasBuyerMessage: /买家留言/.test(bodyText),
      loginRequired: /(?:扫码登录|请登录|立即登录)/.test(bodyText),
      captcha: /(?:验证码|滑块验证|安全验证)/.test(bodyText),
      errorContent: /(?:订单不存在|无权访问|无权限|系统繁忙|页面出错|访问异常)/.test(bodyText),
      loading: Array.from(document.querySelectorAll(
        '[class*="loading"], [class*="Loading"], [aria-busy="true"], [role="progressbar"]'
      )).some((element) => !visibility(element).hidden) || /(?:加载中|正在加载)/.test(bodyText),
      detectedOrderId: bodyText.includes(diagnosticOrderId)
    };
  }, { diagnosticOrderId: orderId, diagnosticFrameIndex: frameIndex });
  return inspected as FrameInspection;
}

async function readinessProbe(page: Page, orderId: string): Promise<ReadinessObservation> {
  const frames = page.frames();
  const frameValues = await Promise.all(frames.map(async (frame) => await frame.evaluate((targetOrder) => {
    const visible = (element: Element) => {
      const style = getComputedStyle(element);
      return style.display !== 'none' && style.visibility !== 'hidden' &&
        !(element as HTMLElement).hidden && element.getAttribute('aria-hidden') !== 'true' &&
        element.getClientRects().length > 0;
    };
    const tables = Array.from(document.querySelectorAll('table'));
    const productTables = tables.filter((table) => {
      const text = (table.querySelector('thead')?.textContent ?? table.querySelector('tr')?.textContent ?? '')
        .replace(/\s+/g, '');
      return /(?:货品|商品)(?:名称)?/.test(text) && /数量/.test(text);
    });
    const detectedProductRows = productTables.reduce((count, table) =>
      count + Array.from(table.querySelectorAll('tbody tr')).filter((row) => {
        const text = (row.textContent ?? '').replace(/\s+/g, '');
        return visible(row) && text.length > 0 && !/(?:合计|总计|运费|实付款)/.test(text);
      }).length, 0);
    const bodyText = document.body?.innerText ?? '';
    const loading = Array.from(document.querySelectorAll(
      '[class*="loading"], [class*="Loading"], [aria-busy="true"], [role="progressbar"]'
    )).some(visible) || /(?:加载中|正在加载)/.test(bodyText);
    return {
      readyState: document.readyState,
      orderIdPresent: bodyText.includes(targetOrder),
      productTablePresent: productTables.length > 0,
      detectedProductRows,
      loading,
      bodyHeight: Math.ceil(document.body?.getBoundingClientRect().height ?? 0),
      scrollHeight: Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0),
      iframeCount: document.querySelectorAll('iframe').length,
      tableCount: tables.length
    };
  }, orderId).catch(() => ({
    readyState: 'unavailable',
    orderIdPresent: false,
    productTablePresent: false,
    detectedProductRows: 0,
    loading: false,
    bodyHeight: 0,
    scrollHeight: 0,
    iframeCount: 0,
    tableCount: 0
  }))));
  const fontsReady = await page.evaluate(async () => {
    if (!('fonts' in document)) return true;
    return await Promise.race([
      document.fonts.ready.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 100))
    ]);
  }).catch(() => false);
  const readyState = frameValues[0]?.readyState ?? 'unavailable';
  const observation = {
    elapsedMs: 0,
    documentReadyState: readyState,
    fontsReady,
    orderIdPresent: frameValues.some((value) => value.orderIdPresent),
    productTablePresent: frameValues.some((value) => value.productTablePresent),
    detectedProductRows: frameValues.reduce((sum, value) => sum + value.detectedProductRows, 0),
    loading: frameValues.some((value) => value.loading),
    bodyHeight: frameValues.reduce((sum, value) => sum + value.bodyHeight, 0),
    scrollHeight: frameValues.reduce((sum, value) => sum + value.scrollHeight, 0),
    frameCount: frames.length,
    iframeCount: frameValues.reduce((sum, value) => sum + value.iframeCount, 0),
    tableCount: frameValues.reduce((sum, value) => sum + value.tableCount, 0),
    signature: ''
  };
  observation.signature = [
    observation.orderIdPresent,
    observation.productTablePresent,
    observation.detectedProductRows,
    observation.loading,
    observation.bodyHeight,
    observation.scrollHeight,
    observation.frameCount,
    observation.iframeCount,
    observation.tableCount
  ].join('|');
  return observation;
}

async function waitForDiagnosticReadiness(
  page: Page,
  orderId: string,
  timeoutMs: number,
  intervalMs: number
): Promise<{ stable: boolean; timeline: ReadinessObservation[] }> {
  const started = Date.now();
  const timeline: ReadinessObservation[] = [];
  let stableSamples = 0;
  let previousSignature = '';
  do {
    const observation = await readinessProbe(page, orderId);
    observation.elapsedMs = Date.now() - started;
    timeline.push(observation);
    const eligible = observation.orderIdPresent &&
      observation.productTablePresent &&
      !observation.loading &&
      ['interactive', 'complete'].includes(observation.documentReadyState) &&
      observation.fontsReady;
    stableSamples = eligible && observation.signature === previousSignature
      ? stableSamples + 1
      : eligible ? 1 : 0;
    previousSignature = observation.signature;
    if (stableSamples >= 4) return { stable: true, timeline };
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  } while (Date.now() - started < timeoutMs);
  return { stable: false, timeline };
}

function sanitizedBodySummary(value: string, orderId: string): string {
  const protectedOrder = '__DIAGNOSTIC_ORDER_ID__';
  return value
    .replaceAll(orderId, protectedOrder)
    .split(/\r?\n/)
    .map((line) => {
      if (/(?:电话|手机|联系)/.test(line)) return PRIVATE_PLACEHOLDERS.phone;
      if (/(?:收货地址|详细地址|地址\s*[:：])/.test(line)) return PRIVATE_PLACEHOLDERS.address;
      if (/(?:物流单号|运单号|快递单号)/.test(line)) return PRIVATE_PLACEHOLDERS.logistics;
      if (/(?:买家会员名|买家信息|收件人|收货人)/.test(line)) return PRIVATE_PLACEHOLDERS.buyer;
      return line;
    })
    .join(' ')
    .replace(/(?:cookie|authorization|access[_-]?token|session[_-]?id)\s*[:=]\s*\S+/gi, PRIVATE_PLACEHOLDERS.secret)
    .replace(/1[3-9]\d{9}/g, PRIVATE_PLACEHOLDERS.phone)
    .replaceAll(protectedOrder, orderId)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 800);
}

function screenshotDocument(input: {
  orderId: string;
  orderTime: string | null;
  structure: ProductStructure;
  hasOrderTotal: boolean;
  hasActualPayment: boolean;
}): string {
  const escape = (value: string) => value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
  const rows = input.structure.detectedPrintProducts.map((product) => `
    <tr class="${product.hidden ? 'hidden-row' : ''}">
      <td>${product.ordinal}</td>
      <td>${escape(product.itemCode)}</td>
      <td>${escape(product.productTitle)}</td>
      <td>${escape(product.specification)}</td>
      <td>${escape(product.quantity)}</td>
      <td>${escape(product.mismatchReasons.join(', ') || product.matchResult)}</td>
    </tr>`).join('');
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>
    body{font:14px Arial,"Microsoft YaHei",sans-serif;color:#172033;margin:24px;background:#fff}
    h1{font-size:20px;margin:0 0 12px}.meta{display:flex;gap:28px;margin-bottom:18px}
    table{width:100%;border-collapse:collapse}th,td{border:1px solid #9aa6b2;padding:8px;text-align:left}
    th{background:#edf2f7}.hidden-row{background:#fff0f0;color:#7b2734}
    .totals{margin-top:14px;padding:12px;border:1px solid #9aa6b2}
  </style><body><h1>1688 打印页商品结构（脱敏诊断）</h1>
  <div class="meta"><span>订单号：${escape(input.orderId)}</span>
  <span>下单时间：${escape(input.orderTime ?? '未检测到')}</span></div>
  <table><thead><tr><th>序号</th><th>货号</th><th>货品名称</th><th>规格</th><th>数量</th><th>诊断</th></tr></thead>
  <tbody>${rows}</tbody></table>
  <div class="totals">货品合计区域：${input.hasOrderTotal ? '已检测' : '未检测'}；
  实付款区域：${input.hasActualPayment ? '已检测' : '未检测'}</div></body></html>`;
}

function diagnosticSelectorSummary(
  inspections: FrameInspection[],
  structure: ProductStructure,
  orderId: string
) {
  const tables = inspections.flatMap((inspection) => inspection.tables);
  return {
    frames: inspections.map((inspection) => ({
      frameIndex: inspection.frameIndex,
      url: sanitizeUrl(inspection.frameUrl, orderId),
      tableCount: inspection.tables.length,
      bodyHeight: inspection.bodyHeight,
      scrollHeight: inspection.scrollHeight
    })),
    selectors: {
      table: tables.length,
      thead: tables.filter((table) => table.rows.some((row) => row.section === 'THEAD')).length,
      tbodyRows: tables.reduce(
        (sum, table) => sum + table.rows.filter((row) => row.section === 'TBODY').length,
        0
      ),
      visibleTables: tables.filter((table) => !table.hidden).length,
      hiddenTables: tables.filter((table) => table.hidden).length,
      detectedProductRows: structure.detectedPrintProducts.length,
      visibleDetectedProductRows: structure.visibleDetectedPrintProducts.length
    },
    tables: tables.map((table) => ({
      frameIndex: table.frameIndex,
      tableIndex: table.tableIndex,
      className: table.className,
      id: table.id,
      hidden: table.hidden,
      display: table.display,
      visibility: table.visibility,
      ariaHidden: table.ariaHidden,
      rowCount: table.rows.length,
      header: expandedHeader(table).map((value) => sanitizedBodySummary(value, orderId))
    }))
  };
}

function productStructureOutput(structure: ProductStructure) {
  const expectedProducts = structure.expectedProducts.map((expected) => {
    const matched = structure.visibleDetectedPrintProducts.find((printed) =>
      printed.signature === expected.signature ||
      (
        printed.matchResult === 'MATCHED_WITH_PRINT_ARTIFACT_NORMALIZATION' &&
        printed.normalizedItemCode === expected.normalizedItemCode &&
        normalizeProductFact(printed.productTitle) === normalizeProductFact(expected.productTitle) &&
        normalizeProductFact(printed.quantity) === normalizeProductFact(expected.quantity) &&
        comparePrintSpecifications(
          expected.specificationRaw,
          printed.specificationRaw
        ).comparisonAdjustment === 'PRINT_DUPLICATED_TRAILING_W'
      )
    );
    const sameFacts = structure.visibleDetectedPrintProducts.find((printed) =>
      normalizeProductFact(printed.productTitle) === normalizeProductFact(expected.productTitle) &&
      comparePrintSpecifications(
        expected.specificationRaw,
        printed.specificationRaw
      ).equivalent
    );
    const mismatchReasons: string[] = [];
    if (!matched) {
      if (sameFacts &&
          normalizeProductFact(sameFacts.quantity) !== normalizeProductFact(expected.quantity)) {
        mismatchReasons.push('QUANTITY_MISMATCH');
      } else if (sameFacts &&
          sameFacts.normalizedItemCode !== expected.normalizedItemCode) {
        mismatchReasons.push('PRODUCT_CODE_NORMALIZATION_DIFFERENCE');
      } else {
        mismatchReasons.push('EXPECTED_PRODUCT_NOT_FOUND');
      }
    }
    return {
      ...expected,
      tableIndex: matched?.tableIndex ?? null,
      rowIndex: matched?.rowIndex ?? null,
      frameIndex: matched?.frameIndex ?? null,
      rowSpan: matched?.rowSpan ?? [],
      colSpan: matched?.colSpan ?? [],
      hidden: false,
      display: matched?.display ?? null,
      visibility: matched?.visibility ?? null,
      ariaHidden: matched?.ariaHidden ?? null,
      suspectedTotalRow: false,
      suspectedGiftRow: false,
      suspectedBlankContinuationRow: false,
      suspectedDuplicateRow: matched?.suspectedDuplicateRow ?? false,
      matchResult: matched?.matchResult ?? 'NOT_FOUND',
      matchedDetectedSpecificationRaw: matched?.specificationRaw ?? null,
      matchedDetectedSpecificationComparable: matched?.specificationComparable ?? null,
      matchedDetectedSignatureRaw: matched?.signatureRaw ?? null,
      matchedDetectedSignatureComparable: matched?.signatureComparable ?? null,
      comparisonAdjustment: matched?.comparisonAdjustment ?? expected.comparisonAdjustment,
      comparisonNotes: matched?.comparisonNotes ?? expected.comparisonNotes,
      mismatchReasons
    };
  });
  return {
    expectedProducts,
    detectedPrintProducts: structure.detectedPrintProducts,
    visibleDetectedPrintProducts: structure.visibleDetectedPrintProducts,
    mismatchReasons: structure.mismatchReasons
  };
}

export function collectorDiagnosticDatabaseSnapshot(
  database: CollectorDatabase,
  orderId: string
): DiagnosticDatabaseSnapshot {
  const target = database.getOrder(orderId);
  if (!target) throw new Error('ORDER_NOT_FOUND');
  const result = {
    orders: Number((database.db.prepare('SELECT COUNT(*) count FROM orders').get() as { count: number }).count),
    allocations: Number((database.db.prepare(
      'SELECT COUNT(*) count FROM system_order_allocations'
    ).get() as { count: number }).count),
    processedHistory: Number((database.db.prepare(
      'SELECT COUNT(*) count FROM processed_order_history'
    ).get() as { count: number }).count),
    targetOrder: {
      revision: target.revision,
      collectionStatus: target.collection_status,
      productLineCount: target.product_line_count,
      imageCompleteCount: target.image_complete_count,
      pdfStatus: target.pdf_status,
      manifestStatus: target.manifest_status,
      complete: target.complete,
      manualIgnored: target.manual_ignored,
      lastError: target.last_error,
      lastCheckedAt: target.last_checked_at
    },
    retryRuns: Number((database.db.prepare(`
      SELECT COUNT(DISTINCT run_id) count FROM events
      WHERE order_number=? AND code='EXISTING_IMAGE_REUSED'
    `).get(orderId) as { count: number }).count),
    targetAllocationCount: Number((database.db.prepare(`
      SELECT COUNT(*) count FROM system_order_allocations WHERE order_number=?
    `).get(orderId) as { count: number }).count)
  };
  return { logicalSha256: valueSha256(result), ...result };
}

export function productionDatabaseSnapshot(filename: string): ProductionDatabaseSnapshot {
  const stat = fs.statSync(filename);
  const sha256 = fileSha256(filename);
  const database = new Database(filename, { readonly: true, fileMustExist: true });
  try {
    return {
      path: filename,
      size: stat.size,
      mtime: stat.mtime.toISOString(),
      sha256,
      integrity: String(database.pragma('integrity_check', { simple: true })),
      foreignKeyCheckCount: (database.pragma('foreign_key_check') as unknown[]).length,
      userVersion: Number(database.pragma('user_version', { simple: true })),
      orders: Number((database.prepare('SELECT COUNT(*) count FROM orders').get() as { count: number }).count),
      products: Number((database.prepare('SELECT COUNT(*) count FROM products').get() as { count: number }).count)
    };
  } finally {
    database.close();
  }
}

export function latestPrintDiagnosticError(
  database: CollectorDatabase,
  order: StoredOrder
): string | null {
  const event = database.db.prepare(`
    SELECT message FROM events
    WHERE order_number=? AND code='PDF_COLLECTION_FAILED'
    ORDER BY id DESC LIMIT 1
  `).get(order.order_number) as { message: string } | undefined;
  return printDiagnosticErrorFromMessage(order, event?.message);
}

export function latestPrintDiagnosticErrors(
  database: CollectorDatabase,
  orders: readonly StoredOrder[]
): Map<string, string | null> {
  if (orders.length === 0) return new Map();
  const events = database.db.prepare(`
    SELECT event.order_number, event.message
    FROM events AS event
    JOIN (
      SELECT order_number, MAX(id) AS latest_id
      FROM events
      WHERE code='PDF_COLLECTION_FAILED' AND order_number IS NOT NULL
      GROUP BY order_number
    ) AS latest ON latest.latest_id=event.id
  `).all() as Array<{ order_number: string; message: string }>;
  const latestMessages = new Map(events.map((event) => [event.order_number, event.message] as const));
  return new Map(orders.map((order) => [
    order.order_number,
    printDiagnosticErrorFromMessage(order, latestMessages.get(order.order_number))
  ]));
}

function printDiagnosticErrorFromMessage(
  order: StoredOrder,
  eventMessage: string | undefined
): string | null {
  const inner = eventMessage?.split(':').filter(Boolean).at(-1) ?? null;
  if (inner && PRINT_DIAGNOSTIC_ERROR_CODES.has(inner)) return inner;
  const outer = order.last_error?.split(':')[0] ?? null;
  return outer && PRINT_DIAGNOSTIC_ERROR_CODES.has(outer) ? outer : null;
}

export function printDiagnosticEligible(
  order: StoredOrder,
  diagnosticError: string | null
): boolean {
  return order.collection_status === 'REVIEW_REQUIRED' &&
    order.pdf_status === 'FAILED' &&
    diagnosticError != null &&
    PRINT_DIAGNOSTIC_ERROR_CODES.has(diagnosticError);
}

export function readExpectedProducts(
  config: CollectorConfig,
  database: CollectorDatabase,
  orderId: string
): ProductLine[] {
  const metadataPath = path.join(config.paths.metadata, `${orderId}.manifest.json`);
  let manifest: unknown;
  if (fs.existsSync(metadataPath)) {
    manifest = JSON.parse(fs.readFileSync(metadataPath, 'utf8')) as unknown;
  } else {
    const row = database.db.prepare(`
      SELECT manifest_json FROM order_revisions
      WHERE order_number=? ORDER BY revision DESC LIMIT 1
    `).get(orderId) as { manifest_json: string } | undefined;
    if (!row) throw new Error('DIAGNOSTIC_EXPECTED_PRODUCTS_MISSING');
    manifest = JSON.parse(row.manifest_json) as unknown;
  }
  const candidate = manifest as { orderNumber?: unknown; productLines?: unknown };
  if (candidate.orderNumber !== orderId || !Array.isArray(candidate.productLines)) {
    throw new Error('DIAGNOSTIC_EXPECTED_PRODUCTS_INVALID');
  }
  return candidate.productLines as ProductLine[];
}

export function buildPrintDiagnosticUrl(
  config: CollectorConfig,
  order: StoredOrder
): URL {
  const configured = new URL(config.baseUrl);
  const base = /\.1688\.com$/i.test(configured.hostname)
    ? new URL('https://air.1688.com')
    : configured;
  const target = new URL('/app/ctf-page/vm-seller-print/buyer-order-print.html', base);
  target.searchParams.set('order_id', order.order_number);
  if (!/\.1688\.com$/i.test(configured.hostname)) {
    try {
      const scenario = new URL(order.detail_url).searchParams.get('scenario');
      if (scenario) target.searchParams.set('scenario', scenario);
    } catch {
      // Test-only scenario propagation is optional.
    }
  }
  return validatePrintUrl(target.toString(), order.order_number, config.baseUrl);
}

export async function capturePrintDiagnostic(input: {
  page: Page;
  order: StoredOrder;
  expectedProducts: ProductLine[];
  requestedUrl: URL;
  outputRoot: string;
  timeoutMs: number;
  pollIntervalMs: number;
  collectorDbBefore: DiagnosticDatabaseSnapshot;
  productionDbBefore: ProductionDatabaseSnapshot;
  afterSnapshots: () => {
    collector: DiagnosticDatabaseSnapshot;
    production: ProductionDatabaseSnapshot;
  };
  now?: Date;
}): Promise<PrintDiagnosticResult> {
  const now = input.now ?? new Date();
  const outputDirectory = path.join(
    input.outputRoot,
    input.order.order_number,
    timestampDirectoryName(now)
  );
  fs.mkdirSync(outputDirectory, { recursive: true });
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const networkFailures: string[] = [];
  input.page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 500));
  });
  input.page.on('pageerror', (error) => pageErrors.push(error.message.slice(0, 500)));
  input.page.on('requestfailed', (request) => {
    networkFailures.push(`${request.method()} ${sanitizeUrl(request.url(), input.order.order_number)}`);
  });
  await input.page.goto(input.requestedUrl.toString(), {
    waitUntil: 'commit',
    timeout: input.timeoutMs
  });
  const readiness = await waitForDiagnosticReadiness(
    input.page,
    input.order.order_number,
    input.timeoutMs,
    input.pollIntervalMs
  );
  const frames = input.page.frames();
  const inspections = await Promise.all(
    frames.map(async (frame, index) => await inspectFrame(frame, index, input.order.order_number))
  );
  const allTables = inspections.flatMap((inspection) => inspection.tables);
  const structure = analyzeProductStructure(allTables, input.expectedProducts);
  const detailedStructure = productStructureOutput(structure);
  const main = inspections[0];
  if (!main) throw new Error('DIAGNOSTIC_PAGE_INSPECTION_EMPTY');
  const sanitizedFrames = inspections.map((inspection) => sanitizeDiagnosticHtml(
    inspection.sanitizedHtml,
    input.order.order_number
  ));
  sanitizedFrames.forEach(assertSanitized);
  const sanitizedHtml = sanitizedFrames.length === 1
    ? sanitizedFrames[0]!
    : `${sanitizedFrames[0]}\n${sanitizedFrames.slice(1).map((html, index) =>
      `<template data-diagnostic-frame="${index + 1}">${html}</template>`
    ).join('\n')}`;
  const finalUrl = sanitizeUrl(input.page.url(), input.order.order_number);
  const title = await input.page.title();
  const finalObservation = readiness.timeline.at(-1);
  const selectorSummary = diagnosticSelectorSummary(
    inspections,
    structure,
    input.order.order_number
  );
  const summary = {
    orderId: input.order.order_number,
    capturedAt: now.toISOString(),
    requestedUrl: sanitizeUrl(input.requestedUrl.toString(), input.order.order_number),
    finalUrl,
    redirected: finalUrl !== sanitizeUrl(input.requestedUrl.toString(), input.order.order_number),
    pageTitle: sanitizedBodySummary(title, input.order.order_number),
    stillOnBuyerOrderPrintPage: /\/app\/ctf-page\/vm-seller-print\/buyer-order-print\.html$/i.test(
      new URL(finalUrl).pathname
    ),
    documentReadyState: finalObservation?.documentReadyState ?? 'unavailable',
    fontsReady: finalObservation?.fontsReady ?? false,
    readiness: readiness.stable ? 'STABLE' : 'PAGE_NOT_STABLE',
    bodyHeight: main.bodyHeight,
    scrollHeight: main.scrollHeight,
    frameCount: inspections.length,
    iframeCount: inspections.reduce((sum, inspection) => sum + inspection.iframeCount, 0),
    tableCount: allTables.length,
    detectedOrderId: inspections.some((inspection) =>
      inspection.bodyText.includes(input.order.order_number)
    ) ? input.order.order_number : null,
    detectedOrderTime: inspections.map((inspection) => inspection.orderTime).find(Boolean) ?? null,
    detectedShippingTime: inspections.map((inspection) => inspection.shippingTime).find(Boolean) ?? null,
    expectedProductCount: input.expectedProducts.length,
    detectedPrintProductCount: structure.visibleDetectedPrintProducts.length,
    expectedProducts: detailedStructure.expectedProducts,
    detectedPrintProducts: detailedStructure.detectedPrintProducts,
    mismatchReasons: structure.mismatchReasons,
    loading: inspections.some((inspection) => inspection.loading),
    loginRequired: inspections.some((inspection) => inspection.loginRequired),
    captcha: inspections.some((inspection) => inspection.captcha),
    errorContent: inspections.some((inspection) => inspection.errorContent),
    productTablePresent: finalObservation?.productTablePresent ?? false,
    orderTotalPresent: inspections.some((inspection) => inspection.hasOrderTotal),
    actualPaymentPresent: inspections.some((inspection) => inspection.hasActualPayment),
    buyerMessagePresent: inspections.some((inspection) => inspection.hasBuyerMessage),
    bodyTextSummary: sanitizedBodySummary(main.bodyText, input.order.order_number),
    consoleErrors: consoleErrors.map((value) => sanitizedBodySummary(value, input.order.order_number)),
    pageErrors: pageErrors.map((value) => sanitizedBodySummary(value, input.order.order_number)),
    networkFailures,
    pdfGenerated: false,
    databaseModified: false
  };
  const summaryPath = path.join(outputDirectory, 'summary.json');
  const productStructurePath = path.join(outputDirectory, 'product-structure.json');
  const sanitizedHtmlPath = path.join(outputDirectory, 'sanitized-print-page.html');
  const selectorSummaryPath = path.join(outputDirectory, 'selector-summary.json');
  const readinessPath = path.join(outputDirectory, 'readiness-timeline.json');
  atomicWrite(summaryPath, jsonText(summary));
  atomicWrite(productStructurePath, jsonText(detailedStructure));
  atomicWrite(sanitizedHtmlPath, sanitizedHtml);
  atomicWrite(selectorSummaryPath, jsonText(selectorSummary));
  atomicWrite(readinessPath, jsonText({
    stable: readiness.stable,
    outcome: readiness.stable ? 'STABLE' : 'PAGE_NOT_STABLE',
    timeline: readiness.timeline
  }));
  await input.page.setContent(screenshotDocument({
    orderId: input.order.order_number,
    orderTime: summary.detectedOrderTime,
    structure,
    hasOrderTotal: summary.orderTotalPresent,
    hasActualPayment: summary.actualPaymentPresent
  }), { waitUntil: 'load' });
  const screenshotBytes = await input.page.screenshot({ fullPage: true, type: 'png' });
  const screenshotPath = path.join(outputDirectory, 'print-product-area.png');
  atomicWrite(screenshotPath, screenshotBytes);
  const after = input.afterSnapshots();
  const collectorUnchanged = after.collector.logicalSha256 === input.collectorDbBefore.logicalSha256;
  const productionUnchanged = after.production.sha256 === input.productionDbBefore.sha256 &&
    after.production.size === input.productionDbBefore.size &&
    after.production.mtime === input.productionDbBefore.mtime &&
    after.production.orders === input.productionDbBefore.orders &&
    after.production.products === input.productionDbBefore.products;
  const hashesPath = path.join(outputDirectory, 'hashes.json');
  atomicWrite(hashesPath, jsonText({
    files: [
      summaryPath,
      productStructurePath,
      sanitizedHtmlPath,
      screenshotPath,
      selectorSummaryPath,
      readinessPath
    ].map((filename) => ({
      filename: path.basename(filename),
      size: fs.statSync(filename).size,
      sha256: fileSha256(filename)
    })),
    collectorDatabase: {
      before: input.collectorDbBefore,
      after: after.collector,
      unchanged: collectorUnchanged
    },
    productionDatabase: {
      before: input.productionDbBefore,
      after: after.production,
      unchanged: productionUnchanged
    },
    rawHtmlStored: false,
    pdfGenerated: false,
    imagesDownloaded: false
  }));
  if (!collectorUnchanged || !productionUnchanged) {
    throw new Error('READ_ONLY_DIAGNOSTIC_MODIFIED_STATE');
  }
  return {
    orderId: input.order.order_number,
    outputDirectory,
    summaryPath,
    summaryText: [
      `订单 ${input.order.order_number}`,
      `readiness: ${readiness.stable ? 'STABLE' : 'PAGE_NOT_STABLE'}`,
      `expected: ${input.expectedProducts.length}`,
      `detected: ${structure.visibleDetectedPrintProducts.length}`,
      `difference: ${structure.mismatchReasons.join(', ') || 'NONE'}`,
      `path: ${outputDirectory}`
    ].join('\n'),
    stable: readiness.stable,
    mismatchReasons: structure.mismatchReasons
  };
}

export function productionDatabasePath(config: CollectorConfig): string {
  return config.jcDatabasePath;
}

export function resolvePrintDiagnosticDirectory(runtimeRoot: string, target: string): string {
  const diagnosticsRoot = path.resolve(runtimeRoot, 'diagnostics');
  const resolvedTarget = path.resolve(target);
  const relative = path.relative(diagnosticsRoot, resolvedTarget);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('LOCAL_DIRECTORY_NOT_ALLOWED');
  }
  if (!fs.existsSync(diagnosticsRoot) || !fs.existsSync(resolvedTarget)) {
    throw new Error('LOCAL_DIRECTORY_NOT_FOUND');
  }
  const rootStat = fs.lstatSync(diagnosticsRoot);
  const targetStat = fs.lstatSync(resolvedTarget);
  if (
    !rootStat.isDirectory() ||
    rootStat.isSymbolicLink() ||
    !targetStat.isDirectory() ||
    targetStat.isSymbolicLink()
  ) {
    throw new Error('LOCAL_DIRECTORY_NOT_ALLOWED');
  }
  const realRoot = fs.realpathSync.native(diagnosticsRoot);
  const realTarget = fs.realpathSync.native(resolvedTarget);
  const realRelative = path.relative(realRoot, realTarget);
  if (!realRelative || realRelative.startsWith('..') || path.isAbsolute(realRelative)) {
    throw new Error('LOCAL_DIRECTORY_NOT_ALLOWED');
  }
  return realTarget;
}
