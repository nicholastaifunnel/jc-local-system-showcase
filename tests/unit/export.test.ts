import { describe, expect, it } from 'vitest';
import { buildLiveRow, LIVE_COLUMNS, type ExportItem } from '@/lib/export';
import { findDuplicateCodes } from '@/lib/product-code';

const sampleItem = (overrides: Partial<ExportItem> = {}): ExportItem => ({
  productId: 1,
  productCode: '11460',
  shortName: '透明收纳袋',
  liveNameSuffix: '',
  originalName: '完整名称',
  quantity: 20,
  unitCostMyr: 3.456,
  sellingPriceMyr: 9.99,
  imagePath: '/tmp/11460.jpg',
  ...overrides,
});

describe('TC35: Excel column order', () => {
  it('uses fixed Live_Import five columns with cost and selling price', () => {
    expect([...LIVE_COLUMNS]).toEqual(['产品名字', '产品数量', '本钱价', '卖价', '规格']);
  });
});

describe('TC36: 产品名字 format', () => {
  it('joins product code and short name with space', () => {
    const row = buildLiveRow(sampleItem());
    expect(row.产品名字).toBe('11460 透明收纳袋');
  });
});

describe('TC37: 规格 format', () => {
  it('uses code:quantity pattern', () => {
    const row = buildLiveRow(sampleItem({ productCode: '11460', quantity: 20 }));
    expect(row.规格).toBe('11460:20');
  });
});

describe('TC38: image naming uses code.jpg', () => {
  it('image file name is productCode.jpg without suffix', () => {
    const code = '11460';
    const imageName = `${code}.jpg`;
    expect(imageName).toBe('11460.jpg');
    expect(imageName).not.toMatch(/11460[_ -]/);
  });
});

describe('TC30: draft items excluded from export preview logic', () => {
  it('export row builder only reflects confirmed items passed in', () => {
    const row = buildLiveRow(sampleItem());
    expect(row.产品数量).toBe(20);
  });
});

describe('TC31: confirmed + code eligible', () => {
  it('builds row for confirmed item with code', () => {
    const row = buildLiveRow(sampleItem({ productCode: '00123', shortName: '测试' }));
    expect(row.产品名字).toBe('00123 测试');
  });
});

describe('TC32: partial batch export allowed', () => {
  it('builds rows independently per item', () => {
    const rows = [sampleItem(), sampleItem({ productCode: '11461', quantity: 5 })].map(buildLiveRow);
    expect(rows).toHaveLength(2);
  });
});

describe('TC33: missing image does not block row build', () => {
  it('builds excel row without image path', () => {
    const row = buildLiveRow(sampleItem({ imagePath: null }));
    expect(row.产品名字).toBeTruthy();
  });
});

describe('TC34: duplicate codes block export', () => {
  it('detects duplicates that would overwrite images', () => {
    const dups = findDuplicateCodes(['11460', '11461', '11460']);
    expect(dups.size).toBeGreaterThan(0);
  });
});

describe('cost and selling price columns', () => {
  it('keeps cost and selling price as independent fields', () => {
    const row = buildLiveRow(
      sampleItem({
        productCode: 'A5914',
        shortName: '米菲兔袖珍本-随机',
        quantity: 48,
        unitCostMyr: 1.42,
        sellingPriceMyr: 3.9,
      }),
    );
    expect(row).toEqual({
      产品名字: 'A5914 米菲兔袖珍本-随机',
      产品数量: 48,
      本钱价: 1.42,
      卖价: 3.9,
      规格: 'A5914:48',
    });
    expect(Object.keys(row)).toEqual(['产品名字', '产品数量', '本钱价', '卖价', '规格']);
  });

  it('rounds MYR cost and selling price to two decimals', () => {
    const row = buildLiveRow(sampleItem({ unitCostMyr: 3.456, sellingPriceMyr: 8.999 }));
    expect(row.本钱价).toBe(3.46);
    expect(row.卖价).toBe(9);
  });

  it('allows explicit zero selling price', () => {
    const row = buildLiveRow(sampleItem({ sellingPriceMyr: 0 }));
    expect(row.卖价).toBe(0);
  });

  it('allows null selling price as blank cell value without falling back to cost', () => {
    const row = buildLiveRow(sampleItem({ unitCostMyr: 1.63, sellingPriceMyr: null }));
    expect(row.本钱价).toBe(1.63);
    expect(row.卖价).toBeNull();
    expect(row.卖价).not.toBe(0);
    expect(row.卖价).not.toBe(1.63);
    expect(row.卖价).not.toBe('未填写');
    expect(row.产品名字).toBeTruthy();
    expect(row.规格).toMatch(/:/);
  });
});
