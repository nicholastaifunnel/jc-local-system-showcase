import { describe, expect, it } from 'vitest';
import { normalizeTracking, normalizeOrderNo } from '@/lib/tracking';

describe('TC15: tracking preserves leading zeros', () => {
  it('keeps leading zeros in numeric tracking', () => {
    expect(normalizeTracking('0773400000001')).toBe('0773400000001');
    expect(normalizeTracking(' 00789 ')).toBe('00789');
  });
});

describe('TC16: tracking preserves underscores and suffixes', () => {
  it('keeps underscore suffix intact', () => {
    expect(normalizeTracking('500272683560_1')).toBe('500272683560_1');
  });

  it('uppercases ASCII letters without stripping hyphens', () => {
    expect(normalizeTracking('yt7629077256503')).toBe('YT7629077256503');
    expect(normalizeTracking('LP-00821903189551')).toBe('LP-00821903189551');
  });
});

describe('tracking normalization rules', () => {
  it('NFKC trims and removes internal whitespace', () => {
    expect(normalizeTracking('  JT 3166698782351  ')).toBe('JT3166698782351');
  });

  it('normalizeOrderNo trims without uppercasing', () => {
    expect(normalizeOrderNo(' 5119943040534006438 ')).toBe('5119943040534006438');
  });
});
