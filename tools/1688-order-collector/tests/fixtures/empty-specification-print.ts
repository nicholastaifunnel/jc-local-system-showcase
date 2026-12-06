import type { PrintProductRow } from '../../src/print-products.js';
import type { ProductLine } from '../../src/types.js';

export const emptySpecificationPrintFixture = {
  orderId: '5126636125394042448',
  expectedProducts: [
    {
      lineIndex: 1,
      productTitle: '立体弹跳折纸企鹅儿童手工DIY玩具幼儿园小学生奖励礼品地推礼物',
      specification: '货号: 企鹅折纸',
      quantity: '72',
      unitPrice: '1.00',
      productStatus: '待收货',
      snapshotUrl: 'https://example.test/sanitized-product-1',
      imageStatus: 'COMPLETE',
      finalImageFilename: '1.jpg'
    },
    {
      lineIndex: 2,
      productTitle: '1元以下玩具儿童学生解压流沙书签学校小卖铺文具店奖励礼品批发',
      specification: '货号: 1元40入流沙书签',
      quantity: '120',
      unitPrice: '1.00',
      productStatus: '待收货',
      snapshotUrl: 'https://example.test/sanitized-product-2',
      imageStatus: 'COMPLETE',
      finalImageFilename: '2.jpg'
    },
    {
      lineIndex: 3,
      productTitle: '大号弹性手掌怀旧伸缩粘性手掌发泄创意小手儿童便宜玩具批发礼品',
      specification: '货号: 盒装粘性手掌',
      quantity: '120',
      unitPrice: '1.00',
      productStatus: '待收货',
      snapshotUrl: 'https://example.test/sanitized-product-3',
      imageStatus: 'COMPLETE',
      finalImageFilename: '3.jpg'
    }
  ],
  detectedPrintRows: [
    {
      ordinal: 1,
      itemCode: '企鹅折纸',
      productTitle: '立体弹跳折纸企鹅儿童手工DIY玩具幼儿园小学生奖励礼品地推礼物',
      specification: '--',
      quantity: '72',
      unitPrice: '1.00'
    },
    {
      ordinal: 2,
      itemCode: '1元40入流沙书签',
      productTitle: '1元以下玩具儿童学生解压流沙书签学校小卖铺文具店奖励礼品批发',
      specification: '--',
      quantity: '120',
      unitPrice: '1.00'
    },
    {
      ordinal: 3,
      itemCode: '盒装粘性手掌',
      productTitle: '大号弹性手掌怀旧伸缩粘性手掌发泄创意小手儿童便宜玩具批发礼品',
      specification: '--',
      quantity: '120',
      unitPrice: '1.00'
    }
  ]
} satisfies {
  orderId: string;
  expectedProducts: ProductLine[];
  detectedPrintRows: PrintProductRow[];
};
