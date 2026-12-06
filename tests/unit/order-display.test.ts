import { describe, expect, it } from 'vitest';
import {
  formatFullOrderNumber,
  formatMaskedOrderNumber,
  formatOrderNumberLabel,
  uniqueOrderNumbers,
} from '@/lib/order-display';

describe('order-display', () => {
  it('returns full order numbers for receiving labels', () => {
    expect(formatFullOrderNumber('5119943040534006438')).toBe('5119943040534006438');
    expect(formatOrderNumberLabel(['5119943040534006438'])).toBe('5119943040534006438');
    expect(formatOrderNumberLabel(['5119943040534006438'])).not.toContain('*');
  });

  it('keeps masked helper for privacy-sensitive pages', () => {
    expect(formatMaskedOrderNumber('5119943040534006438')).toMatch(/^5119\*+6438$/);
  });

  it('summarizes multi-order bundles and marks manual as none', () => {
    expect(formatOrderNumberLabel([])).toBe('无');
    expect(formatOrderNumberLabel(['111', '222', '333'])).toBe('3个来源订单');
  });

  it('dedupes and skips manual placeholders', () => {
    expect(uniqueOrderNumbers(['5111', '__manual__', '5111', null, '5222'])).toEqual(['5111', '5222']);
  });
});
