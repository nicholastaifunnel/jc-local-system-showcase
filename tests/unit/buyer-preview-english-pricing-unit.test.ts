import { describe, expect, it } from 'vitest';
import { parseOrderPdfFactsFromText } from '@/lib/pdf-parser-core';
import { FIXTURE_BUYER_PREVIEW_ENGLISH_PRICING_UNIT } from '../fixtures/buyer-preview-english-pricing-unit-text';

describe('buyer preview English pricing units', () => {
  it('parses the two Copy (203) rows with uppercase PCS and completes coverage', () => {
    const facts = parseOrderPdfFactsFromText(FIXTURE_BUYER_PREVIEW_ENGLISH_PRICING_UNIT);

    expect(facts.orderNo).toBe('5121261540242006438');
    expect(facts.items).toHaveLength(2);
    expect(facts.items.map((item) => item.sourceRowIndex)).toEqual([1, 2]);
    expect(facts.items.map((item) => item.quantity)).toEqual([20, 20]);
    expect(facts.items.map((item) => item.unitPriceRmb)).toEqual([2.58, 2.3]);
    expect(facts.items.map((item) => item.allocatedDiscountRmb)).toEqual([0.53, 0.47]);
    expect(facts.items.map((item) => item.lineSubtotalRmb)).toEqual([51.07, 45.53]);
    expect(facts.coverage).toMatchObject({
      status: 'complete',
      parsedProductCount: 2,
      parsedQuantitySum: 40,
      declaredQuantityTotal: 40,
    });
    expect(facts.coverage?.unparsedCandidateRows).toHaveLength(0);
  });

  it('parses lowercase English pricing units', () => {
    const facts = parseOrderPdfFactsFromText(
      FIXTURE_BUYER_PREVIEW_ENGLISH_PRICING_UNIT.replaceAll('元/PCS', '元/pcs'),
    );

    expect(facts.items.map((item) => item.unitPriceRmb)).toEqual([2.58, 2.3]);
    expect(facts.coverage?.status).toBe('complete');
  });

  it('continues to parse Chinese pricing units', () => {
    const facts = parseOrderPdfFactsFromText(
      FIXTURE_BUYER_PREVIEW_ENGLISH_PRICING_UNIT.replaceAll('元/PCS', '元/个'),
    );

    expect(facts.items).toHaveLength(2);
    expect(facts.coverage?.status).toBe('complete');
  });

  it('does not swallow an overlong pricing-unit token', () => {
    const facts = parseOrderPdfFactsFromText(
      FIXTURE_BUYER_PREVIEW_ENGLISH_PRICING_UNIT.replaceAll('元/PCS', '元/TOOLONGUNIT13'),
    );

    expect(facts.items).toHaveLength(0);
    expect(facts.coverage).toMatchObject({ status: 'incomplete' });
    expect(facts.coverage?.unparsedCandidateRows).toHaveLength(2);
  });
});
