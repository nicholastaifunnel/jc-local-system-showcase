import type { PrintProductRow } from '../../src/print-products.js';
import type { ProductLine } from '../../src/types.js';

export const duplicatedPrintWFixture = {
  orderId: '5126829302445006438',
  expectedProducts: [
    {
      lineIndex: 1,
      productTitle: '汉堡小夜灯台灯创意可爱生日礼物女卧室睡眠灯学生宿舍桌面儿童节',
      specification: '灯光颜色: 汉堡灯 光源功率: 1.6W 货号: G276001',
      quantity: '10',
      unitPrice: '12.18',
      productStatus: '已发货',
      snapshotUrl: 'https://example.test/sanitized-product-1',
      imageStatus: 'COMPLETE',
      finalImageFilename: '1.jpg'
    },
    {
      lineIndex: 2,
      productTitle: '学生便携小型姨妈巾月事包大容量高颜值零钱包杂物包卫生巾收纳包',
      specification: '颜色: 蓝色格纹收纳包 货号: H581001',
      quantity: '15',
      unitPrice: '4.30',
      productStatus: '已发货',
      snapshotUrl: 'https://example.test/sanitized-product-2',
      imageStatus: 'COMPLETE',
      finalImageFilename: '2.jpg'
    }
  ],
  detectedPrintRows: [
    {
      ordinal: 1,
      itemCode: 'G276001',
      productTitle: '汉堡小夜灯台灯创意可爱生日礼物女卧室睡眠灯学生宿舍桌面儿童节',
      specification: '灯光颜色：汉堡灯 光源功率：1.6WW',
      quantity: '10',
      unitPrice: '12.18'
    },
    {
      ordinal: 2,
      itemCode: 'H581001',
      productTitle: '学生便携小型姨妈巾月事包大容量高颜值零钱包杂物包卫生巾收纳包',
      specification: '颜色：蓝色格纹收纳包',
      quantity: '15',
      unitPrice: '4.30'
    }
  ]
} satisfies {
  orderId: string;
  expectedProducts: ProductLine[];
  detectedPrintRows: PrintProductRow[];
};
