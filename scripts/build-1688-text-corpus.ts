/**
 * One-time local corpus builder. It reads private PDFs only from the local data
 * directory, writes no PDFs, and retains only the product-table text layer plus
 * synthetic order/tracking identifiers in the committed fixtures.
 */
import fs from 'fs';
import path from 'path';
import { PDFParse } from 'pdf-parse';
import { parseOrderPdfFactsFromText } from '../lib/pdf-parser-core';

const sources: Array<[string, string]> = [
  ['23', '0f2735403850d5c0_订单详情预览.pdf'],
  ['25', 'f420198bca8a50d9_订单详情预览.pdf'],
  ['27', '1d84a0956f046ad0_订单详情预览.pdf'],
  ['29', 'fb3a51b61658daaf_订单详情预览.pdf'],
  ['31', '0bda62bbca1c2785_订单详情预览.pdf'],
  ['33', 'bd0ffe396b96c8b5_订单详情预览.pdf'],
  ['80', '0af968a30f5824c1_订单详情预览.pdf'],
  ['145', '169da06998d56ad7_订单详情预览.pdf'],
  ['161', 'be2b231b0245b76c_订单详情预览.pdf'],
  ['183', '5e7dc717f86ed765_订单详情预览.pdf'],
  ['210', 'a3d8fb3270bcd423_订单详情预览.pdf'],
  ['211', 'c4314337ce6ba0b3_订单详情预览.pdf'],
];

async function extractText(file: string): Promise<string> {
  const parser = new PDFParse({ data: fs.readFileSync(file) });
  try {
    return (await parser.getText()).text ?? '';
  } finally {
    await parser.destroy();
  }
}

async function main() {
  const root = process.cwd();
  const output = path.join(root, 'tests', 'fixtures', '1688-buyer-preview-corpus');
  fs.mkdirSync(output, { recursive: true });
  for (const [copy, filename] of sources) {
    const raw = await extractText(path.join(root, 'data', 'files', 'pdfs', filename));
    const tableStart = raw.indexOf('序号');
    const footerEnd = raw.indexOf('买家留言', tableStart);
    if (tableStart < 0 || footerEnd < 0) throw new Error(`Copy (${copy}) lacks a buyer-preview table`);
    const orderNumber = `51290000000000${copy.padStart(4, '0')}`;
    const trackingNumber = `TESTTRACK${copy.padStart(6, '0')}`;
    const text = `交易订单号：${orderNumber}\n运单编号：${trackingNumber}\n${raw.slice(tableStart, footerEnd).trim()}\n`;
    const facts = parseOrderPdfFactsFromText(text);
    const expected = {
      orderNumber,
      trackingNumbers: [trackingNumber],
      products: facts.items.map((item) => ({
        sequence: item.sourceRowIndex,
        rawSku: item.rawSku ?? null,
        normalizedSku: item.normalizedSku ?? null,
        quantity: item.quantity,
        unitPrice: item.unitPriceRmb,
        discount: item.allocatedDiscountRmb,
        amount: item.lineSubtotalRmb,
      })),
      productCount: facts.coverage?.parsedProductCount ?? facts.items.length,
      quantitySum: facts.coverage?.parsedQuantitySum ?? facts.totalQuantity,
      declaredTotal: facts.coverage?.declaredQuantityTotal ?? null,
      completeness: facts.coverage?.status ?? 'unsupported',
    };
    fs.writeFileSync(path.join(output, `copy-${copy}.txt`), text, 'utf8');
    fs.writeFileSync(path.join(output, `copy-${copy}.expected.json`), `${JSON.stringify(expected, null, 2)}\n`, 'utf8');
  }
}

void main();
