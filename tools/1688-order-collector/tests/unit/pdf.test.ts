import { describe, expect, it } from 'vitest';
import { normalizedPdfMatchText } from '../../src/pdf.js';

describe('PDF text matching', () => {
  it('ignores print-layout line breaks inside a complete product title', () => {
    expect(normalizedPdfMatchText('网红拼豆手工\n益智 DIY 惊喜')).toBe(
      normalizedPdfMatchText('网红拼豆手工益智DIY惊喜')
    );
  });

  it('normalizes full-width compatibility characters without dropping content', () => {
    expect(normalizedPdfMatchText('ＡＢＣ １２３')).toBe('ABC123');
  });

  it('normalizes the Skia PDF radical glyph used for the simplified page character', () => {
    expect(normalizedPdfMatchText('分⻚测试')).toBe('分页测试');
  });
});
