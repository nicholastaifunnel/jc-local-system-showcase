import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parsePdfDocument } from '@/lib/pdf-parser';
import { parseOrderPdfFactsFromText } from '@/lib/pdf-parser-core';

const fixturePath = path.join(
  process.cwd(),
  'tests',
  'fixtures',
  'system-order-84-readonly-pdf-text.txt',
);

describe('system order 84 PDF read-only diagnostic', () => {
  it('normalizes the split SKU attribute and reports seven real product rows', () => {
    // Committed text-layer evidence is parsed in memory only: no Retry, import,
    // order allocation, database, image, JC Import, Sheets, or Hotsnet calls.
    const text = fs.readFileSync(fixturePath, 'utf8');
    const facts = parseOrderPdfFactsFromText(text);
    const document = parsePdfDocument(text);

    expect(facts.orderNo).toBe('5126979961859106821');
    expect(document.parserVersion).toBe('deterministic-parser-v13');
    expect(document.orders).toHaveLength(1);
    expect(document.orders[0].items).toHaveLength(7);
    expect(facts.items.map((item) => item.sourceRowIndex)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(facts.items.map((item) => item.quantity)).toEqual([20, 20, 20, 48, 48, 20, 20]);
    expect(facts.totalQuantity).toBe(196);
    expect(facts.items[3]).toMatchObject({
      sourceRowIndex: 4,
      rawSku: 'TH-2027',
      originalName: 'NO-2027卡皮巴拉自动铅笔按动铅笔套装卡通活动铅笔学生文具批发',
      quantity: 48,
    });
    expect(facts.items[3].spec.replace(/\s/g, '')).toContain(
      '颜色:TH-2027卡皮巴拉0.7自动铅笔套装【单卡价】',
    );
    expect(facts.coverage).toMatchObject({
      status: 'complete',
      parsedProductCount: 7,
      parsedQuantitySum: 196,
      declaredQuantityTotal: 196,
      sequences: [1, 2, 3, 4, 5, 6, 7],
      duplicateSequences: [],
      unparsedCandidateRows: [],
    });
    expect(facts.orderWarnings).not.toContain('duplicate_sequence:7');
    expect(facts.orderWarnings).not.toContain('unparsed_candidate_rows:1');
    expect(facts.orderWarnings).not.toContain('coverage_incomplete:7:196:196');
  });
});
