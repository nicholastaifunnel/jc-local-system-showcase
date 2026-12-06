import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { parseOrderPdfFactsFromText } from '@/lib/pdf-parser-core';

interface ExpectedFixture {
  orderNumber: string;
  trackingNumbers: string[];
  products: Array<{
    sequence: number;
    rawSku: string | null;
    normalizedSku: string | null;
    quantity: number;
    unitPrice: number;
    discount: number;
    amount: number;
  }>;
  productCount: number;
  quantitySum: number;
  declaredTotal: number;
  completeness: 'complete' | 'incomplete' | 'unsupported';
}

const corpusDir = path.join(process.cwd(), 'tests', 'fixtures', '1688-buyer-preview-corpus');
const copies = ['23', '25', '27', '29', '31', '33', '80', '145', '161', '183', '210', '211'];

describe('redacted real 1688 buyer-preview PDF text-layer corpus', () => {
  for (const copy of copies) {
    it(`parses Copy (${copy}) from its committed text-layer fixture`, () => {
      const text = fs.readFileSync(path.join(corpusDir, `copy-${copy}.txt`), 'utf8');
      const expected = JSON.parse(
        fs.readFileSync(path.join(corpusDir, `copy-${copy}.expected.json`), 'utf8'),
      ) as ExpectedFixture;
      const facts = parseOrderPdfFactsFromText(text);

      expect(facts.orderNo).toBe(expected.orderNumber);
      expect(facts.waybillNumbers).toEqual(expected.trackingNumbers);
      expect(facts.items.map((item) => ({
        sequence: item.sourceRowIndex,
        rawSku: item.rawSku ?? null,
        normalizedSku: item.normalizedSku ?? null,
        quantity: item.quantity,
        unitPrice: item.unitPriceRmb,
        discount: item.allocatedDiscountRmb,
        amount: item.lineSubtotalRmb,
      }))).toEqual(expected.products);
      expect(facts.coverage).toMatchObject({
        status: expected.completeness,
        parsedProductCount: expected.productCount,
        parsedQuantitySum: expected.quantitySum,
        declaredQuantityTotal: expected.declaredTotal,
      });
    });
  }
});
