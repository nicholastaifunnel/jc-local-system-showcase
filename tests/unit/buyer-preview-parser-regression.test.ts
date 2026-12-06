import { describe, expect, it } from 'vitest';
import { parseOrderPdfFactsFromText } from '@/lib/pdf-parser-core';
import {
  FIXTURE_BUYER_PREVIEW_DIGIT_YUAN_NAME,
  FIXTURE_BUYER_PREVIEW_EMPTY_YUAN_UNIT,
  FIXTURE_BUYER_PREVIEW_LONE_ROW_INDEX,
  FIXTURE_BUYER_PREVIEW_WRAPPED_COLOR_DIGIT,
  FIXTURE_BUYER_PREVIEW_WRAPPED_MODEL_DIGIT_BEFORE_QTY,
} from '../fixtures/buyer-preview-parser-text';

describe('buyer preview parser regressions for Copy(23)/(33)/(31)/(27) layouts', () => {
  it('joins Copy (300) hyphenated model continuations before row-start detection', () => {
    const text = `交易订单号：5122652727784006438
收货和物流信息
物流公司：测试快递
运单编号：435259091033252
物流编号：LP00828374348813 已发货
序号 货号 货品名称 规格 数量 单价 优惠（元） 金额（元）
1 0004
儿童益智拼豆豆手工diy材料包全套立体融合MARD套装工具送小朋友
颜色：C004 解压拼豆套装 15 13.00 元/个 -0.45 194.55
2 K7101-2 多功
能镊子
热卖手账专用镊子咕卡贴纸工具套装儿童手工镊子手工diy尖头小夹
型号：K7101-
3 多功能镊子 48 1.45 元/件 -0.16 69.44
3 406404151104
网红新款创意摆地摊幼儿园潮玩怀旧高级弹力球小玩具球篮球弹力小
颜色：YC-TLQ-2035 橘色超弹力球 48 3.50 元/个 -0.39 167.61
货品合计：432.60 元
货品总量：111`;
    const facts = parseOrderPdfFactsFromText(text);

    expect(facts.items).toHaveLength(3);
    expect(facts.items.map((item) => item.sourceRowIndex)).toEqual([1, 2, 3]);
    expect(facts.items[1]).toMatchObject({
      sourceRowIndex: 2,
      quantity: 48,
      unitPriceRmb: 1.45,
      allocatedDiscountRmb: 0.16,
      lineSubtotalRmb: 69.44,
    });
    expect(`${facts.items[1].originalName} ${facts.items[1].spec} ${facts.items[1].color}`).toMatch(
      /K7101-3\s*多功能镊子/,
    );
    expect(facts.items[2]).toMatchObject({
      sourceRowIndex: 3,
      itemNumber: '406404151104',
      quantity: 48,
    });
    expect(facts.totalQuantity).toBe(111);
    expect(facts.waybillNumbers).toEqual(['435259091033252']);
    expect(facts.logisticsNumbers).toEqual(['LP00828374348813']);
    expect(facts.orderWarnings).not.toContain('duplicate_sequence:3');
    expect(facts.orderWarnings).not.toContain('unparsed_candidate_rows:1');
    expect(facts.coverage).toMatchObject({
      status: 'complete',
      parsedProductCount: 3,
      parsedQuantitySum: 111,
      declaredQuantityTotal: 111,
      sequences: [1, 2, 3],
      duplicateSequences: [],
      unparsedCandidateRows: [],
    });
  });

  it('keeps a repeated numeric-leading SKU continuation in Copy (272) row 1', () => {
    const text = `交易订单号：5122543680063006438
收货和物流信息
物流公司：测试快递
运单编号：TEST272001
序号 货号 货品名称 规格 数量 单价 优惠（元） 金额（元）
1
XSS-XPD006-0
1 DIY拼豆挂件
材料包
24 6.10 元/个 0.00 146.40
2 8681C
示例第二商品
80 1.50 元/个 0.00 120.00
货品合计：266.40 元
货品总量：104`;
    const facts = parseOrderPdfFactsFromText(text);
    expect(facts.items).toHaveLength(2);
    expect(facts.items.map((item) => item.sourceRowIndex)).toEqual([1, 2]);
    expect(facts.items.map((item) => item.quantity)).toEqual([24, 80]);
    expect(facts.totalQuantity).toBe(104);
    expect(facts.items[0].rawSku).toBe('XSS-XPD006-01');
    expect(facts.coverage).toMatchObject({ status: 'complete', parsedProductCount: 2, parsedQuantitySum: 104 });
    expect(facts.coverage?.unparsedCandidateRows).toHaveLength(0);
  });

  it('parses lone row-index layout (Copy 23 style)', () => {
    const facts = parseOrderPdfFactsFromText(FIXTURE_BUYER_PREVIEW_LONE_ROW_INDEX);
    expect(facts.orderNo).toBe('5129000000000000023');
    expect(facts.items).toHaveLength(1);
    expect(facts.items[0].originalName).toContain('示例可擦笔');
    expect(facts.items[0].color.length).toBeGreaterThan(0);
    expect(facts.items[0].quantity).toBe(15);
    expect(facts.items[0].unitPriceRmb).toBe(2.9);
    expect(facts.items[0].lineSubtotalRmb).toBe(43.5);
    expect(facts.waybillNumbers).toContain('JT3000000000001');
    expect(facts.orderWarnings).not.toContain('missing_product_rows_from_pdf');
    expect(facts.totalQuantity).toBe(15);
  });

  it('parses empty yuan unit layout (Copy 33 style)', () => {
    const facts = parseOrderPdfFactsFromText(FIXTURE_BUYER_PREVIEW_EMPTY_YUAN_UNIT);
    expect(facts.orderNo).toBe('5129000000000000033');
    expect(facts.items).toHaveLength(1);
    expect(facts.items[0].originalName).toContain('打分牌');
    expect(facts.items[0].quantity).toBe(150);
    expect(facts.items[0].unitPriceRmb).toBe(0.48);
    expect(facts.items[0].lineSubtotalRmb).toBe(72);
    expect(facts.waybillNumbers).toContain('435200000000001');
    expect(facts.orderWarnings).not.toContain('missing_product_rows_from_pdf');
    expect(facts.totalQuantity).toBe(150);
  });

  it('parses digit-yuan product names and placeholder item numbers (Copy 31 style)', () => {
    const facts = parseOrderPdfFactsFromText(FIXTURE_BUYER_PREVIEW_DIGIT_YUAN_NAME);
    expect(facts.orderNo).toBe('5129000000000000031');
    expect(facts.items).toHaveLength(5);
    expect(facts.items[0].quantity).toBe(240);
    expect(facts.items[1].originalName).toContain('2元宠物石头');
    expect(facts.items[1].quantity).toBe(120);
    expect(facts.items[4].originalName).toContain('驱蚊贴纸');
    expect(facts.totalQuantity).toBe(720);
    expect(facts.orderWarnings).not.toContain('missing_product_rows_from_pdf');
    expect(facts.orderWarnings.some((w) => w.startsWith('declared_total_quantity_mismatch'))).toBe(false);
  });

  it('parses wrapped color trailing digit without inventing a 6th row (Copy 27 style)', () => {
    const facts = parseOrderPdfFactsFromText(FIXTURE_BUYER_PREVIEW_WRAPPED_COLOR_DIGIT);
    expect(facts.orderNo).toBe('5129000000000000027');
    expect(facts.items).toHaveLength(5);
    expect(facts.items.map((item) => item.quantity)).toEqual([5, 3, 5, 5, 5]);
    expect(facts.totalQuantity).toBe(23);
    expect(facts.items[0]).toMatchObject({
      quantity: 5,
      unitPriceRmb: 86.1,
      lineSubtotalRmb: 387.45,
    });
    expect(facts.items[1]).toMatchObject({
      quantity: 3,
      unitPriceRmb: 73.5,
      lineSubtotalRmb: 198.45,
    });
    expect(facts.items[2]).toMatchObject({
      quantity: 5,
      unitPriceRmb: 81,
      lineSubtotalRmb: 364.5,
    });
    expect(facts.items[2].color).toContain('HM223');
    expect(facts.items[2].originalName).toContain('幻灵九尾狐');
    // Trailing wrapped "6" must stay attached to this row, not become a fake 6th product.
    expect(`${facts.items[2].originalName}${facts.items[2].color}${facts.items[2].spec}`).toMatch(/6/);
    expect(facts.items[3]).toMatchObject({
      quantity: 5,
      unitPriceRmb: 54.8,
      lineSubtotalRmb: 246.6,
    });
    expect(facts.items[4]).toMatchObject({
      quantity: 5,
      unitPriceRmb: 86.1,
      lineSubtotalRmb: 387.45,
    });
    expect(facts.orderSubtotalRmb).toBe(1760.5);
    expect(facts.orderDiscountRmb).toBe(176.05);
    expect(facts.orderPayableRmb).toBe(1584.45);
    expect(facts.orderWarnings).not.toContain('missing_product_rows_from_pdf');
    expect(facts.orderWarnings.some((w) => w.startsWith('declared_total_quantity_mismatch'))).toBe(false);
    expect(facts.items.some((item) => item.quantity === 6 && item.unitPriceRmb === 0)).toBe(false);
  });

  it('joins wrapped model digit into 规格 and keeps quantity on the price tail (Copy 401 style)', () => {
    const facts = parseOrderPdfFactsFromText(FIXTURE_BUYER_PREVIEW_WRAPPED_MODEL_DIGIT_BEFORE_QTY);
    expect(facts.orderNo).toBe('5124488187142006438');
    expect(facts.items).toHaveLength(3);
    expect(facts.coverage?.status).toBe('complete');
    expect(facts.coverage?.unparsedCandidateRows ?? []).toHaveLength(0);
    expect(facts.totalQuantity).toBe(700);
    expect(facts.orderPayableRmb).toBe(286);
    expect(facts.orderSubtotalRmb).toBe(276);

    expect(facts.items.map((item) => item.sourceRowIndex)).toEqual([1, 2, 3]);
    expect(facts.items.map((item) => item.itemNumber)).toEqual([null, null, null]);
    expect(facts.items.map((item) => item.rawSku)).toEqual(['--', '--', '--']);
    expect(facts.items.map((item) => item.quantity)).toEqual([300, 300, 100]);
    expect(facts.items.map((item) => item.unitPriceRmb)).toEqual([0.5, 0.18, 0.72]);
    expect(facts.items.map((item) => item.lineSubtotalRmb)).toEqual([150, 54, 72]);

    expect(facts.items[0].originalName).toBe(
      '陶瓷转转乐网红葫芦底座转转手工DIY10.5*18mm亚克力底座',
    );
    expect(facts.items[0].spec.replace(/\s/g, '')).toContain('型号:12*18*7mm-合金帽');

    expect(facts.items[1].originalName).toBe(
      '塑料轴承发夹洞洞鞋冰箱贴手工DIY网红风车转轴手工饰品转转底座',
    );
    expect(facts.items[1].spec.replace(/\s/g, '')).toContain('型号:12*13*7mm-透明');

    expect(facts.items[2].originalName).toBe(
      '美甲轴承常规款4*5*2.5mm DIY旋转轴承饰品转轴戒托文具旋转轴承',
    );
    expect(facts.items[2].spec.replace(/\s/g, '')).toBe('型号:4*5*2.5');
    expect(facts.items[2].quantity).toBe(100);
    expect(facts.orderWarnings.some((w) => w.startsWith('coverage_incomplete'))).toBe(false);
    expect(facts.orderWarnings.some((w) => w.startsWith('declared_total_quantity_mismatch'))).toBe(false);
  });
});
