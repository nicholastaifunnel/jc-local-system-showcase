import { describe, expect, it } from 'vitest';
import {
  joinPdfCellLines,
  parseOrderPdfFactsFromText,
  splitNameAndSpecFromRowContent,
} from '@/lib/pdf-parser-core';
import {
  countColorLabelOccurrences,
  formatProductFactDisplay,
} from '@/lib/product-fact-display';
import {
  EXPECTED_COMPLETE_NAME_LANDSCAPE,
  EXPECTED_COMPLETE_NAME_STICKER,
  EXPECTED_COMPLETE_SPECS,
  FIXTURE_COMPLETE_NAME_SPEC_BUYER_PREVIEW,
} from '../fixtures/complete-name-spec-buyer-preview';

describe('joinPdfCellLines', () => {
  it('joins multi-line Chinese product names without inserting spaces', () => {
    expect(
      joinPdfCellLines([
        '新款卡通3D立体浮雕叠叠',
        '乐贴纸创意儿童手工装饰',
        '粘贴解压桌面摆件',
      ]),
    ).toBe(EXPECTED_COMPLETE_NAME_STICKER);
  });

  it('joins 草原农 / 场 without a space', () => {
    expect(joinPdfCellLines(['艺蓝169.0造景贴纸草原农', '场3d立体微缩场景贴纸diy', '解压手账贴画'])).toBe(
      EXPECTED_COMPLETE_NAME_LANDSCAPE,
    );
  });

  it('preserves meaningful English spaces', () => {
    expect(joinPdfCellLines(['Hello', 'World sticker'])).toBe('Hello World sticker');
  });

  it('joins multi-line color specs completely', () => {
    expect(joinPdfCellLines(['颜色:丰收农', '场(169.0)高', '透亮膜'])).toBe(
      '颜色:丰收农场(169.0)高透亮膜',
    );
  });
});

describe('complete product name and specification parsing', () => {
  it('parses the five-item sticker order with complete names and specs', () => {
    const facts = parseOrderPdfFactsFromText(FIXTURE_COMPLETE_NAME_SPEC_BUYER_PREVIEW);
    expect(facts.orderNo).toBe('5124367226936015620');
    expect(facts.items).toHaveLength(5);

    const expectedSku = ['SZ-833TZ02', 'SZ-833TZ03', 'SZ-833TZ01', 'SZ-833TZ04', 'SZ-830TZ02'];
    for (let i = 0; i < 5; i += 1) {
      expect(facts.items[i].itemNumber).toBe(expectedSku[i]);
      expect(facts.items[i].originalName).toBe(
        i < 4 ? EXPECTED_COMPLETE_NAME_STICKER : EXPECTED_COMPLETE_NAME_LANDSCAPE,
      );
      expect(facts.items[i].spec).toBe(EXPECTED_COMPLETE_SPECS[i]);
      expect(countColorLabelOccurrences(facts.items[i].spec)).toBe(1);
      expect(facts.items[i].spec).not.toMatch(/颜色：.*颜色：/);
      // Quantity / price not absorbed into name or spec
      expect(facts.items[i].originalName).not.toMatch(/\b12\.00\b|\b15\.00\b/);
      expect(facts.items[i].spec).not.toMatch(/\b12\.00\b|\b15\.00\b|元\//);
      expect(facts.items[i].quantity).toBe(i < 4 ? 2 : 1);
      expect(facts.items[i].unitPriceRmb).toBe(i < 4 ? 12 : 15);
    }

    expect(facts.items[4].spec).toBe('颜色:丰收农场(169.0)高透亮膜');
    expect(facts.items[4].originalName).toContain('草原农场');
    expect(facts.items[4].originalName).not.toContain('草原农 场');
  });

  it('does not truncate after colon or parentheses', () => {
    const split = splitNameAndSpecFromRowContent([
      '艺蓝169.0造景贴纸草原农场3d立体微缩场景贴纸diy解压手账贴画',
      '颜色:丰收农',
      '场(169.0)高',
      '透亮膜',
    ]);
    expect(split.spec).toBe('颜色:丰收农场(169.0)高透亮膜');
    expect(split.spec).toContain('(169.0)');
    expect(split.originalName).not.toContain('颜色');
  });

  it('does not absorb specification into the product name', () => {
    const split = splitNameAndSpecFromRowContent([
      '新款卡通3D立体浮雕叠叠乐贴纸创意儿童手工装饰粘贴解压桌面摆件',
      '颜色:星空漫游家',
    ]);
    expect(split.originalName).toBe(EXPECTED_COMPLETE_NAME_STICKER);
    expect(split.originalName).not.toContain('颜色');
    expect(split.spec).toBe('颜色:星空漫游家');
  });

  it('keeps empty specification safe', () => {
    const split = splitNameAndSpecFromRowContent(['普通无规格商品名称']);
    expect(split.originalName).toBe('普通无规格商品名称');
    expect(split.spec).toBe('');
    expect(split.color).toBe('');
  });

  it('does not use short_name as the product full name', () => {
    const facts = parseOrderPdfFactsFromText(FIXTURE_COMPLETE_NAME_SPEC_BUYER_PREVIEW);
    for (const item of facts.items) {
      expect(item.originalName.length).toBeGreaterThan(20);
      expect(item.originalName).not.toBe(item.color);
    }
  });
});

describe('product fact display view model', () => {
  it('returns complete name and specification without appending legacy color', () => {
    const display = formatProductFactDisplay({
      originalName: EXPECTED_COMPLETE_NAME_STICKER,
      originalSpec: '颜色:星空漫游家',
      originalColor: '星空漫游家',
      shortName: '短名贴纸',
    });
    expect(display.fullName).toBe(EXPECTED_COMPLETE_NAME_STICKER);
    expect(display.specification).toBe('颜色:星空漫游家');
    expect(display.separateColor).toBe('');
    expect(countColorLabelOccurrences(`规格：${display.specification}`)).toBe(1);
    expect(display.fullName).not.toBe('短名贴纸');
  });

  it('does not invent a second color when legacy color exists', () => {
    const display = formatProductFactDisplay({
      originalName: '商品',
      originalSpec: '颜色:丰收农场(169.0)高透亮膜',
      originalColor: '丰收农场(169.0)高透亮膜',
    });
    const rendered = display.specification + display.separateColor;
    expect(countColorLabelOccurrences(rendered)).toBe(1);
    expect(rendered).not.toContain('｜');
  });
});
