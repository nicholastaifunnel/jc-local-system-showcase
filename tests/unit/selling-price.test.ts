import { describe, expect, it } from 'vitest';
import {
  assertSellingPricePayload,
  formatSellingPriceDisplay,
  isMissingSellingPrice,
  parseSellingPriceInput,
} from '@/lib/selling-price';

describe('selling price validator', () => {
  it('treats null as missing and 0 as filled', () => {
    expect(isMissingSellingPrice(null)).toBe(true);
    expect(isMissingSellingPrice(undefined)).toBe(true);
    expect(isMissingSellingPrice(0)).toBe(false);
    expect(isMissingSellingPrice(3.9)).toBe(false);
  });

  it('formats display for filled and missing values', () => {
    expect(formatSellingPriceDisplay(null)).toBe('未填写');
    expect(formatSellingPriceDisplay(0)).toBe('RM0.00');
    expect(formatSellingPriceDisplay(3.9)).toBe('RM3.90');
  });

  it('parses empty as clear and rounds money', () => {
    expect(parseSellingPriceInput('')).toEqual({ ok: true, value: null });
    expect(parseSellingPriceInput('  ')).toEqual({ ok: true, value: null });
    expect(parseSellingPriceInput('3.901')).toEqual({ ok: true, value: 3.9 });
    expect(parseSellingPriceInput('0')).toEqual({ ok: true, value: 0 });
  });

  it('rejects invalid and negative values', () => {
    expect(parseSellingPriceInput('abc').ok).toBe(false);
    expect(parseSellingPriceInput('-1').ok).toBe(false);
    expect(assertSellingPricePayload(-0.01).ok).toBe(false);
    expect(assertSellingPricePayload(null)).toEqual({ ok: true, value: null });
    expect(assertSellingPricePayload(1.234)).toEqual({ ok: true, value: 1.23 });
  });
});
