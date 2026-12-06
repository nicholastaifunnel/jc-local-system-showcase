import { describe, expect, it } from 'vitest';
import {
  extract1688OrderNumber,
  parseOrderPdfFactsFromText,
} from '@/lib/pdf-parser-core';
import { parsePdfDocument } from '@/lib/pdf-parser';
import {
  ORDER_NO_FIXTURE_BASE,
  ORDER_NO_FIXTURE_NEWLINE_LABEL,
  ORDER_NO_FIXTURE_SPACED_LABEL,
  ORDER_NO_FIXTURE_TITLE_ONLY,
  ORDER_NO_FIXTURE_URL_ONLY,
  EXPECTED_ORDER_NO,
} from '../fixtures/order-no-parser-text';

describe('1688 order number parser regression', () => {
  it('extracts 交易订单号 inline label', () => {
    expect(extract1688OrderNumber(ORDER_NO_FIXTURE_BASE)).toBe(EXPECTED_ORDER_NO);
  });

  it('A: label on next line', () => {
    expect(extract1688OrderNumber(ORDER_NO_FIXTURE_NEWLINE_LABEL)).toBe(EXPECTED_ORDER_NO);
  });

  it('B: spaced colon variant', () => {
    expect(extract1688OrderNumber(ORDER_NO_FIXTURE_SPACED_LABEL)).toBe(EXPECTED_ORDER_NO);
  });

  it('C: 订单详情单 title fallback', () => {
    expect(extract1688OrderNumber(ORDER_NO_FIXTURE_TITLE_ONLY)).toBe(EXPECTED_ORDER_NO);
  });

  it('D: order_id URL fallback', () => {
    expect(extract1688OrderNumber(ORDER_NO_FIXTURE_URL_ONLY)).toBe(EXPECTED_ORDER_NO);
  });

  it('E: does not treat waybill or logistics as order number', () => {
    const onlyWaybill = `运单编号：773424738857046\n物流编号：LP00822431952759`;
    expect(extract1688OrderNumber(onlyWaybill)).toBe('');
  });

  it('full facts from desensitized fixture', () => {
    const facts = parseOrderPdfFactsFromText(ORDER_NO_FIXTURE_BASE);
    expect(facts.orderNo).toBe(EXPECTED_ORDER_NO);
    expect(facts.orderDate).toContain('2026-05-28');
    expect(facts.waybillNumbers).toContain('773424738857046');
    expect(facts.logisticsNumbers).toContain('LP00822431952759');
  });

  it('parsePdfDocument keeps order number when waybill is 15 digits', () => {
    const doc = parsePdfDocument(ORDER_NO_FIXTURE_BASE);
    expect(doc.orders.length).toBeGreaterThanOrEqual(1);
    expect(doc.orders[0].orderNo).toBe(EXPECTED_ORDER_NO);
    expect(doc.orders[0].identifiers.some((i) => i.type === 'tracking_no')).toBe(true);
    expect(doc.orders[0].identifiers.some((i) => i.type === 'logistics_order_no')).toBe(true);
    expect(doc.orders[0].identifiers.some((i) => i.type === 'order_no')).toBe(true);
  });

  it('order number remains string (no scientific notation)', () => {
    const facts = parseOrderPdfFactsFromText(ORDER_NO_FIXTURE_BASE);
    expect(typeof facts.orderNo).toBe('string');
    expect(facts.orderNo).toBe(EXPECTED_ORDER_NO);
    expect(facts.orderNo).not.toMatch(/e\+/i);
  });
});
