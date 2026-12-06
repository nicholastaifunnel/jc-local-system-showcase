import { describe, expect, it } from 'vitest';
import {
  formatConfirmedProductCodeSummary,
  shouldShowConfirmedProductCodeSummary,
} from '@/lib/product-code-display';

describe('product code display helpers', () => {
  it('shows summary only for confirmed non-empty codes', () => {
    expect(shouldShowConfirmedProductCodeSummary('confirmed', '1154')).toBe(true);
    expect(shouldShowConfirmedProductCodeSummary('confirmed', ' 1154 ')).toBe(true);
    expect(shouldShowConfirmedProductCodeSummary('draft', '1154')).toBe(false);
    expect(shouldShowConfirmedProductCodeSummary('confirmed', '')).toBe(false);
    expect(shouldShowConfirmedProductCodeSummary('confirmed', null)).toBe(false);
    expect(shouldShowConfirmedProductCodeSummary(null, '1154')).toBe(false);
  });

  it('formats trimmed code values', () => {
    expect(formatConfirmedProductCodeSummary(' 1154 ')).toBe('1154');
    expect(formatConfirmedProductCodeSummary(null)).toBe('');
  });
});
