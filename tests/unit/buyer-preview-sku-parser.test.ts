import { describe, expect, it } from 'vitest';
import { parseOrderPdfFactsFromText } from '@/lib/pdf-parser-core';

function buyerPreviewRow(rowLines: string, orderNo: string): string {
  return `
订单详情单
交易订单号：${orderNo} 下单时间：2026-07-01 12:00:00
序号 货号 货品名称 规格 数量 单价 优惠（元） 金额（元）
${rowLines}
货品合计：20.00 元 运费：0.00 元
实付款：20.00 元
货品总量：2 优惠：0.00 元
`;
}

describe('buyer preview deterministic SKU parsing', () => {
  it('accepts a decimal point in an SKU', () => {
    const facts = parseOrderPdfFactsFromText(
      buyerPreviewRow(
        `1 HC2-5.2
加厚纸高颜值笔记本
封面颜色：蓝色
2 10.00 元/本 0.00 20.00`,
        '5129000000000000101',
      ),
    );

    expect(facts.items).toHaveLength(1);
    expect(facts.items[0].itemNumber).toBe('HC2-5.2');
  });

  it('accepts a hash in an SKU', () => {
    const facts = parseOrderPdfFactsFromText(
      buyerPreviewRow(
        `1 cp#728706330891
青春同学录
内文纸张页数：青春那些事
2 10.00 元/件 0.00 20.00`,
        '5129000000000000102',
      ),
    );

    expect(facts.items).toHaveLength(1);
    expect(facts.items[0].itemNumber).toBe('cp#728706330891');
  });

  it('joins a wrapped numeric suffix in the same hash-style SKU cell', () => {
    const facts = parseOrderPdfFactsFromText(
      buyerPreviewRow(
        `1 cp#728706330
891
青春同学录ins风高中青春毕业简约可爱高颜值同学录
封面颜色：仅以上款式
2 10.00 元/件 0.00 20.00`,
        '5129000000000000103',
      ),
    );

    expect(facts.items).toHaveLength(1);
    expect(facts.items[0].itemNumber).toBe('cp#728706330891');
  });

  it('keeps parsing an ordinary alphanumeric-hyphen SKU', () => {
    const facts = parseOrderPdfFactsFromText(
      buyerPreviewRow(
        `1 SKU-A123
普通回归商品
颜色：白色
2 10.00 元/件 0.00 20.00`,
        '5129000000000000104',
      ),
    );

    expect(facts.items).toHaveLength(1);
    expect(facts.items[0].itemNumber).toBe('SKU-A123');
  });

  it('does not merge a product-name line into the SKU column', () => {
    const facts = parseOrderPdfFactsFromText(
      buyerPreviewRow(
        `1 cp#123456
Notebook
商品名称保持独立
颜色：黑色
2 10.00 元/件 0.00 20.00`,
        '5129000000000000105',
      ),
    );

    expect(facts.items).toHaveLength(1);
    expect(facts.items[0].itemNumber).toBe('cp#123456');
    expect(facts.items[0].originalName).toContain('Notebook');
    expect(facts.items[0].originalName).toContain('商品名称保持独立');
  });

  it('keeps a placeholder SKU as raw evidence while normalizing it to null', () => {
    const facts = parseOrderPdfFactsFromText(
      buyerPreviewRow(
        `1 -
无货号商品
颜色：蓝色
2 10.00 元/件 0.00 20.00`,
        '5129000000000000106',
      ),
    );
    expect(facts.items[0]).toMatchObject({ rawSku: '-', normalizedSku: null, itemNumber: null });
    expect(facts.items[0].warnings).toContain('sku_placeholder');
    expect(facts.coverage?.status).toBe('complete');
  });

  it('confirms a sequence-led row with no SKU and accepts a positive adjustment tail', () => {
    const facts = parseOrderPdfFactsFromText(
      buyerPreviewRow(
        `1
空SKU商品名称
颜色：蓝色
2 10.00 元/件 +0.01 20.01`,
        '5129000000000000107',
      ),
    );
    expect(facts.items[0]).toMatchObject({ rawSku: null, normalizedSku: null, quantity: 2, lineSubtotalRmb: 20.01 });
    expect(facts.items[0].warnings).toContain('sku_missing');
    expect(facts.items[0].allocatedDiscountRmb).toBe(0.01);
  });
});
