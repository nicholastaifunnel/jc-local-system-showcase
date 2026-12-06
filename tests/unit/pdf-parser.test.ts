import { describe, expect, it } from 'vitest';
import {
  SAMPLE_ORDER_PDF_TEXT_5119943040534006438,
  parseOrderPdfFactsFromText,
  extractAllLabeledTokens,
  extractSourceOrderedAtCandidates,
} from '@/lib/pdf-parser-core';

describe('TC1: one PDF, one order, one product', () => {
  it('parses single-item order from representative sample', () => {
    const singleItemText = SAMPLE_ORDER_PDF_TEXT_5119943040534006438.split('收货和物流信息')[0] +
      `收货和物流信息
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
货品合计
73.50
运费
5.00
优惠
0.00
实付款
78.50`;

    const facts = parseOrderPdfFactsFromText(singleItemText);
    expect(facts.orderNo).toBe('5119943040534006438');
    expect(facts.items).toHaveLength(1);
    expect(facts.items[0].quantity).toBe(48);
    expect(facts.items[0].unitPriceRmb).toBe(1.54);
  });
});

describe('TC2: one PDF, multiple orders', () => {
  it('extracts shared order number with multiple shipment blocks', () => {
    const facts = parseOrderPdfFactsFromText(SAMPLE_ORDER_PDF_TEXT_5119943040534006438);
    expect(facts.orderNo).toBe('5119943040534006438');
    expect(facts.shipmentBlocks.length).toBeGreaterThanOrEqual(2);
  });
});

describe('TC3: one order, multiple products', () => {
  it('parses two product rows from sample', () => {
    const facts = parseOrderPdfFactsFromText(SAMPLE_ORDER_PDF_TEXT_5119943040534006438);
    expect(facts.items).toHaveLength(2);
    expect(facts.items[0].originalName).toContain('星星人');
    expect(facts.items[1].originalName).toContain('星星人');
  });
});

describe('TC4: one order, multiple identifiers', () => {
  it('extracts all waybill and logistics numbers', () => {
    const facts = parseOrderPdfFactsFromText(SAMPLE_ORDER_PDF_TEXT_5119943040534006438);
    expect(facts.waybillNumbers).toEqual(['JT3166698782351', 'JT3166699509828']);
    expect(facts.logisticsNumbers).toEqual(['LP00821903189551', 'LP00821905714019']);

    const waybills = extractAllLabeledTokens(SAMPLE_ORDER_PDF_TEXT_5119943040534006438, ['运单编号', '运单号']);
    expect(waybills).toHaveLength(2);
  });
});

describe('sample order totals', () => {
  it('reads order summary amounts from sample text', () => {
    const facts = parseOrderPdfFactsFromText(SAMPLE_ORDER_PDF_TEXT_5119943040534006438);
    expect(facts.orderSubtotalRmb).toBe(147);
    expect(facts.orderShippingChargeAmount).toBe(10);
    expect(facts.orderPayableRmb).toBe(157);
    expect(facts.totalQuantity).toBe(96);
  });
});

describe('source order time parsing', () => {
  it('preserves seconds and minutes instead of truncating at the date', () => {
    const seconds = parseOrderPdfFactsFromText(
      SAMPLE_ORDER_PDF_TEXT_5119943040534006438.replace(
        '2025-06-01 14:22:18',
        '2026-07-22 21:16:58',
      ),
    );
    expect(seconds.orderDate).toBe('2026-07-22 21:16:58');
    expect(seconds.orderWarnings).not.toContain('ORDER_TIME_MISSING');

    const minutes = parseOrderPdfFactsFromText(
      SAMPLE_ORDER_PDF_TEXT_5119943040534006438.replace(
        '2025-06-01 14:22:18',
        '2026-07-22 21:16',
      ),
    );
    expect(minutes.orderDate).toBe('2026-07-22 21:16');
  });

  it('keeps date-only sources date-only and warns instead of inventing midnight', () => {
    const facts = parseOrderPdfFactsFromText(
      SAMPLE_ORDER_PDF_TEXT_5119943040534006438.replace(
        '2025-06-01 14:22:18',
        '2026-07-22',
      ),
    );
    expect(facts.orderDate).toBe('2026-07-22');
    expect(facts.orderWarnings).toContain('ORDER_TIME_MISSING');
    expect(facts.orderDate).not.toContain('00:00:00');
  });

  it('normalizes slash source times and reports multiple labeled time candidates', () => {
    expect(extractSourceOrderedAtCandidates(
      '交易订单号：5119943040534006438 下单时间：2026/07/22 21:16:58',
    )).toEqual(['2026-07-22 21:16:58']);
    const facts = parseOrderPdfFactsFromText(
      `${SAMPLE_ORDER_PDF_TEXT_5119943040534006438}\n创建时间：2026-07-22 22:00:00`,
    );
    expect(facts.orderWarnings).toContain('MULTIPLE_ORDER_TIMES');
  });
});
