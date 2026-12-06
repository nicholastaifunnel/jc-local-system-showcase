import { PDFParse } from 'pdf-parse';
import { PARSER_VERSION } from './import-parser-version';
import {
  parseOrderPdfFactsFromText,
  buildExtractionResultFromPdfFacts,
  type OrderPdfFacts,
  type OrderPdfCoverage,
} from './pdf-parser-core';
import type { PdfExtractionResult } from './pdf-types';

const SPLIT_ORDER_RE = /\b(511\d{13,})\b/g;

export async function extractPdfText(buffer: Buffer): Promise<string> {
  const parser = new PDFParse({ data: buffer });
  try {
    const result = await parser.getText();
    return result.text ?? '';
  } finally {
    await parser.destroy();
  }
}

export interface ParsedOrder {
  orderNo: string;
  orderedAt: string | null;
  shippedAt: string | null;
  originalTotalRmb: number;
  domesticFreightRmb: number;
  discountRmb: number;
  waybillNumbers: string[];
  logisticsNumbers: string[];
  identifiers: Array<{ type: string; original: string; normalized: string }>;
  items: Array<{
    pdfItemIndex: number;
    originalName: string;
    originalColor: string;
    originalSpec: string;
    originalQuantity: number;
    originalUnitPriceRmb: number;
    originalLineTotalRmb: number;
    rawSku?: string | null;
    normalizedSku?: string | null;
    logisticsSectionIndex?: number | null;
    sourceCarrier?: string | null;
    sourceWaybill?: string | null;
    sourceLogisticsNumber?: string | null;
  }>;
  warnings: string[];
  coverage?: OrderPdfCoverage;
}

export interface ParsedDocument {
  parserVersion: string;
  parseStatus: 'success' | 'parse_failed';
  parseError: string | null;
  orders: ParsedOrder[];
  orderCount: number;
  totalRmb: number;
  orderDateMin: string | null;
  orderDateMax: string | null;
  shipmentDateMin: string | null;
  shipmentDateMax: string | null;
}

function factsToOrder(facts: OrderPdfFacts, globalItemOffset: number): ParsedOrder {
  const extraction = buildExtractionResultFromPdfFacts(facts);
  const identifiers: ParsedOrder['identifiers'] = [];

  for (const wb of facts.waybillNumbers) {
    identifiers.push({ type: 'tracking_no', original: wb, normalized: normalizeId(wb) });
  }
  for (const lg of facts.logisticsNumbers) {
    identifiers.push({ type: 'logistics_order_no', original: lg, normalized: normalizeId(lg) });
  }
  if (facts.orderNo) {
    identifiers.push({ type: 'order_no', original: facts.orderNo, normalized: facts.orderNo });
  }

  const items = extraction.items.map((item, idx) => ({
    pdfItemIndex: globalItemOffset + idx + 1,
    originalName: item.originalName,
    originalColor: item.color ?? '',
    originalSpec: item.spec ?? '',
    originalQuantity: item.quantity,
    originalUnitPriceRmb: item.unitPriceRmb,
    originalLineTotalRmb: item.lineSubtotalRmb,
    rawSku: facts.items[idx]?.rawSku ?? null,
    normalizedSku: facts.items[idx]?.normalizedSku ?? null,
    logisticsSectionIndex: facts.items[idx]?.shipmentBlockIndex ?? null,
    sourceCarrier: facts.items[idx]?.sectionCarrier ?? null,
    sourceWaybill: facts.items[idx]?.sectionWaybill ?? null,
    sourceLogisticsNumber: facts.items[idx]?.sectionLogisticsNumber ?? null,
  }));

  return {
    orderNo: facts.orderNo,
    orderedAt: facts.orderDate,
    shippedAt: facts.shipmentBlocks[0]?.shipDate ?? null,
    originalTotalRmb: facts.orderPayableRmb || facts.orderSubtotalRmb,
    domesticFreightRmb: facts.orderShippingChargeAmount ?? 0,
    discountRmb: facts.orderDiscountRmb ?? 0,
    waybillNumbers: facts.waybillNumbers,
    logisticsNumbers: facts.logisticsNumbers,
    identifiers,
    items,
    warnings: facts.orderWarnings,
    coverage: facts.coverage,
  };
}

/** Formal imports and repair writes require every parsed buyer-preview table to be complete. */
export function isDocumentCompleteForFormalWrite(parsed: ParsedDocument): boolean {
  return parsed.parseStatus === 'success' && parsed.orders.every(
    (order) => !order.coverage || order.coverage.status === 'complete',
  );
}

function normalizeId(v: string): string {
  return v.normalize('NFKC').trim().replace(/\s+/g, '').replace(/[a-z]/g, (c) => c.toUpperCase());
}

function splitMultiOrderText(text: string): string[] {
  const orderNos: Array<{ no: string; index: number }> = [];
  let match: RegExpExecArray | null;
  const re = new RegExp(SPLIT_ORDER_RE.source, 'g');
  while ((match = re.exec(text)) !== null) {
    orderNos.push({ no: match[1] ?? match[0], index: match.index });
  }

  const unique = [...new Map(orderNos.map((o) => [o.no, o])).values()];
  if (unique.length <= 1) return [text];

  const sections: string[] = [];
  for (let i = 0; i < unique.length; i += 1) {
    const start = unique[i].index;
    const end = i + 1 < unique.length ? unique[i + 1].index : text.length;
    sections.push(text.slice(start, end));
  }
  return sections;
}

export function parsePdfDocument(text: string): ParsedDocument {
  if (!text || text.trim().length < 20) {
    return {
      parserVersion: PARSER_VERSION,
      parseStatus: 'parse_failed',
      parseError: 'PDF 无可用文字层',
      orders: [],
      orderCount: 0,
      totalRmb: 0,
      orderDateMin: null,
      orderDateMax: null,
      shipmentDateMin: null,
      shipmentDateMax: null,
    };
  }

  const sections = splitMultiOrderText(text);
  const orders: ParsedOrder[] = [];
  let itemOffset = 0;

  for (const section of sections) {
    const facts = parseOrderPdfFactsFromText(section);
    if (!facts.orderNo && facts.items.length === 0) continue;
    const order = factsToOrder(facts, itemOffset);
    itemOffset += order.items.length;
    orders.push(order);
  }

  if (orders.length === 0) {
    return {
      parserVersion: PARSER_VERSION,
      parseStatus: 'parse_failed',
      parseError: '无法从 PDF 解析订单或商品',
      orders: [],
      orderCount: 0,
      totalRmb: 0,
      orderDateMin: null,
      orderDateMax: null,
      shipmentDateMin: null,
      shipmentDateMax: null,
    };
  }

  const dates = orders.map((o) => o.orderedAt).filter(Boolean) as string[];
  const shipDates = orders.map((o) => o.shippedAt).filter(Boolean) as string[];
  const totalRmb = orders.reduce((s, o) => s + o.originalTotalRmb, 0);

  return {
    parserVersion: PARSER_VERSION,
    parseStatus: 'success',
    parseError: null,
    orders,
    orderCount: orders.length,
    totalRmb,
    orderDateMin: dates.length ? dates.sort()[0] : null,
    orderDateMax: dates.length ? dates.sort().at(-1)! : null,
    shipmentDateMin: shipDates.length ? shipDates.sort()[0] : null,
    shipmentDateMax: shipDates.length ? shipDates.sort().at(-1)! : null,
  };
}

export async function parsePdfBuffer(buffer: Buffer): Promise<ParsedDocument & { text: string }> {
  const text = await extractPdfText(buffer);
  const doc = parsePdfDocument(text);
  return { ...doc, text };
}

export type { PdfExtractionResult };
