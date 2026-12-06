import type { PdfExtractionResult, PdfItem } from './pdf-types';
import { parseSourceOrderedAt } from './order-chronology';

type DeepSeekItem = PdfItem & { isBundle?: boolean; imageFile?: string; confidence?: number };
type DeepSeekExtractionResult = PdfExtractionResult & {
  orderShippingChargeCurrency?: string;
  orderShippingChargeSourceLabel?: string;
  orderShippingChargeConfidence?: number;
};

/**
 * 1688 readable PDF text is the source of truth for order facts (order no, tracking,
 * logistics, product name/spec/qty/price). Do not use AI/DeepSeek for factual fields.
 * Images are attached after parsing by item index and must not determine item facts or item count.
 */
const SUBTOTAL_LABELS = ['货品合计', '商品合计', '商品金额'];
const DISCOUNT_LABELS = ['优惠', '店铺优惠', '红包'];
const ACTUAL_PAID_LABELS = ['实付款', '实付金额', '应付总额'];
const FREIGHT_LABELS = ['运费', '快递费', '物流费', '配送费'];

const WAYBILL_LABELS = ['运单编号', '运单号'];
const LOGISTICS_LABELS = ['物流编号', '物流单号'];
const CARRIER_LABELS = ['物流公司', '快递公司'];
const ORDER_NO_LABELS = ['交易订单号', '订单号', '订单编号', '订单号码'];
const ORDER_DATE_LABELS = ['订单日期', '下单时间', '创建时间'];
const SHIP_DATE_LABELS = ['发货时间', '发货日期'];
const ITEM_NUMBER_LABELS = ['货号', '单品货号', '商品货号'];
const QUANTITY_LABELS = ['数量', '采购数量'];
const UNIT_PRICE_LABELS = ['单价', '单价（元）', '单价(元)', '价格'];
const LINE_AMOUNT_LABELS = ['金额', '小计', '实付'];
const TOTAL_QUANTITY_LABELS = ['货品总量'];

const PRODUCT_SECTION_MARKERS = ['商品信息', '货品信息', '商品清单'];
/** 1688 order numbers — prefer 511-prefix; keep as string (never Number). */
const ORDER_NO_CAPTURE = '(511\\d{13,}|\\d{16,22})';
const MONEY_RE = /(?:¥|￥)?\s*(-?\d+(?:\.\d{1,2})?)/;

const TRACKING_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{5,}$/;

export interface BuyerPreviewLogisticsSection {
  sectionIndex: number;
  tableHeaderLineIndex: number;
  carrier: string | null;
  waybillNumber: string | null;
  logisticsNumber: string | null;
}

export interface OrderPdfShipmentBlock {
  carrier: string | null;
  shipDate: string | null;
  waybillNumber: string | null;
  logisticsNumber: string | null;
}

export interface OrderPdfProductRow {
  /** Parser-only source table sequence, used for cross-page continuation dedupe/audit. */
  sourceRowIndex?: number;
  /** Source-table SKU is optional; it never controls row recognition or identity. */
  rawSku?: string | null;
  normalizedSku?: string | null;
  itemNumber: string | null;
  originalName: string;
  spec: string;
  color: string;
  quantity: number;
  unitPriceRmb: number;
  lineSubtotalRmb: number;
  allocatedDiscountRmb: number;
  linePayableRmb: number;
  shipmentBlockIndex: number | null;
  /** Parser-only logistics section metadata; not persisted when DB lacks per-item tracking fields. */
  sectionCarrier?: string | null;
  sectionWaybill?: string | null;
  sectionLogisticsNumber?: string | null;
  warnings: string[];
}

export interface BuyerPreviewRowDiagnostic {
  sequence: number;
  rawBlock: string;
  reason: string;
  lineRange: [number, number];
}

export interface OrderPdfCoverage {
  status: 'complete' | 'incomplete' | 'unsupported';
  parsedProductCount: number;
  parsedQuantitySum: number;
  declaredQuantityTotal: number | null;
  sequences: number[];
  duplicateSequences: number[];
  unparsedCandidateRows: BuyerPreviewRowDiagnostic[];
}

export interface OrderPdfFacts {
  orderNo: string;
  orderDate: string | null;
  shipmentBlocks: OrderPdfShipmentBlock[];
  waybillNumbers: string[];
  logisticsNumbers: string[];
  items: OrderPdfProductRow[];
  orderSubtotalRmb: number;
  orderDiscountRmb: number;
  orderPayableRmb: number;
  orderShippingChargeAmount: number;
  totalQuantity: number;
  coverage?: OrderPdfCoverage;
  orderWarnings: string[];
  extractionSource: 'pdf_text_layer';
}

/** Representative 1688 PDF text for order 5119943040534006438 (verifier fixture). */
export const SAMPLE_ORDER_PDF_TEXT_5119943040534006438 = `订单号
5119943040534006438
订单日期
2025-06-01 14:22:18
收货和物流信息
物流公司
极兔速递(JT)
运单编号
JT3166698782351
物流编号
LP00821903189551
商品信息
货号
6539-星星人便签本
跨境热卖星星人系列200页便签本加厚款书写不浸墨留言本小礼物
封面颜色：6539-星星人便签本【6款均发】 内页页数：200
数量
48
单价
1.54
金额
73.50
收货和物流信息
物流公司
极兔速递(JT)
运单编号
JT3166699509828
物流编号
LP00821905714019
商品信息
货号
6539-星星人便签本
跨境热卖星星人系列200页便签本加厚款书写不浸墨留言本小礼物
封面颜色：6539-星星人便签本【6款均发】 内页页数：200
数量
48
单价
1.54
金额
73.50
货品合计
147.00
运费
10.00
优惠
0.00
实付款
157.00`;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Normalize whitespace and full-width punctuation for safe label scanning. */
export function normalizePdfTextForParsing(text: string): string {
  return text
    .replace(/\u00a0/g, ' ')
    .replace(/[：]/g, ':')
    .replace(/[（]/g, '(')
    .replace(/[）]/g, ')')
    .replace(/\r\n/g, '\n');
}

export function sanitizeTrackingToken(raw: string): string | null {
  const token = raw.trim().replace(/^[：:\s]+/, '').split(/\s+/)[0]?.trim() ?? '';
  if (!token || !TRACKING_TOKEN_RE.test(token)) return null;
  if (/[\u4e00-\u9fff]/.test(token)) return null;
  if (/^1\d{10}$/.test(token)) return null;
  return token;
}

/** Extract every labeled token occurrence (not first-only). */
export function extractAllLabeledTokens(text: string, labels: string[]): string[] {
  if (!text) return [];

  const normalized = normalizePdfTextForParsing(text);
  const results: string[] = [];
  const seen = new Set<string>();

  const tryAdd = (raw: string | undefined) => {
    const token = sanitizeTrackingToken(raw ?? '');
    if (token && !seen.has(token)) {
      seen.add(token);
      results.push(token);
    }
  };

  const lines = normalized.split('\n').map((line) => line.trim()).filter(Boolean);
  for (const line of lines) {
    for (const label of labels) {
      const idx = line.indexOf(label);
      if (idx < 0) continue;
      const afterLabel = line.slice(idx + label.length);
      const match = afterLabel.match(/^[：:\s]*([A-Za-z0-9][A-Za-z0-9_-]+)/);
      tryAdd(match?.[1]);
    }
  }

  const compact = normalized.replace(/\s+/g, ' ');
  for (const label of labels) {
    const pattern = new RegExp(`${escapeRegExp(label)}[：:\\s]+([A-Za-z0-9][A-Za-z0-9_-]+)`, 'gi');
    for (const match of compact.matchAll(pattern)) {
      tryAdd(match[1]);
    }
  }

  return results;
}

function extractFirstLabeledValue(text: string, labels: string[]): string | null {
  const normalized = normalizePdfTextForParsing(text);
  const lines = normalized.split('\n').map((line) => line.trim()).filter(Boolean);

  for (const line of lines) {
    for (const label of labels) {
      const idx = line.indexOf(label);
      if (idx < 0) continue;
      const after = line.slice(idx + label.length).replace(/^[：:\s]+/, '').trim();
      if (after) return after.split(/\s+/)[0]?.trim() || after;
    }
  }

  const compact = normalized.replace(/\s+/g, ' ');
  for (const label of labels) {
    const pattern = new RegExp(`${escapeRegExp(label)}[：:\\s]+([^\\n\\r]{2,80})`, 'i');
    const match = compact.match(pattern);
    if (match?.[1]) return match[1].trim();
  }

  return null;
}

const SOURCE_ORDERED_AT_CAPTURE =
  /(\d{4}[-/]\d{2}[-/]\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?)/;

/** Extract source-local order timestamps without truncating the time at whitespace. */
export function extractSourceOrderedAtCandidates(text: string): string[] {
  const normalized = normalizePdfTextForParsing(text);
  const values: string[] = [];
  const seen = new Set<string>();
  const add = (candidate: string | undefined) => {
    const parsed = parseSourceOrderedAt(candidate);
    if (!parsed || seen.has(parsed.normalized)) return;
    seen.add(parsed.normalized);
    values.push(parsed.normalized);
  };

  const compact = normalized.replace(/\s+/g, ' ');
  const labels = ORDER_DATE_LABELS.map(escapeRegExp).join('|');
  const pattern = new RegExp(
    `(?:${labels})[：:\\s]*${SOURCE_ORDERED_AT_CAPTURE.source}`,
    'g',
  );
  for (const match of compact.matchAll(pattern)) add(match[1]);
  return values;
}

function parseMoneyValue(raw: string | null | undefined): number | null {
  if (!raw) return null;
  // Support thousand separators such as 1,760.50
  const cleaned = raw.replace(/,/g, '');
  const match = cleaned.match(MONEY_RE);
  if (!match?.[1]) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
}

function isLikelyStandaloneMoneyLine(line: string): boolean {
  // Accept summary-only lines such as "0.00", "-176.05 元", "1,760.50".
  // Reject product rows that merely begin with a quantity/index digit.
  return /^(?:¥|￥)?\s*-?[\d,]+\.?\d*\s*元?$/.test(line.trim());
}

function extractLabeledMoney(text: string, labels: string[]): number | null {
  const normalized = normalizePdfTextForParsing(text);
  const lines = normalized.split('\n');

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    // Buyer-preview table headers contain "优惠（元）" but are not summary values.
    if (isBuyerPreviewTableHeaderLine(line)) continue;
    for (const label of labels) {
      if (!line.includes(label)) continue;
      const inline = line.slice(line.indexOf(label) + label.length);
      const inlineValue = parseMoneyValue(inline);
      if (inlineValue !== null) return inlineValue;

      for (let j = i + 1; j < Math.min(i + 4, lines.length); j += 1) {
        const next = lines[j].trim();
        if (!next || PRODUCT_SECTION_MARKERS.some((m) => next.includes(m))) break;
        if (isBuyerPreviewTableHeaderLine(next)) break;
        // Only accept dedicated money lines; never borrow a product-row leading digit.
        if (!isLikelyStandaloneMoneyLine(next)) continue;
        const nextValue = parseMoneyValue(next);
        if (nextValue !== null) return nextValue;
      }
    }
  }

  const compact = normalized.replace(/\s+/g, ' ');
  for (const label of labels) {
    // Require an explicit separator so "优惠（元）" column headers never match.
    const pattern = new RegExp(`${escapeRegExp(label)}[：:\\s]+${MONEY_RE.source}`, 'i');
    const match = compact.match(pattern);
    const value = parseMoneyValue(match?.[0] ?? '');
    if (value !== null) return value;
  }

  return null;
}

/**
 * Extract 1688 transaction order number from PDF text layer.
 * Priority: 交易订单号 label → 订单详情单 -- → order_id= URL → other order labels (511 only).
 * Never treats waybill / logistics / phone / item numbers as order numbers.
 */
export function extract1688OrderNumber(text: string): string {
  const normalized = normalizePdfTextForParsing(text);

  const txnInline = normalized.match(
    new RegExp(`交易订单号\\s*[：:]\\s*${ORDER_NO_CAPTURE}`),
  );
  if (txnInline?.[1]) return txnInline[1];

  const lines = normalized.split('\n').map((line) => line.trim());
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.includes('交易订单号')) continue;

    const inline = line.match(new RegExp(`交易订单号\\s*[：:]\\s*${ORDER_NO_CAPTURE}`));
    if (inline?.[1]) return inline[1];

    if (i + 1 < lines.length) {
      const next = lines[i + 1].replace(/\s+/g, '');
      const m = next.match(new RegExp(`^${ORDER_NO_CAPTURE}`));
      if (m?.[1]) return m[1];
    }
  }

  const titleMatch = normalized.match(new RegExp(`订单详情单\\s*--\\s*${ORDER_NO_CAPTURE}`));
  if (titleMatch?.[1]) return titleMatch[1];

  const urlMatch = normalized.match(/order_id=(\d{16,22})/);
  if (urlMatch?.[1]) return urlMatch[1];

  for (const label of ORDER_NO_LABELS.slice(1)) {
    const compact = normalized.replace(/\s+/g, ' ');
    const pattern = new RegExp(`${escapeRegExp(label)}[：:\\s]+(511\\d{13,})`, 'i');
    const match = compact.match(pattern);
    if (match?.[1]) return match[1];
  }

  return '';
}

function extractOrderNumber(text: string): string {
  const fromLabels = extract1688OrderNumber(text);
  if (fromLabels) return fromLabels;

  const normalized = normalizePdfTextForParsing(text);
  const lines = normalized.split('\n').map((line) => line.trim());

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const label of ORDER_NO_LABELS) {
      if (line === label && i + 1 < lines.length) {
        const candidate = lines[i + 1].replace(/\s+/g, '');
        const match = candidate.match(new RegExp(`^${ORDER_NO_CAPTURE}`));
        if (match?.[1]) return match[1];
      }
      if (line.startsWith(label)) {
        const candidate = line.slice(label.length).replace(/^[：:\s]+/, '').replace(/\s+/g, '');
        const match = candidate.match(new RegExp(`^${ORDER_NO_CAPTURE}`));
        if (match?.[1]) return match[1];
      }
    }
  }

  return '';
}

function splitShipmentSections(text: string): string[] {
  const normalized = normalizePdfTextForParsing(text);
  const parts = normalized.split(/收货和物流信息/);
  return parts.slice(1);
}

function parseShipmentBlock(sectionText: string): OrderPdfShipmentBlock {
  const waybills = extractAllLabeledTokens(sectionText, WAYBILL_LABELS);
  const logistics = extractAllLabeledTokens(sectionText, LOGISTICS_LABELS);
  return {
    carrier: extractFirstLabeledValue(sectionText, CARRIER_LABELS),
    shipDate: extractFirstLabeledValue(sectionText, SHIP_DATE_LABELS),
    waybillNumber: waybills[0] ?? null,
    logisticsNumber: logistics[0] ?? null,
  };
}

/** Detect color/spec label lines; value capture is not used for truncating stored spec. */
const COLOR_LABEL_PATTERN = /(?:颜色分类|封面颜色|颜色|款式)[：:]/i;
const SPEC_LABEL_PATTERN = /(?:规格|尺寸|包装|内页页数|数量规则|型号)[：:]/i;
const COLOR_VALUE_EXTRACT_PATTERN =
  /(?:颜色分类|封面颜色|颜色|款式)[：:]\s*([\s\S]+?)(?=(?:规格|尺寸|包装|内页页数|数量规则|型号)[：:]|$)/i;

/**
 * Join PDF table-cell soft-wrap lines into one continuous string.
 * CJK wraps join without inserting spaces; Latin word wraps keep a single space.
 * Intra-line spaces are preserved.
 */
export function joinPdfCellLines(lines: string[]): string {
  const parts = lines
    .map((line) => line.replace(/\t/g, ' ').trim())
    .filter(Boolean);
  if (parts.length === 0) return '';

  let out = parts[0];
  for (let i = 1; i < parts.length; i += 1) {
    const next = parts[i];
    if (shouldJoinPdfSoftWrapWithoutSpace(out, next)) {
      out += next;
    } else {
      out = `${out} ${next}`;
    }
  }
  return out.replace(/[ \t]{2,}/g, ' ').trim();
}

function isCjkChar(ch: string): boolean {
  return /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/.test(ch);
}

function isCjkAdjacentChar(ch: string): boolean {
  return (
    isCjkChar(ch) ||
    /[0-9０-９（）()【】\[\]「」『』《》%％.·+\-_/]/.test(ch)
  );
}

function shouldJoinPdfSoftWrapWithoutSpace(prev: string, next: string): boolean {
  if (!prev || !next) return true;
  const a = prev[prev.length - 1]!;
  const b = next[0]!;
  // English word wrap: multi-letter tokens keep a space ("Notebook" + "cover").
  // Single-letter unit wraps still join ("2.5m" + "m DIY" → "2.5mm DIY").
  if (/[A-Za-z]{2,}$/.test(prev) && /^[A-Za-z]{2,}/.test(next)) return false;
  // Digit then Chinese description usually keeps a space ("K7101-3 多功能镊子").
  if (/[0-9]/.test(a) && isCjkChar(b)) return false;
  // CJK soft wraps and latin+CJK product tokens ("diy" + "解压") join tightly.
  if (isCjkChar(b)) return true;
  if (isCjkChar(a) && isCjkAdjacentChar(b)) return true;
  // SKU / model soft wraps: "K7101-" + "3…", "HC2-" + "5.2", "12*18*" + "7mm"
  if (/[-#_./*]/.test(a) && /[A-Za-z0-9]/.test(b)) return true;
  if (/[A-Za-z0-9]/.test(a) && /[0-9]/.test(b)) return true;
  // Single-letter / digit-letter unit continuations ("m" + "m", "m" + "2").
  if (/[A-Za-z]/.test(a) && /[A-Za-z0-9]/.test(b)) return true;
  return false;
}

/** Legacy color field for DB/DeepSeek context only — never used to rebuild or append to spec. */
function extractLegacyColorValue(blob: string): string {
  const match = blob.match(COLOR_VALUE_EXTRACT_PATTERN);
  if (!match?.[1]) return '';
  return joinPdfCellLines(match[1].split(/\n/)).trim();
}

/**
 * Spec is the complete 规格 cell text. Color is extracted only for legacy storage.
 * Never rebuilds spec by concatenating color + labeled fragments.
 */
function parseColorAndSpec(blob: string): { color: string; spec: string } {
  const spec = blob.includes('\n')
    ? joinPdfCellLines(blob.split('\n'))
    : blob.replace(/\s+/g, ' ').trim();
  return {
    color: extractLegacyColorValue(spec),
    spec,
  };
}

function isLabelLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  return [
    ...ORDER_NO_LABELS,
    ...ORDER_DATE_LABELS,
    ...SHIP_DATE_LABELS,
    ...CARRIER_LABELS,
    ...WAYBILL_LABELS,
    ...LOGISTICS_LABELS,
    ...ITEM_NUMBER_LABELS,
    ...QUANTITY_LABELS,
    ...UNIT_PRICE_LABELS,
    ...LINE_AMOUNT_LABELS,
    '货品合计',
    '运费',
    '优惠',
    '实付款',
    '实付金额',
    '收货和物流信息',
    ...PRODUCT_SECTION_MARKERS,
  ].some((label) => trimmed === label || trimmed.startsWith(`${label}:`) || trimmed.startsWith(`${label}：`));
}

function parseProductSections(text: string): OrderPdfProductRow[] {
  const normalized = normalizePdfTextForParsing(text);
  const sections = normalized.split(/商品信息|货品信息/);
  const items: OrderPdfProductRow[] = [];

  sections.slice(1).forEach((section, sectionIndex) => {
    const lines = section.split('\n').map((l) => l.trim()).filter(Boolean);
    let itemNumber: string | null = null;
    let quantity = 0;
    let unitPriceRmb = 0;
    let lineSubtotalRmb = 0;
    const nameLines: string[] = [];
    const specLines: string[] = [];
    const warnings: string[] = [];

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.includes('收货和物流信息') || line.includes('货品合计')) break;

      for (const label of ITEM_NUMBER_LABELS) {
        if (line === label && i + 1 < lines.length) {
          itemNumber = lines[i + 1].trim();
          i += 1;
          continue;
        }
        if (line.startsWith(label)) {
          itemNumber = line.slice(label.length).replace(/^[：:\s]+/, '').trim() || null;
        }
      }

      for (const label of QUANTITY_LABELS) {
        if (line === label && i + 1 < lines.length) {
          quantity = Number(lines[i + 1].replace(/[^\d.]/g, '')) || 0;
          i += 1;
          continue;
        }
        if (line.startsWith(label)) {
          quantity = Number(line.slice(label.length).replace(/[^\d.]/g, '')) || 0;
        }
      }

      for (const label of UNIT_PRICE_LABELS) {
        if (line === label && i + 1 < lines.length) {
          unitPriceRmb = extractLabeledMoney(`${label}\n${lines[i + 1]}`, [label]) ?? 0;
          i += 1;
          continue;
        }
        if (line.startsWith(label)) {
          unitPriceRmb = extractLabeledMoney(line, [label]) ?? 0;
        }
      }

      for (const label of LINE_AMOUNT_LABELS) {
        if (line === label && i + 1 < lines.length) {
          lineSubtotalRmb = extractLabeledMoney(`${label}\n${lines[i + 1]}`, [label]) ?? 0;
          i += 1;
          continue;
        }
        if (line.startsWith(label)) {
          lineSubtotalRmb = extractLabeledMoney(line, [label]) ?? 0;
        }
      }

      if (COLOR_LABEL_PATTERN.test(line) || SPEC_LABEL_PATTERN.test(line)) {
        specLines.push(line);
        continue;
      }

      if (!isLabelLine(line) && quantity === 0 && unitPriceRmb === 0 && lineSubtotalRmb === 0) {
        if (line.length >= 4 && /[\u4e00-\u9fff]/.test(line)) {
          nameLines.push(line);
        }
      }
    }

    if (quantity <= 0) {
      warnings.push('missing_quantity_from_pdf');
    }
    if (unitPriceRmb <= 0) {
      warnings.push('missing_unit_price_from_pdf');
    }
    if (lineSubtotalRmb <= 0 && quantity > 0 && unitPriceRmb > 0) {
      lineSubtotalRmb = Math.round(quantity * unitPriceRmb * 100) / 100;
    }

    const originalName = joinPdfCellLines(nameLines);
    if (!originalName) {
      return;
    }

    const variantBlob = specLines.join('\n');
    const { color, spec } = parseColorAndSpec(variantBlob);

    items.push({
      itemNumber,
      originalName,
      spec: spec || joinPdfCellLines(specLines),
      color,
      quantity,
      unitPriceRmb,
      lineSubtotalRmb,
      allocatedDiscountRmb: 0,
      linePayableRmb: lineSubtotalRmb,
      shipmentBlockIndex: sectionIndex,
      warnings,
    });
  });

  return items;
}

// --- 1688 buyer order preview table parser (generalized pipeline; PDF text only) ---

/**
 * Accept an optional, bounded pricing-unit token after 元/.
 * The token may be empty, Chinese, or ASCII letters/digits; it cannot consume
 * spaces, punctuation, or descriptive text beyond 12 characters.
 */
const BUYER_PREVIEW_PRICING_UNIT_TOKEN = '[\\u4e00-\\u9fffA-Z0-9]{0,12}';
const BUYER_PREVIEW_TAIL_STANDALONE_RE =
  new RegExp(`^(\\d+)\\s+(\\d+(?:\\.\\d{1,2})?)\\s*元(?:\\/${BUYER_PREVIEW_PRICING_UNIT_TOKEN})?\\s+([+-]?\\d+(?:\\.\\d{1,2})?)\\s+(\\d+(?:\\.\\d{1,2})?)\\s*$`, 'i');
const BUYER_PREVIEW_TAIL_EMBEDDED_RE =
  new RegExp(`(\\d+)\\s+(\\d+(?:\\.\\d{1,2})?)\\s*元(?:\\/${BUYER_PREVIEW_PRICING_UNIT_TOKEN})?\\s+([+-]?\\d+(?:\\.\\d{1,2})?)\\s+(\\d+(?:\\.\\d{1,2})?)\\s*$`, 'i');
const BUYER_PREVIEW_ROW_INDEX_ONLY_RE = /^(\d{1,2})$/;
const BUYER_PREVIEW_ROW_INDEX_WITH_REST_RE = /^(\d{1,2})\s+(.+)$/;
const BUYER_PREVIEW_SKU_RE = /^[A-Za-z0-9#._/-]+$/;
const BUYER_PREVIEW_ATTRIBUTE_LABEL_RE =
  /(?:型号|规格|颜色|货号|SKU|item\s*number|商品属性)\s*:/i;
const BUYER_PREVIEW_HYPHENATED_ATTRIBUTE_RE =
  /(?:型号|规格|颜色|货号|SKU|item\s*number|商品属性)\s*:\s*([A-Za-z][A-Za-z0-9._/\-－‐]*[-－‐])$/i;
const BUYER_PREVIEW_PLACEHOLDER_ITEM_NUMBER_RE = /^-+$/;
const BUYER_PREVIEW_TABLE_FOOTER_RE =
  /^(货品合计|货品总量|实付款|买家留言|运费合计)/;
const BUYER_PREVIEW_PAGE_ARTIFACT_RE =
  /^(https:\/\/|-- \d+ of \d+ --|\d{1,2}\/\d{1,2}\/\d{2,4},)/;
const BUYER_PREVIEW_HIDDEN_TEMPLATE_MARKER_RE =
  /(?:\{\{[^}]+\}\}|\$\{[^}]+\}|<template\b|data-(?:template|prototype)\b|display\s*:\s*none|aria-hidden\s*=\s*["']?true)/i;
const BUYER_PREVIEW_ROW_START_NOISE_RE =
  /^(收货地址|收货和物流|卖家|买家|手机号码|电话号码|物流公司|运单编号|物流编号|交易订单号|订单编号|订单信息|发货时间|下单时间)/;
const BUYER_PREVIEW_PRODUCT_NOISE_IN_NAME_RE = /^(货品合计|运费|实付款|优惠|合计)/;

interface BuyerPreviewRowBlock {
  rowIndex: number;
  lines: string[];
  startLine: number;
  endLine: number;
}

interface BuyerPreviewTail {
  quantity: number;
  unitPriceRmb: number;
  discountRmb: number;
  lineSubtotalRmb: number;
  variant: 'standalone' | 'embedded';
}

interface BuyerPreviewRowStart {
  rowIndex: number;
  seedLines: string[];
  indexOnly?: boolean;
}

function normalizeBuyerPreviewLine(line: string): string {
  return line.replace(/\t/g, ' ').replace(/\s+/g, ' ').trim();
}

/** A. Normalize tabs/spaces, unify punctuation, preserve line breaks. */
export function normalizeBuyerPreviewText(text: string): string[] {
  const normalized = text
    .replace(/\u00a0/g, ' ')
    .replace(/[：]/g, ':')
    .replace(/[（]/g, '(')
    .replace(/[）]/g, ')')
    .replace(/\r\n/g, '\n')
    .replace(/\t/g, ' ');

  return normalized
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

/** B. Detect table header — supports variants with/without 货号. */
export function isBuyerPreviewTableHeaderLine(line: string): boolean {
  const hasIndex = /序号/.test(line);
  const hasProductName = /货品名称|商品名称/.test(line);
  const hasQty = /数量/.test(line);
  const hasPrice = /单价/.test(line) || /金额/.test(line);
  if (hasIndex && hasProductName && hasQty && hasPrice) return true;
  if (/商品名称/.test(line) && hasQty && hasPrice) return true;
  return false;
}

export function detectAllBuyerPreviewTableHeaders(lines: string[]): number[] {
  const headers: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (isBuyerPreviewTableHeaderLine(lines[i])) headers.push(i);
  }
  return headers;
}

/** B. Detect first table header — supports variants with/without 货号. */
export function detectBuyerPreviewTable(lines: string[]): number | null {
  const headers = detectAllBuyerPreviewTableHeaders(lines);
  return headers[0] ?? null;
}

/** Detect logistics context preceding each buyer preview table (multi-section orders). */
export function detectBuyerPreviewLogisticsSections(
  lines: string[],
): BuyerPreviewLogisticsSection[] {
  const headers = detectAllBuyerPreviewTableHeaders(lines);
  const sections: BuyerPreviewLogisticsSection[] = [];
  for (let headerPosition = 0; headerPosition < headers.length; headerPosition += 1) {
    const headerIdx = headers[headerPosition];
    const prevHeader = headerPosition > 0 ? headers[headerPosition - 1] : -1;
    const contextStart = Math.max(prevHeader + 1, headerIdx - 20);
    const context = lines.slice(contextStart, headerIdx).join('\n');
    const waybills = extractAllLabeledTokens(context, WAYBILL_LABELS);
    const logistics = extractAllLabeledTokens(context, LOGISTICS_LABELS);
    const candidate = {
      sectionIndex: sections.length,
      tableHeaderLineIndex: headerIdx,
      carrier: extractFirstLabeledValue(context, CARRIER_LABELS),
      waybillNumber: waybills[waybills.length - 1] ?? null,
      logisticsNumber: logistics[logistics.length - 1] ?? null,
    };
    const previous = sections.at(-1);
    const hasLineage = Boolean(
      candidate.carrier || candidate.waybillNumber || candidate.logisticsNumber,
    );
    const repeatsPreviousLineage = Boolean(
      previous &&
      candidate.carrier === previous.carrier &&
      candidate.waybillNumber === previous.waybillNumber &&
      candidate.logisticsNumber === previous.logisticsNumber,
    );

    // A print-page header with no new logistics context is the same logical
    // table section. Likewise, an exactly repeated lineage is pagination, not
    // a second shipment. Keep only logical sections here; physical headers are
    // still used below to delimit candidate-row collection.
    if (previous && (!hasLineage || repeatsPreviousLineage)) continue;
    sections.push(candidate);
  }
  return sections;
}

function isBuyerPreviewPageArtifactLine(line: string): boolean {
  const normalized = normalizeBuyerPreviewLine(line);
  if (!normalized) return false;
  if (BUYER_PREVIEW_PAGE_ARTIFACT_RE.test(normalized)) return true;
  if (/订单详情预览/.test(normalized) && /\d+\/\d+/.test(normalized)) return true;
  return false;
}

function isBuyerPreviewSectionBoundaryNoiseLine(line: string): boolean {
  const normalized = normalizeBuyerPreviewLine(line);
  if (!normalized) return true;
  if (isBuyerPreviewTableHeaderLine(normalized)) return true;
  return BUYER_PREVIEW_ROW_START_NOISE_RE.test(normalized);
}

function isBuyerPreviewGlobalFooterLine(line: string): boolean {
  return BUYER_PREVIEW_TABLE_FOOTER_RE.test(normalizeBuyerPreviewLine(line));
}

function isBuyerPreviewTableFooterLine(line: string): boolean {
  return isBuyerPreviewGlobalFooterLine(line);
}

function isBuyerPreviewQuantityPriceTailLine(line: string): boolean {
  return BUYER_PREVIEW_TAIL_STANDALONE_RE.test(normalizeBuyerPreviewLine(line));
}

/**
 * C. ROW_START — sequence is the only row anchor.  SKU is deliberately not
 * interpreted here: it is optional row content and is parsed only after the
 * whole candidate block has been collected.
 */
export function parseBuyerPreviewRowStart(line: string): BuyerPreviewRowStart | null {
  const normalizedLine = normalizeBuyerPreviewLine(line);
  if (!normalizedLine) return null;
  if (isBuyerPreviewQuantityPriceTailLine(normalizedLine)) return null;
  if (isBuyerPreviewTableFooterLine(normalizedLine)) return null;
  if (BUYER_PREVIEW_ROW_START_NOISE_RE.test(normalizedLine)) return null;

  // Some 1688 print layouts put the row index alone, with 货号/名称 on following lines.
  const indexOnly = normalizedLine.match(BUYER_PREVIEW_ROW_INDEX_ONLY_RE);
  if (indexOnly) {
    return { rowIndex: Number(indexOnly[1]), seedLines: [], indexOnly: true };
  }

  const withRest = normalizedLine.match(BUYER_PREVIEW_ROW_INDEX_WITH_REST_RE);
  if (!withRest) return null;

  const rowIndex = Number(withRest[1]);
  const rest = withRest[2].trim();
  // Reject a quantity/price tail accidentally flattened onto a new line.
  if (!rest || /^[\d.]+\s*元(?:\/\S*)?(?:\s+-?[\d.]+)?(?:\s+[\d.]+)?$/.test(rest)) return null;

  return { rowIndex, seedLines: [rest] };
}

function rowBlockHasExtractableTail(block: BuyerPreviewRowBlock): boolean {
  return extractTailFromRowBlock(block) != null;
}

function appendNumericLeadingContinuation(
  block: BuyerPreviewRowBlock,
  rowStart: BuyerPreviewRowStart,
): void {
  const continuation = rowStart.seedLines.join(' ').trim();
  const last = block.lines.at(-1)?.trim() ?? '';
  // PDF text can split a SKU's final digit onto the next visual line, where that
  // digit is also read as the repeated row sequence: XSS-XPD006-0 + "1 DIY…".
  // Join only the unambiguous digit; retain the descriptive text as row content.
  if (last && /^[A-Za-z0-9_-]+$/.test(last) && /\d$/.test(last) && continuation) {
    block.lines[block.lines.length - 1] = `${last}${rowStart.rowIndex}`;
    block.lines.push(continuation);
    return;
  }
  block.lines.push(`${rowStart.rowIndex}${continuation ? ` ${continuation}` : ''}`);
}

/**
 * A wrapped model/SKU may leave its final short token on the next visual line.
 * This is intentionally scoped to an active buyer-preview product row: only a
 * labeled attribute ending in an explicit hyphen may consume that next token.
 */
function appendHyphenatedAttributeContinuation(
  block: BuyerPreviewRowBlock,
  rowStart: BuyerPreviewRowStart,
): boolean {
  const continuation = rowStart.seedLines.join(' ').trim();
  const last = block.lines.at(-1)?.trim() ?? '';
  const token = String(rowStart.rowIndex);
  const attribute = last.match(BUYER_PREVIEW_HYPHENATED_ATTRIBUTE_RE);

  if (
    !continuation ||
    !BUYER_PREVIEW_ATTRIBUTE_LABEL_RE.test(last) ||
    !attribute ||
    !/^[A-Za-z0-9]{1,12}$/.test(token) ||
    !BUYER_PREVIEW_SKU_RE.test(`${attribute[1]}${token}`)
  ) {
    return false;
  }

  block.lines[block.lines.length - 1] = `${last}${token}`;
  block.lines.push(continuation);
  return true;
}

/**
 * PDF text extraction can split the last digit of a SKU-like variant onto the
 * next visual line: "颜色:TH-202" + "7 卡皮巴拉0.7". That leading digit looks
 * like a sequence, but it is safe to merge only when it recreates the exact
 * SKU already present at the start of the active candidate row.
 */
function appendSplitSkuAttributeContinuation(
  block: BuyerPreviewRowBlock,
  rowStart: BuyerPreviewRowStart,
): boolean {
  if (rowStart.indexOnly) return false;
  const continuation = rowStart.seedLines.join(' ').trim();
  const last = block.lines.at(-1)?.trim() ?? '';
  const firstToken = block.lines[0]?.trim().match(/^(\S+)/)?.[1] ?? '';
  const attribute = last.match(
    /(?:型号|规格|颜色|货号|SKU|item\s*number|商品属性)\s*:\s*([A-Za-z][A-Za-z0-9._/\-－‐]*)$/i,
  );
  if (
    !continuation ||
    !firstToken ||
    !BUYER_PREVIEW_SKU_RE.test(firstToken) ||
    !attribute
  ) {
    return false;
  }

  const completedAttribute = `${attribute[1]}${rowStart.rowIndex}`;
  if (completedAttribute !== firstToken) return false;

  block.lines[block.lines.length - 1] = `${last}${rowStart.rowIndex}`;
  block.lines.push(continuation);
  return true;
}

/**
 * Spec-column soft wrap: a truncated labeled model/spec line such as
 * "型号：4*5*2." may place its next digit on the following visual line, where
 * pdf-parse also starts the quantity/price tail ("5 100 0.72 元/个 …").
 *
 * Column truth:
 * - leading digit belongs to 规格 (join → "型号：4*5*2.5")
 * - remaining tokens are the quantity/price tail (quantity = 100, …)
 *
 * Only applies while the active row has no extractable tail yet, and only when
 * the candidate rest is itself a complete standalone quantity/price tail.
 */
function appendWrappedSpecDigitBeforeQuantityTail(
  block: BuyerPreviewRowBlock,
  rowStart: BuyerPreviewRowStart,
): boolean {
  if (rowStart.indexOnly) return false;
  const rest = rowStart.seedLines.join(' ').trim();
  if (!rest || !BUYER_PREVIEW_TAIL_STANDALONE_RE.test(rest)) return false;

  const token = String(rowStart.rowIndex);
  if (!/^\d{1,2}$/.test(token)) return false;

  const last = block.lines.at(-1)?.trim() ?? '';
  // Prefer joining into an incomplete labeled 型号/规格/颜色 line, or a
  // mid-token wrap that already ends with a model separator / digit.
  const looksLikeTruncatedSpec =
    BUYER_PREVIEW_ATTRIBUTE_LABEL_RE.test(last) || /[.*\-_/#]$/.test(last);
  if (!last || !looksLikeTruncatedSpec) return false;

  block.lines[block.lines.length - 1] = `${last}${token}`;
  block.lines.push(rest);
  return true;
}

/** D. Collect row blocks within one table section (between headers / page artifacts). */
function collectBuyerPreviewRowBlocksInRange(
  lines: string[],
  headerIdx: number,
  endIdx: number,
): BuyerPreviewRowBlock[] {
  const blocks: BuyerPreviewRowBlock[] = [];
  let current: BuyerPreviewRowBlock | null = null;
  const pushCurrent = (endLine: number) => {
    if (current) {
      current.endLine = Math.max(current.startLine, endLine);
      blocks.push(current);
    }
    current = null;
  };

  for (let i = headerIdx + 1; i < endIdx; i += 1) {
    const line = normalizeBuyerPreviewLine(lines[i]);
    if (!line) continue;

    if (isBuyerPreviewGlobalFooterLine(line)) {
      pushCurrent(i - 1);
      break;
    }

    if (isBuyerPreviewPageArtifactLine(line) || isBuyerPreviewSectionBoundaryNoiseLine(line)) {
      if (current && rowBlockHasExtractableTail(current)) {
        pushCurrent(i - 1);
      }
      continue;
    }

    const rowStart = parseBuyerPreviewRowStart(line);
    if (rowStart) {
      // A model/SKU attribute such as "型号:K7101-" can wrap its final token
      // onto a numeric-leading line. Handle this before row-start detection,
      // but only while the active product has no complete price tail.
      if (
        current &&
        !rowBlockHasExtractableTail(current) &&
        appendHyphenatedAttributeContinuation(current, rowStart)
      ) {
        continue;
      }
      if (
        current &&
        !rowBlockHasExtractableTail(current) &&
        appendSplitSkuAttributeContinuation(current, rowStart)
      ) {
        continue;
      }
      // Spec soft wrap: "型号：4*5*2." + "5 100 0.72 元/个 …" → join digit into
      // 规格, keep "100 …" as the quantity/price tail on the same row.
      if (
        current &&
        !rowBlockHasExtractableTail(current) &&
        appendWrappedSpecDigitBeforeQuantityTail(current, rowStart)
      ) {
        continue;
      }
      // Color/spec values may wrap a trailing digit onto its own line (e.g. "幻灵九尾狐套" + "6").
      // If the current product row has not yet reached its quantity/price tail, keep that digit
      // as content instead of opening a false new row.
      if (rowStart.indexOnly && current && !rowBlockHasExtractableTail(current)) {
        current.lines.push(line);
        continue;
      }
      // A numeric-leading name/SKU continuation can be falsely tokenized as a
      // repeated sequence. It is not a new row until the active row has a tail.
      if (
        current &&
        !rowBlockHasExtractableTail(current) &&
        rowStart.rowIndex === current.rowIndex &&
        rowStart.seedLines.join(' ').trim()
      ) {
        appendNumericLeadingContinuation(current, rowStart);
        continue;
      }
      // A content fragment such as "90- 猫爪" can also begin with a number.
      // Within an active row keep the plausible progression guard against
      // arbitrary large spec numbers. After a page artifact or repeated table
      // header there is no active row, and the next sequence may exceed 20.
      // Admit that candidate without a page-size cap; row parsing still requires
      // a product name and complete quantity/price tail, or records a diagnostic.
      const plausible = !current || rowStart.rowIndex <= current.rowIndex + 3;
      if (!plausible) {
        if (current) current.lines.push(line);
        continue;
      }
      pushCurrent(i - 1);
      current = {
        rowIndex: rowStart.rowIndex,
        lines: [...rowStart.seedLines],
        startLine: i,
        endLine: i,
      };
      continue;
    }

    if (current) {
      current.lines.push(line);
    }
  }

  pushCurrent(endIdx - 1);
  return blocks;
}

/** D. Collect row blocks until next table header or document footer. */
export function collectBuyerPreviewRowBlocks(
  lines: string[],
  headerIdx: number,
): BuyerPreviewRowBlock[] {
  const headers = detectAllBuyerPreviewTableHeaders(lines);
  const headerPos = headers.indexOf(headerIdx);
  const endIdx =
    headerPos >= 0 && headerPos + 1 < headers.length
      ? headers[headerPos + 1]
      : lines.length;
  return collectBuyerPreviewRowBlocksInRange(lines, headerIdx, endIdx);
}

/** E. Extract quantity/price tail — standalone preferred, else embedded. */
export function extractTailFromRowBlock(block: BuyerPreviewRowBlock): {
  tail: BuyerPreviewTail;
  contentLines: string[];
} | null {
  if (block.lines.length === 0) return null;

  const lastLine = normalizeBuyerPreviewLine(block.lines[block.lines.length - 1] ?? '');
  const standalone = lastLine.match(BUYER_PREVIEW_TAIL_STANDALONE_RE);
  if (standalone) {
    return {
      tail: {
        quantity: Number(standalone[1]) || 0,
        unitPriceRmb: Number(standalone[2]) || 0,
        discountRmb: Math.abs(Number(standalone[3]) || 0),
        lineSubtotalRmb: Number(standalone[4]) || 0,
        variant: 'standalone',
      },
      contentLines: block.lines.slice(0, -1),
    };
  }

  let tailMatch: RegExpMatchArray | null = null;
  let tailStartIdx = block.lines.length;
  for (let start = 0; start < block.lines.length; start += 1) {
    const candidate = block.lines.slice(start).join('').replace(/\s+/g, ' ');
    const match = candidate.match(BUYER_PREVIEW_TAIL_EMBEDDED_RE);
    if (match) {
      tailMatch = match;
      tailStartIdx = start;
    }
  }
  if (!tailMatch) return null;

  const tailRegion = block.lines.slice(tailStartIdx).join('').replace(/\s+/g, ' ');
  const embeddedSpecBlob = tailRegion.slice(0, tailRegion.length - tailMatch[0].length).trim();

  return {
    tail: {
      quantity: Number(tailMatch[1]) || 0,
      unitPriceRmb: Number(tailMatch[2]) || 0,
      discountRmb: Math.abs(Number(tailMatch[3]) || 0),
      lineSubtotalRmb: Number(tailMatch[4]) || 0,
      variant: 'embedded',
    },
    contentLines: [
      ...block.lines.slice(0, tailStartIdx),
      ...(embeddedSpecBlob ? [embeddedSpecBlob] : []),
    ],
  };
}

/**
 * Soft-wrap continuations of a 规格/颜色 cell (e.g. 丰收农 / 场(169.0)高).
 * Name fragments that PDF reading-order places after a short color line
 * (e.g. "玩具 小礼物摆件") must NOT be absorbed into spec.
 */
function isLikelySpecSoftWrapContinuation(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (COLOR_LABEL_PATTERN.test(trimmed) || SPEC_LABEL_PATTERN.test(trimmed)) return true;
  // Spaced Chinese phrases are almost always 货品名称 wraps, not 规格 wraps.
  if (/\s/.test(trimmed) && /[\u4e00-\u9fff]/.test(trimmed)) return false;
  // Short unspaced fragments / paren tails stay with the labeled 规格 cell.
  if (trimmed.length <= 18) return true;
  if (/^[)\]）】\d]/.test(trimmed)) return true;
  if (/[（(][^）)]*$/.test(trimmed)) return true;
  return false;
}

/** F. Split row content into product name and spec. */
export function splitNameAndSpecFromRowContent(contentLines: string[]): {
  originalName: string;
  spec: string;
  color: string;
} {
  const specLines: string[] = [];
  const nameLines: string[] = [];
  let inSpecCell = false;

  for (const line of contentLines) {
    const trimmed = line.trim();
    if (!trimmed || isBuyerPreviewQuantityPriceTailLine(trimmed)) continue;
    if (COLOR_LABEL_PATTERN.test(trimmed) || SPEC_LABEL_PATTERN.test(trimmed)) {
      inSpecCell = true;
      specLines.push(trimmed);
      continue;
    }
    if (inSpecCell) {
      if (isLikelySpecSoftWrapContinuation(trimmed)) {
        specLines.push(trimmed);
        continue;
      }
      // Resume 货品名称 when reading-order places name wraps after a short color line.
      inSpecCell = false;
    }
    if (/[\u4e00-\u9fffA-Za-z0-9]/.test(trimmed)) {
      nameLines.push(trimmed);
    }
  }

  const variantBlob = specLines.join('\n');
  const { color, spec } = parseColorAndSpec(variantBlob);
  return {
    originalName: joinPdfCellLines(nameLines),
    spec: spec || joinPdfCellLines(specLines),
    color,
  };
}

/** G. Confidence guard — reject non-product rows. */
export function isValidBuyerPreviewItem(input: {
  originalName: string;
  quantity: number;
}): boolean {
  if (!input.originalName.trim()) return false;
  if (!Number.isFinite(input.quantity) || input.quantity <= 0) return false;
  if (BUYER_PREVIEW_PRODUCT_NOISE_IN_NAME_RE.test(input.originalName)) return false;
  if (BUYER_PREVIEW_ROW_START_NOISE_RE.test(input.originalName)) return false;
  return true;
}

function parseOptionalSku(lines: string[]): {
  rawSku: string | null;
  normalizedSku: string | null;
  remainingLines: string[];
  warnings: string[];
} {
  const remainingLines = [...lines];
  const first = remainingLines[0]?.trim() ?? '';
  const candidate = first.match(/^(\S+)(?:\s+(.+))?$/);
  const token = candidate?.[1] ?? '';
  if (!token || !BUYER_PREVIEW_SKU_RE.test(token) || /^https?:\/\//i.test(token)) {
    return { rawSku: null, normalizedSku: null, remainingLines, warnings: ['sku_missing'] };
  }

  let rawSku = token;
  const content = candidate?.[2]?.trim() ?? '';
  // pdf-parse can split a hash SKU's numeric suffix onto the next text line.
  if (rawSku.includes('#') && /^\d+$/.test(remainingLines[1]?.trim() ?? '')) {
    rawSku += remainingLines[1].trim();
    remainingLines.splice(1, 1);
  }
  if (content) remainingLines[0] = content;
  else remainingLines.shift();

  if (BUYER_PREVIEW_PLACEHOLDER_ITEM_NUMBER_RE.test(rawSku)) {
    return { rawSku, normalizedSku: null, remainingLines, warnings: ['sku_placeholder'] };
  }
  return { rawSku, normalizedSku: rawSku, remainingLines, warnings: [] };
}

interface BuyerPreviewParseResult {
  items: OrderPdfProductRow[];
  candidateRows: BuyerPreviewRowDiagnostic[];
}

interface ParsedBuyerPreviewCandidate {
  block: BuyerPreviewRowBlock;
  row: OrderPdfProductRow | null;
  diagnostic?: BuyerPreviewRowDiagnostic;
}

function isHiddenBuyerPreviewTemplateBlock(block: BuyerPreviewRowBlock): boolean {
  return BUYER_PREVIEW_HIDDEN_TEMPLATE_MARKER_RE.test(block.lines.join('\n'));
}

function normalizedBuyerPreviewRowContentKey(row: OrderPdfProductRow): string {
  return JSON.stringify([
    row.sourceRowIndex ?? null,
    normalizeBuyerPreviewLine(row.originalName),
    normalizeBuyerPreviewLine(row.spec),
    row.quantity,
  ]);
}

/**
 * Candidate-row normalization is deliberately before product matching/Gate:
 * - unmistakable hidden template blocks are removed;
 * - identical same-sequence name/spec/quantity render copies collapse;
 * - conflicting same-sequence content remains, so the strict duplicate Gate
 *   still blocks it;
 * - failed unknown candidates remain diagnostics and still block coverage.
 */
function normalizeBuyerPreviewCandidateRows(
  candidates: ParsedBuyerPreviewCandidate[],
): BuyerPreviewParseResult {
  const items: OrderPdfProductRow[] = [];
  const candidateRows: BuyerPreviewRowDiagnostic[] = [];
  const seenRenderedRows = new Set<string>();

  for (const candidate of candidates) {
    if (isHiddenBuyerPreviewTemplateBlock(candidate.block)) continue;
    if (candidate.row) {
      const contentKey = normalizedBuyerPreviewRowContentKey(candidate.row);
      if (seenRenderedRows.has(contentKey)) continue;
      seenRenderedRows.add(contentKey);
      items.push(candidate.row);
      continue;
    }
    if (candidate.diagnostic) candidateRows.push(candidate.diagnostic);
  }

  return { items, candidateRows };
}

function parseBuyerPreviewRowBlock(
  block: BuyerPreviewRowBlock,
  section?: BuyerPreviewLogisticsSection,
): { row: OrderPdfProductRow | null; diagnostic?: BuyerPreviewRowDiagnostic } {
  const extracted = extractTailFromRowBlock(block);
  if (!extracted) {
    return {
      row: null,
      diagnostic: {
        sequence: block.rowIndex,
        rawBlock: block.lines.join('\n'),
        reason: 'tail_parse_failed',
        lineRange: [block.startLine, block.endLine],
      },
    };
  }

  const { tail, contentLines } = extracted;
  const sku = parseOptionalSku(contentLines);
  const { originalName, spec, color } = splitNameAndSpecFromRowContent(sku.remainingLines);
  if (!isValidBuyerPreviewItem({ originalName, quantity: tail.quantity })) {
    return {
      row: null,
      diagnostic: {
        sequence: block.rowIndex,
        rawBlock: block.lines.join('\n'),
        reason: !originalName ? 'missing_product_name' : 'invalid_quantity',
        lineRange: [block.startLine, block.endLine],
      },
    };
  }

  const warnings: string[] = [...sku.warnings];
  if (tail.unitPriceRmb <= 0) warnings.push('missing_unit_price_from_pdf');

  return {
    row: {
      sourceRowIndex: block.rowIndex,
      rawSku: sku.rawSku,
      normalizedSku: sku.normalizedSku,
      itemNumber: sku.normalizedSku,
      originalName,
      spec,
      color,
      quantity: tail.quantity,
      unitPriceRmb: tail.unitPriceRmb,
      lineSubtotalRmb: tail.lineSubtotalRmb,
      allocatedDiscountRmb: tail.discountRmb,
      linePayableRmb: tail.lineSubtotalRmb,
      shipmentBlockIndex: section?.sectionIndex ?? null,
      sectionCarrier: section?.carrier ?? null,
      sectionWaybill: section?.waybillNumber ?? null,
      sectionLogisticsNumber: section?.logisticsNumber ?? null,
      warnings,
    },
  };
}

/** General 1688 buyer order preview table parser — sequence-driven, SKU optional. */
export function parseBuyerOrderPreviewTableDetailed(text: string): BuyerPreviewParseResult {
  const lines = normalizeBuyerPreviewText(text);
  const headers = detectAllBuyerPreviewTableHeaders(lines);
  if (headers.length === 0) return { items: [], candidateRows: [] };
  const logicalSections = detectBuyerPreviewLogisticsSections(lines);
  const candidates: ParsedBuyerPreviewCandidate[] = [];
  for (let headerPosition = 0; headerPosition < headers.length; headerPosition += 1) {
    const tableHeaderLineIndex = headers[headerPosition];
    const section = [...logicalSections]
      .reverse()
      .find((candidate) => candidate.tableHeaderLineIndex <= tableHeaderLineIndex) ?? {
      sectionIndex: 0,
      tableHeaderLineIndex,
      carrier: null,
      waybillNumber: null,
      logisticsNumber: null,
    };
    const endIdx = headers[headerPosition + 1] ?? lines.length;
    const blocks = collectBuyerPreviewRowBlocksInRange(
      lines,
      tableHeaderLineIndex,
      endIdx,
    );
    for (const block of blocks) {
      const result = parseBuyerPreviewRowBlock(block, section);
      candidates.push({ block, ...result });
    }
  }
  return normalizeBuyerPreviewCandidateRows(candidates);
}

export function parseBuyerOrderPreviewTable(text: string): OrderPdfProductRow[] {
  return parseBuyerOrderPreviewTableDetailed(text).items;
}

export const SAMPLE_BUYER_ORDER_PREVIEW_TABLE_TEXT = `交易订单号：5120000000000000001 下单时间：2026-06-17 07:38:39
订单信息
收货和物流信息
物流公司： 测试快递(STO)
运单编号： 773400000000001
物流编号： LP00825700000001 已发货
序号  货号  货品名称  规格  数量  单价  优惠（元） 金额（元）
1  A-001
示例商品名称一行
示例商品名称二行
封面颜色：示例颜色A 10  4.50 元/本  -0.50  44.50
2  B-002
另一示例商品
颜色：示例颜色B 5  1.20 元/个  -0.10  5.90
货品合计：50.40 元  运费：10.00 元
实付款： 60.40 元`;

export const SAMPLE_BUYER_ORDER_PREVIEW_TABLE_TEXT_V1 = `交易订单号：5120000000000000001 下单时间：2026-06-17 07:38:39
订单信息
收货和物流信息
物流公司： 测试快递(STO)
运单编号： 773400000000001
物流编号： LP00825700000001 已发货
序号  货号  货品名称  规格  数量  单价  优惠（元） 金额（元）
1  A-640
示例彩绘本商品名称第一行
示例彩绘本商品名称第二行
示例彩绘本商品名称第三行
封面颜色：示例颜色A
示例颜色A完整名 15  4.50 元/本  -0.58  66.92
2  A-641
示例彩绘本商品名称第一行
示例彩绘本商品名称第二行
示例彩绘本商品名称第三行
封面颜色：示例颜色B
示例颜色B完整名 15  4.50 元/本  -0.58  66.92
3  B-1186
示例文件袋商品名称第一行
示例文件袋商品名称第二行
示例文件袋商品名称第三行
颜色：示例颜色C
示例文件袋规格 20  1.20 元/个  -0.21  23.79
4  B-288
示例文件袋商品名称第一行
示例文件袋商品名称第二行
示例文件袋商品名称第三行
颜色：示例颜色D
示例规格D 20  1.20 元/个  -0.20  23.80
5  A-656
示例薄脆本商品名称第一行
示例薄脆本商品名称第二行
示例薄脆本商品名称第三行
封面颜色：示例颜色E
示例薄脆本规格A
薄脆本-1本
15  4.80 元/本  -0.61  71.39
6  A-657
示例薄脆本商品名称第一行
示例薄脆本商品名称第二行
示例薄脆本商品名称第三行
封面颜色：示例颜色F
示例薄脆本规格B
薄脆本-1本
20  4.80 元/本  -0.80  95.20
货品合计：347.02 元  运费：12.00 元
实付款： 359.02 元
货品总量：105  优惠： -3.58 元`;

export const SAMPLE_BUYER_ORDER_PREVIEW_TABLE_TEXT_V2 = `交易订单号：5120000000000000002 下单时间：2026-06-17 07:39:52
订单信息
收货和物流信息
物流公司： 测试快递(STO)
运单编号： 100029472047
物流编号： LP00825861798121 已发货
序号  货号  货品名称  规格  数量  单价  优惠（元） 金额（元）
1 【示例】兔兔滑
示例薄脆本商品名称一行
示例薄脆本商品名称二行
封面颜色：示例颜色兔
兔滑雪【薄脆本】
15  5.20 元/本  -1.34  76.66
2  示例星星人
另一示例薄脆本商品
封面颜色：示例颜色苹果
【薄脆本】
15  5.20 元/本  -1.34  76.66
3  示例星星人
第三示例薄脆本商品
封面颜色：示例颜色跷跷板
【薄脆本】
15  5.20 元/本  -1.32  76.68
货品合计：234.00 元  运费：12.00 元
实付款： 242.00 元
货品总量：45  优惠： -4.00 元`;

export const SAMPLE_BUYER_ORDER_PREVIEW_TABLE_TEXT_V3 = `交易订单号：5120000000000000003 下单时间：2026-06-18 08:00:00
收货地址： 示例市示例区示例路1号（噪音，不应成为商品）
订单信息
序号  货品名称  规格  数量  单价  金额（元）
1  示例跨行商品
名称第二行继续
封面颜色：示例颜色红
规格第一行
规格第二行【套装】
8  3.50 元/个  -0.20  27.80
2  另一跨行商品
名称第二行
颜色：示例颜色蓝
规格跨行
片段B
4  2.00 元/本  -0.05  7.95
货品合计：35.75 元  运费：5.00 元
实付款： 40.75 元
运单编号： 100000000001
物流编号： LP00825900000001 已发货`;

/** V4: multi-logistics buyer preview — 4 shipment sections, 6 items, declared total qty 80. */
export const SAMPLE_BUYER_ORDER_PREVIEW_TABLE_TEXT_V4 = `交易订单号:5120000000000000004 下单时间:2026-06-27 15:53:39
订单信息
收货和物流信息
收货地址: 示例市示例区示例路1号
物流公司: 测试快递A(YTO)
运单编号: YT7000000000001
物流编号: LP00828000000001 已发货
序号 货号 货品名称 规格 数量 单价 优惠(元) 金额(元)
1 示例商品A
示例商品名称第二行
颜色:示例色A
6号色盘 10 3.20 元/个 0.00 32.00
2 示例商品A
示例商品名称第二行
颜色:示例色B
8号色盘 10 3.20 元/个 0.00 32.00
3 示例商品A
示例商品名称第二行
颜色:示例色C
7号色盘 10 3.20 元/个 0.00 32.00
收货地址: 示例市示例区示例路1号
物流公司: 测试快递B(STO)
运单编号: 773400000000004
物流编号: LP00826500000004 已发货
序号 货号 货品名称 规格 数量 单价 优惠(元) 金额(元)
4 示例商品B
示例商品名称第二行
颜色:示例色D
规格跨行片段
20 3.69 元/个 0.00 73.80
7/5/26, 10:36 PM 订单详情预览
https://air.1688.com/app/ctf-page/example.html 1/2
-- 1 of 2 --
收货地址: 示例市示例区示例路1号
物流公司: 韵达快递
运单编号: 435200000000004
物流编号: LP00825100000004 已发货
序号 货号 货品名称 规格 数量 单价 优惠(元) 金额(元)
5 示例商品C
示例商品名称第二行
颜色:示例色E
示例规格E 15 2.28 元/件 0.00 34.20
收货地址: 示例市示例区示例路1号
物流公司: 测试快递A(YTO)
运单编号: YT7000000000002
物流编号: LP00826400000004 已发货
序号 货号 货品名称 规格 数量 单价 优惠(元) 金额(元)
6 示例商品D
示例商品名称第二行
颜色:示例色F
示例规格F 15 4.60 元/件 0.00 69.00
货品合计:273.00 元 运费:38.00 元
实付款: 311.00 元
货品总量:80 优惠: 0.00 元`;

function extractDeclaredTotalQuantity(text: string): number | null {
  const compact = text.replace(/\s+/g, ' ');
  for (const label of TOTAL_QUANTITY_LABELS) {
    const pattern = new RegExp(`${escapeRegExp(label)}[：:\\s]*(\\d+)`, 'i');
    const match = compact.match(pattern);
    if (match?.[1]) {
      const value = Number.parseInt(match[1], 10);
      if (Number.isFinite(value) && value > 0) return value;
    }
  }
  return null;
}

function extractOrderSummaryAmountsFromPdf(text: string): {
  subtotalRmb: number | null;
  freightRmb: number | null;
  discountRmb: number | null;
  actualPaidRmb: number | null;
} {
  const subtotal = extractLabeledMoney(text, SUBTOTAL_LABELS);
  const freight = extractLabeledMoney(text, FREIGHT_LABELS);
  const discount = extractLabeledMoney(text, DISCOUNT_LABELS);
  const actualPaid = extractLabeledMoney(text, ACTUAL_PAID_LABELS);

  return {
    subtotalRmb: subtotal,
    freightRmb: freight && freight > 0 ? freight : null,
    discountRmb: discount !== null ? Math.abs(discount) : null,
    actualPaidRmb: actualPaid,
  };
}

/**
 * Deterministic order fact parser — PDF text layer is the sole source of truth for facts.
 * Fallback: old item-section parser → buyer preview table parser → empty items diagnosis.
 * Does not call DeepSeek, OCR, DB, or storage.
 */
export function parseOrderPdfFactsFromText(pdfText: string): OrderPdfFacts {
  const normalized = normalizePdfTextForParsing(pdfText);
  const orderWarnings: string[] = [];
  const orderedAtCandidates = extractSourceOrderedAtCandidates(normalized);
  const orderDate = orderedAtCandidates[0] ??
    extractFirstLabeledValue(normalized, ORDER_DATE_LABELS);
  const parsedOrderedAt = parseSourceOrderedAt(orderDate);
  if (parsedOrderedAt?.time == null && parsedOrderedAt) {
    orderWarnings.push('ORDER_TIME_MISSING');
  }
  if (orderedAtCandidates.length > 1) {
    orderWarnings.push('MULTIPLE_ORDER_TIMES');
  }

  const waybillNumbers = extractAllLabeledTokens(normalized, WAYBILL_LABELS);
  const logisticsNumbers = extractAllLabeledTokens(normalized, LOGISTICS_LABELS);
  const previewLines = normalizeBuyerPreviewText(normalized);
  const logisticsSections = detectBuyerPreviewLogisticsSections(previewLines);
  let shipmentBlocks = splitShipmentSections(normalized).map(parseShipmentBlock);
  if (logisticsSections.length > 0) {
    shipmentBlocks = logisticsSections.map((section) => ({
      carrier: section.carrier,
      shipDate: null,
      waybillNumber: section.waybillNumber,
      logisticsNumber: section.logisticsNumber,
    }));
  }
  const hasBuyerPreviewTable = detectAllBuyerPreviewTableHeaders(previewLines).length > 0;
  const buyerPreview = hasBuyerPreviewTable
    ? parseBuyerOrderPreviewTableDetailed(normalized)
    : { items: [], candidateRows: [] as BuyerPreviewRowDiagnostic[] };
  let items = parseProductSections(normalized);
  if (items.length === 0) {
    items = buyerPreview.items;
  }
  const summary = extractOrderSummaryAmountsFromPdf(normalized);
  const declaredTotalQuantity = extractDeclaredTotalQuantity(normalized);

  const orderNo = extractOrderNumber(normalized);
  if (!orderNo) {
    orderWarnings.push('missing_order_no_from_pdf');
  }

  if (waybillNumbers.length === 0 && logisticsNumbers.length === 0) {
    orderWarnings.push('missing_order_logistics_numbers_from_pdf');
  }

  if (items.length === 0) {
    orderWarnings.push('missing_product_rows_from_pdf');
  }

  const totalQuantity = items.reduce((sum, item) => sum + (item.quantity || 0), 0);
  const sequences = items
    .map((item) => item.sourceRowIndex)
    .filter((sequence): sequence is number => Number.isInteger(sequence));
  const duplicateSequences = [...new Set(sequences.filter((sequence, index) => sequences.indexOf(sequence) !== index))];
  const unassignedLogisticsSequences = items
    .filter((item) => item.shipmentBlockIndex == null || (!item.sectionWaybill && !item.sectionLogisticsNumber))
    .map((item) => item.sourceRowIndex)
    .filter((sequence): sequence is number => Number.isInteger(sequence));
  const coverage: OrderPdfCoverage = {
    status: hasBuyerPreviewTable
      ? items.length > 0 &&
        declaredTotalQuantity != null &&
        totalQuantity === declaredTotalQuantity &&
        duplicateSequences.length === 0 &&
        buyerPreview.candidateRows.length === 0
        ? 'complete'
        : 'incomplete'
      : items.length > 0
        ? 'complete'
        : 'unsupported',
    parsedProductCount: items.length,
    parsedQuantitySum: totalQuantity,
    declaredQuantityTotal: declaredTotalQuantity,
    sequences,
    duplicateSequences,
    unparsedCandidateRows: buyerPreview.candidateRows,
  };

  if (duplicateSequences.length > 0) {
    orderWarnings.push(`duplicate_sequence:${duplicateSequences.join(',')}`);
  }
  if (buyerPreview.candidateRows.length > 0) {
    orderWarnings.push(`unparsed_candidate_rows:${buyerPreview.candidateRows.length}`);
  }
  if (logisticsSections.length > 1 && unassignedLogisticsSequences.length > 0) {
    orderWarnings.push(`logistics_lineage_incomplete:${unassignedLogisticsSequences.join(',')}`);
  }
  if (hasBuyerPreviewTable && coverage.status !== 'complete') {
    orderWarnings.push(`coverage_incomplete:${coverage.parsedProductCount}:${coverage.parsedQuantitySum}:${declaredTotalQuantity ?? 'missing'}`);
  }

  if (
    declaredTotalQuantity != null &&
    declaredTotalQuantity > 0 &&
    items.length > 0 &&
    totalQuantity !== declaredTotalQuantity
  ) {
    orderWarnings.push(
      `declared_total_quantity_mismatch:${declaredTotalQuantity}:${totalQuantity}`,
    );
  }

  if (
    declaredTotalQuantity != null &&
    declaredTotalQuantity > 0 &&
    logisticsSections.length > 0 &&
    items.length > 0 &&
    items.length < logisticsSections.length
  ) {
    orderWarnings.push(
      `buyer_preview_items_below_section_count:${logisticsSections.length}:${items.length}`,
    );
  }

  return {
    orderNo,
    orderDate: parsedOrderedAt?.normalized ?? orderDate,
    shipmentBlocks,
    waybillNumbers,
    logisticsNumbers,
    items,
    orderSubtotalRmb: summary.subtotalRmb ?? items.reduce((s, i) => s + i.lineSubtotalRmb, 0),
    orderDiscountRmb: summary.discountRmb ?? 0,
    orderPayableRmb: summary.actualPaidRmb ?? 0,
    orderShippingChargeAmount: summary.freightRmb ?? 0,
    totalQuantity,
    coverage,
    orderWarnings,
    extractionSource: 'pdf_text_layer',
  };
}

export function buildExtractionResultFromPdfFacts(
  facts: OrderPdfFacts,
  /** Image names for downstream attachment only — never used to infer item facts. */
  _imageNames: string[] = [],
  bundleHint = false,
): DeepSeekExtractionResult {
  const primaryTracking =
    facts.waybillNumbers[0] ||
    (facts.logisticsNumbers[0] && facts.waybillNumbers.length === 0 ? facts.logisticsNumbers[0] : '');

  const extras = new Set<string>();
  for (const logistics of facts.logisticsNumbers) {
    if (logistics && logistics !== primaryTracking) extras.add(logistics);
  }
  for (const waybill of facts.waybillNumbers.slice(1)) {
    if (waybill && waybill !== primaryTracking) extras.add(waybill);
  }

  const items: DeepSeekItem[] = facts.items.map((row) => ({
    originalName: row.originalName,
    shortName: '',
    color: row.color,
    spec: row.spec,
    quantity: row.quantity,
    unitPriceRmb: row.unitPriceRmb,
    lineSubtotalRmb: row.lineSubtotalRmb,
    allocatedDiscountRmb: row.allocatedDiscountRmb,
    linePayableRmb: row.linePayableRmb,
    isBundle: bundleHint,
    imageFile: '',
    confidence: row.warnings.length > 0 ? 70 : 95,
    warnings: row.warnings,
  }));

  const shippedAt = facts.shipmentBlocks.find((b) => b.shipDate)?.shipDate ?? null;

  return {
    orderNo: facts.orderNo,
    primaryTrackingNumber: primaryTracking,
    extraTrackingNumbers: [...extras],
    orderSubtotalRmb: facts.orderSubtotalRmb,
    orderDiscountRmb: facts.orderDiscountRmb,
    orderPayableRmb: facts.orderPayableRmb,
    orderShippingChargeAmount: facts.orderShippingChargeAmount,
    orderDate: facts.orderDate,
    shippedAt,
    waybillNumbers: [...facts.waybillNumbers],
    logisticsNumbers: [...facts.logisticsNumbers],
    items,
    orderWarnings: [...facts.orderWarnings],
  };
}

/** Reject AI-proposed tracking values not present verbatim in PDF source text. */
export function filterTrackingValuesAgainstPdfText(
  pdfText: string,
  proposed: string[],
): { accepted: string[]; rejected: string[] } {
  const accepted: string[] = [];
  const rejected: string[] = [];
  const seen = new Set<string>();

  for (const raw of proposed) {
    const token = raw?.trim();
    if (!token || seen.has(token)) continue;
    seen.add(token);
    if (pdfText.includes(token)) {
      accepted.push(token);
    } else {
      rejected.push(token);
    }
  }

  return { accepted, rejected };
}

export function buildTrackingConflictWarnings(rejected: string[]): string[] {
  return rejected.map((token) => `tracking_conflict:${token}`);
}
