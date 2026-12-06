import { describe, expect, it } from 'vitest';
import {
  comparableProductSignature,
  comparePrintSpecifications,
  detailItemCode,
  detailSpecificationCore,
  matchPrintProducts,
  normalizeComparableSpecification,
  type PrintProductRow
} from '../../src/print-products.js';
import { duplicatedPrintWFixture } from '../fixtures/duplicated-print-w.js';
import { emptySpecificationPrintFixture } from '../fixtures/empty-specification-print.js';
import type { ProductLine } from '../../src/types.js';

const detail = (index: number, title = `商品${index}`): ProductLine => ({
  lineIndex: index,
  productTitle: title,
  specification: `颜色：规格${index} 货号: CODE-${index}`,
  quantity: String(index),
  unitPrice: `${index}.00`,
  productStatus: '待收货',
  snapshotUrl: `https://example.test/${index}`,
  imageStatus: 'COMPLETE',
  finalImageFilename: `${index}.jpg`
});
const printed = (product: ProductLine, ordinal: number): PrintProductRow => ({
  ordinal,
  itemCode: detailItemCode(product.specification),
  productTitle: product.productTitle,
  specification: detailSpecificationCore(product.specification),
  quantity: product.quantity,
  unitPrice: product.unitPrice
});

describe('print product reconciliation', () => {
  it.each([
    ['', ''],
    ['  ', ''],
    ['--', ''],
    [' -- ', ''],
    ['-', '-'],
    ['—', '—'],
    ['–', '–'],
    ['无', '无'],
    ['默认', '默认'],
    ['随机', '随机'],
    ['标准', '标准'],
    ['N/A', 'N/A'],
    ['颜色：红色', '颜色:红色'],
    ['规格：大号', '规格:大号']
  ])('normalizes only the exact empty print specification placeholder %j', (input, expected) => {
    expect(normalizeComparableSpecification(input)).toBe(expected);
  });

  it('uses the empty-placeholder rule only in comparable signatures', () => {
    const base = {
      itemCode: 'CODE-1',
      productTitle: '脱敏商品',
      quantity: '72'
    };
    expect(comparableProductSignature({ ...base, specification: '--' })).toBe(
      comparableProductSignature({ ...base, specification: '' })
    );
    expect(comparableProductSignature({ ...base, specification: '-' })).not.toBe(
      comparableProductSignature({ ...base, specification: '' })
    );
  });

  it.each([
    ['1.6W', '1.6WW'],
    ['灯光颜色: 汉堡灯 光源功率: 1.6W', '灯光颜色：汉堡灯 光源功率：1.6WW']
  ])('accepts only the duplicated print-side W artifact for expected %j', (expected, detected) => {
    expect(comparePrintSpecifications(expected, detected)).toEqual({
      equivalent: true,
      expectedComparable: expected.replaceAll(' ', '').replaceAll('：', ':').toLocaleLowerCase('zh-CN'),
      detectedComparable: detected.replaceAll(' ', '').replaceAll('：', ':').toLocaleLowerCase('zh-CN'),
      comparisonAdjustment: 'PRINT_DUPLICATED_TRAILING_W'
    });
  });

  it.each([
    ['1.6W', '1.5WW'],
    ['1.6W', '1.6WWW'],
    ['1.6W', '1.6V'],
    ['1.6W', '1.6W红色'],
    ['型号W', '型号WW'],
    ['20mm', '20m'],
    ['20mm', '20mmm'],
    ['型号WW', '型号W'],
    ['1.6WW', '1.6W']
  ])('rejects non-artifact expected %j and detected print %j differences', (expected, detected) => {
    expect(comparePrintSpecifications(expected, detected)).toMatchObject({
      equivalent: false,
      comparisonAdjustment: null
    });
  });

  it('matches the sanitized target pair without changing either detected raw specification', () => {
    const fixture = duplicatedPrintWFixture;
    const result = matchPrintProducts(fixture.detectedPrintRows, fixture.expectedProducts);
    expect(fixture.orderId).toBe('5126829302445006438');
    expect(result.printRows).toHaveLength(2);
    expect(result.printOrderToDetailIndices).toEqual([0, 1]);
    expect(result.printRows.map((row) => row.specification)).toEqual([
      '灯光颜色：汉堡灯 光源功率：1.6WW',
      '颜色：蓝色格纹收纳包'
    ]);
  });

  it.each([
    ['', '--'],
    ['', ' -- '],
    ['', ''],
    ['--', '']
  ])('matches empty-equivalent expected %j and detected %j specifications', (expectedSpec, detectedSpec) => {
    const product = {
      ...detail(1, '脱敏无规格商品'),
      specification: `${expectedSpec}${expectedSpec ? ' ' : ''}货号: CODE-1`,
      quantity: '72'
    };
    const row = {
      ...printed(product, 1),
      specification: detectedSpec
    };
    const result = matchPrintProducts([row], [product]);
    expect(result.printOrderToDetailIndices).toEqual([0]);
    expect(result.printRows[0]!.specification).toBe(detectedSpec);
  });

  it('matches all three sanitized target-order facts without changing detected raw specifications', () => {
    const result = matchPrintProducts(
      emptySpecificationPrintFixture.detectedPrintRows,
      emptySpecificationPrintFixture.expectedProducts
    );
    expect(emptySpecificationPrintFixture.orderId).toBe('5126636125394042448');
    expect(result.printRows).toHaveLength(3);
    expect(result.printOrderToDetailIndices).toEqual([0, 1, 2]);
    expect(result.printRows.map((row) => row.specification)).toEqual(['--', '--', '--']);
  });

  it('matches a split print template whose order differs from order detail', () => {
    const products = Array.from({ length: 8 }, (_, index) => detail(index + 1));
    const order = [7, 0, 1, 2, 3, 4, 5, 6];
    const rows = order.map((index, ordinal) => printed(products[index]!, ordinal + 1));
    expect(matchPrintProducts(rows, products).printOrderToDetailIndices).toEqual(order);
  });

  it('uses item code to disambiguate otherwise identical product facts', () => {
    const products = [detail(1, '同名商品'), detail(2, '同名商品')];
    products[1]!.specification = '颜色：规格1 货号: CODE-2';
    products[1]!.quantity = '1';
    const rows = [printed(products[1]!, 1), printed(products[0]!, 2)];
    expect(matchPrintProducts(rows, products).printOrderToDetailIndices).toEqual([1, 0]);
  });

  it('preserves a complete trailing item code containing spaces', () => {
    const specification = '颜色：HJ4189 汐浪乐章摇摇乐贴纸 货号: HJ4180 扑扑兔绵小窝迷你摆件';
    expect(detailSpecificationCore(specification)).toBe('颜色：HJ4189 汐浪乐章摇摇乐贴纸');
    expect(detailItemCode(specification)).toBe('HJ4180 扑扑兔绵小窝迷你摆件');
  });

  it('matches the current four-product print facts when item codes contain spaces', () => {
    const products = [
      {
        ...detail(1, '新款解压海星创意可爱小号手掌粘粘手整蛊发泄玩具儿童商超礼物'),
        specification: '颜色: 插卡乌龟粘粘手 货号: 插卡梦幻蝴蝶',
        quantity: '60'
      },
      {
        ...detail(2, '新款解压海星创意可爱小号手掌粘粘手整蛊发泄玩具儿童商超礼物'),
        specification: '颜色: 插卡梦幻蝴蝶 货号: 插卡梦幻蝴蝶',
        quantity: '60'
      },
      {
        ...detail(3, '创意扑扑兔绵小窝摇摇闪贴微缩迷你立体装饰贴画卡通可爱贴贴乐批'),
        specification: '颜色: HJ4189 汐浪乐章摇摇乐贴纸 货号: HJ4180 扑扑兔绵小窝迷你摆件',
        quantity: '54'
      },
      {
        ...detail(4, '创意扑扑兔绵小窝摇摇闪贴微缩迷你立体装饰贴画卡通可爱贴贴乐批'),
        specification: '颜色: HJ4188 胖达小铺 迷你树脂摆件 货号: HJ4180 扑扑兔绵小窝迷你摆件',
        quantity: '54'
      }
    ];
    const rows = products.map((product, index) => printed(product, index + 1));
    expect(matchPrintProducts(rows, products).printOrderToDetailIndices).toEqual([0, 1, 2, 3]);
  });

  it('fails closed when facts are ambiguous or the ordinal sequence has a gap', () => {
    const products = [detail(1, '同名商品'), detail(1, '同名商品')];
    const ambiguous = [printed(products[0]!, 1), printed(products[1]!, 2)];
    expect(() => matchPrintProducts(ambiguous, products)).toThrow('PRINT_PRODUCT_MATCH_AMBIGUOUS');
    const validProducts = [detail(1), detail(2)];
    const invalidOrdinals = [printed(validProducts[0]!, 1), printed(validProducts[1]!, 3)];
    expect(() => matchPrintProducts(invalidOrdinals, validProducts)).toThrow('PRINT_PRODUCT_ORDINAL_INVALID');
  });

  it('rejects quantity or product-count mismatch instead of guessing', () => {
    const products = [detail(1), detail(2)];
    const rows = [printed(products[0]!, 1), { ...printed(products[1]!, 2), quantity: '99' }];
    expect(() => matchPrintProducts(rows, products)).toThrow('PRODUCT_ORDER_MISMATCH');
    expect(() => matchPrintProducts(rows.slice(0, 1), products)).toThrow('PRODUCT_ORDER_MISMATCH');
  });

  it.each([
    ['红色', '蓝色'],
    ['', '红色'],
    ['红色', ''],
    ['', '-'],
    ['', '无']
  ])('rejects real expected %j and detected %j specification differences', (expectedSpec, detectedSpec) => {
    const product = {
      ...detail(1, '严格规格商品'),
      specification: `${expectedSpec}${expectedSpec ? ' ' : ''}货号: CODE-1`
    };
    const row = { ...printed(product, 1), specification: detectedSpec };
    expect(() => matchPrintProducts([row], [product])).toThrow('PRODUCT_ORDER_MISMATCH');
  });

  it('still rejects item-code, title, quantity, missing-product and extra-product differences', () => {
    const products = [detail(1), detail(2)];
    const rows = products.map((product, index) => printed(product, index + 1));
    expect(() => matchPrintProducts([{ ...rows[0]!, itemCode: 'OTHER' }, rows[1]!], products))
      .toThrow('PRODUCT_ORDER_MISMATCH');
    expect(() => matchPrintProducts([{ ...rows[0]!, productTitle: '其它商品' }, rows[1]!], products))
      .toThrow('PRODUCT_ORDER_MISMATCH');
    expect(() => matchPrintProducts([{ ...rows[0]!, quantity: '999' }, rows[1]!], products))
      .toThrow('PRODUCT_ORDER_MISMATCH');
    expect(() => matchPrintProducts(rows.slice(0, 1), products))
      .toThrow('PRODUCT_ORDER_MISMATCH');
    expect(() => matchPrintProducts([...rows, { ...rows[1]!, ordinal: 3 }], products))
      .toThrow('PRODUCT_ORDER_MISMATCH');
  });

  it('does not apply the duplicated-W exception when another strict product fact differs', () => {
    const fixture = duplicatedPrintWFixture;
    const [first, second] = fixture.detectedPrintRows;
    expect(() => matchPrintProducts([{ ...first!, itemCode: 'OTHER' }, second!], fixture.expectedProducts))
      .toThrow('PRODUCT_ORDER_MISMATCH');
    expect(() => matchPrintProducts([{ ...first!, itemCode: '' }, second!], fixture.expectedProducts))
      .toThrow('PRODUCT_ORDER_MISMATCH');
    expect(() => matchPrintProducts([{ ...first!, productTitle: '其它商品' }, second!], fixture.expectedProducts))
      .toThrow('PRODUCT_ORDER_MISMATCH');
    expect(() => matchPrintProducts([{ ...first!, quantity: '11' }, second!], fixture.expectedProducts))
      .toThrow('PRODUCT_ORDER_MISMATCH');
  });
});
