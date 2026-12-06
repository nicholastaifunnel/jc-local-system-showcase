import { describe, expect, it } from 'vitest';
import { PARSER_VERSION } from '@/lib/import-parser-version';
import { isDocumentCompleteForFormalWrite, parsePdfDocument } from '@/lib/pdf-parser';
import { parseOrderPdfFactsFromText } from '@/lib/pdf-parser-core';

// Synthetic order facts only: 21 rows / 458 units followed by 6 rows / 120 units.
const TABLE_HEADER = '序号 货号 货品名称 规格 数量 单价 优惠(元) 金额(元)';
const ORDER_HEADER = `交易订单号:5129000000000000536
下单时间:2026-01-01 10:00:00
物流公司:测试快递
运单编号:TEST536001
物流编号:LPTEST536001
${TABLE_HEADER}`;
const PAGE_BREAK = '\nhttps://air.1688.com/example 2/3\n-- 2 of 3 --\n';
const FOOTER = '\n货品合计:578.00 元\n货品总量:578';
const ROWS = Array.from({ length: 27 }, (_, index) => {
  const sequence = index + 1;
  const quantity = sequence === 1 ? 58 : 20;
  return `${sequence} TEST-${sequence}
示例商品名称${sequence}
颜色:示例款${sequence}
${quantity} 1.00 元/个 0.00 ${quantity}.00`;
});
const SINGLE_PAGE_TEXT = `${ORDER_HEADER}\n${ROWS.join('\n')}${FOOTER}`;

function paginatedText(repeatedHeader: boolean, nextSequence = 22): string {
  const split = nextSequence - 1;
  return `${ORDER_HEADER}\n${ROWS.slice(0, split).join('\n')}${PAGE_BREAK}${
    repeatedHeader ? `${TABLE_HEADER}\n` : ''
  }${ROWS.slice(split).join('\n')}${FOOTER}`;
}

describe('buyer-preview pagination beyond sequence 20', () => {
  it.each([21, 22, 27])('accepts a repeated table header before sequence %i', (sequence) => {
    const facts = parseOrderPdfFactsFromText(paginatedText(true, sequence));
    const singlePage = parseOrderPdfFactsFromText(SINGLE_PAGE_TEXT);

    expect(facts.items).toEqual(singlePage.items);
    expect(facts.coverage).toEqual(singlePage.coverage);
    expect(facts.coverage).toMatchObject({
      status: 'complete',
      parsedProductCount: 27,
      parsedQuantitySum: 578,
      declaredQuantityTotal: 578,
      sequences: Array.from({ length: 27 }, (_, index) => index + 1),
      duplicateSequences: [],
      unparsedCandidateRows: [],
    });
  });

  it('accepts a headerless page continuation starting at sequence 22', () => {
    const facts = parseOrderPdfFactsFromText(paginatedText(false));
    expect(facts.items).toEqual(parseOrderPdfFactsFromText(SINGLE_PAGE_TEXT).items);
    expect(facts.coverage?.status).toBe('complete');
  });

  it('handles three physical pages with rows 1–6, 7–21 and 22–27', () => {
    const text = `${ORDER_HEADER}\n${ROWS.slice(0, 6).join('\n')}${PAGE_BREAK}${TABLE_HEADER}\n${
      ROWS.slice(6, 21).join('\n')
    }${PAGE_BREAK}${TABLE_HEADER}\n${ROWS.slice(21).join('\n')}${FOOTER}`;
    const parsed = parsePdfDocument(text);

    expect(parsed.parserVersion).toBe(PARSER_VERSION);
    expect(parsed.parseStatus).toBe('success');
    expect(parsed.orders).toHaveLength(1);
    expect(parsed.orders[0].items).toHaveLength(27);
    expect(parsed.orders[0].items.map((item) => item.pdfItemIndex)).toEqual(
      Array.from({ length: 27 }, (_, index) => index + 1),
    );
    expect(isDocumentCompleteForFormalWrite(parsed)).toBe(true);
  });

  it('retains a name/spec block split across a headerless page boundary', () => {
    const text = SINGLE_PAGE_TEXT.replace('颜色:示例款22', `${PAGE_BREAK}颜色:示例款22`);
    const facts = parseOrderPdfFactsFromText(text);
    expect(facts.items).toEqual(parseOrderPdfFactsFromText(SINGLE_PAGE_TEXT).items);
    expect(facts.coverage?.status).toBe('complete');
  });

  it('parses an independently supplied continuation table with high initial sequence', () => {
    const text = `${TABLE_HEADER}\n${ROWS.slice(21).join('\n')}\n货品总量:120`;
    const facts = parseOrderPdfFactsFromText(text);
    expect(facts.items.map((item) => item.sourceRowIndex)).toEqual([22, 23, 24, 25, 26, 27]);
    expect(facts.totalQuantity).toBe(120);
    expect(facts.coverage?.unparsedCandidateRows).toEqual([]);
  });

  it('keeps high numeric-leading spec content from becoming a false row', () => {
    const text = paginatedText(true).replace('颜色:示例款22', '颜色:示例款22\n90 猫爪规格片段');
    const facts = parseOrderPdfFactsFromText(text);
    expect(facts.items).toHaveLength(27);
    expect(`${facts.items[21].originalName} ${facts.items[21].spec}`).toContain('90 猫爪规格片段');
    expect(facts.items.some((item) => item.sourceRowIndex === 90)).toBe(false);
    expect(facts.coverage?.status).toBe('complete');
  });

  it('preserves logical logistics sections when a new shipment starts at sequence 22', () => {
    const text = paginatedText(true).replace(
      `${PAGE_BREAK}${TABLE_HEADER}`,
      `${PAGE_BREAK}物流公司:第二测试快递\n运单编号:TEST536002\n物流编号:LPTEST536002\n${TABLE_HEADER}`,
    );
    const facts = parseOrderPdfFactsFromText(text);
    expect(facts.shipmentBlocks).toHaveLength(2);
    expect(facts.items.slice(0, 21).every((item) => item.shipmentBlockIndex === 0)).toBe(true);
    expect(facts.items.slice(21).map((item) => item.shipmentBlockIndex)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(facts.items.slice(21).every((item) => item.sectionWaybill === 'TEST536002')).toBe(true);
    expect(facts.coverage?.status).toBe('complete');
  });

  it('deduplicates an identical high-sequence render copy at a page boundary', () => {
    const text = paginatedText(true, 23).replace(`${PAGE_BREAK}${TABLE_HEADER}`, `${PAGE_BREAK}${TABLE_HEADER}\n${ROWS[21]}`);
    const facts = parseOrderPdfFactsFromText(text);
    expect(facts.items).toHaveLength(27);
    expect(facts.coverage?.duplicateSequences).toEqual([]);
    expect(facts.coverage?.status).toBe('complete');
  });

  it('keeps conflicting duplicate high-sequence rows blocked by the formal gate', () => {
    const conflict = ROWS[21].replace('示例商品名称22', '冲突商品名称22');
    const text = paginatedText(true, 23).replace(`${PAGE_BREAK}${TABLE_HEADER}`, `${PAGE_BREAK}${TABLE_HEADER}\n${conflict}`);
    const parsed = parsePdfDocument(text);
    expect(parsed.orders[0].coverage?.duplicateSequences).toEqual([22]);
    expect(parsed.orders[0].coverage?.status).toBe('incomplete');
    expect(isDocumentCompleteForFormalWrite(parsed)).toBe(false);
  });

  it('retains a malformed first high-sequence row as a blocking diagnostic', () => {
    const text = paginatedText(true).replace(ROWS[21], '22 TEST-22\n示例损坏商品\n颜色:缺数量价格');
    const parsed = parsePdfDocument(text);
    expect(parsed.orders[0].coverage?.unparsedCandidateRows).toEqual([
      expect.objectContaining({ sequence: 22, reason: 'tail_parse_failed' }),
    ]);
    expect(parsed.orders[0].coverage?.status).toBe('incomplete');
    expect(isDocumentCompleteForFormalWrite(parsed)).toBe(false);
  });

  it('does not invent a product name from a high sequence and a quantity tail alone', () => {
    const text = `${ORDER_HEADER}\n22\n20 1.00 元/个 0.00 20.00\n货品总量:20`;
    const parsed = parsePdfDocument(text);
    expect(parsed.orders[0].items).toEqual([]);
    expect(parsed.orders[0].coverage?.unparsedCandidateRows).toEqual([
      expect.objectContaining({ sequence: 22, reason: 'missing_product_name' }),
    ]);
    expect(isDocumentCompleteForFormalWrite(parsed)).toBe(false);
  });

  it('stops at a document footer and ignores following numeric-looking messages', () => {
    const facts = parseOrderPdfFactsFromText(`${paginatedText(true)}\n买家留言\n28 TEST-28\n留言内容\n20 1.00 元/个 0.00 20.00`);
    expect(facts.items).toHaveLength(27);
    expect(facts.coverage?.status).toBe('complete');
  });

  it('requires a table header before recognizing high-sequence rows', () => {
    const facts = parseOrderPdfFactsFromText(`${ROWS.slice(21).join('\n')}\n货品总量:120`);
    expect(facts.items).toEqual([]);
    expect(facts.coverage?.status).toBe('unsupported');
  });

  it('keeps a declared quantity mismatch blocked after parsing every page', () => {
    const parsed = parsePdfDocument(paginatedText(true).replace('货品总量:578', '货品总量:579'));
    expect(parsed.orders[0].items).toHaveLength(27);
    expect(parsed.orders[0].coverage?.status).toBe('incomplete');
    expect(isDocumentCompleteForFormalWrite(parsed)).toBe(false);
  });
});
