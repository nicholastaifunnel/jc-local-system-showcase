import { describe, expect, it } from 'vitest';
import {
  findDuplicateCodes,
  getNextSuggestedCode,
  parseProductCode,
  suggestNextCode,
} from '@/lib/product-code';

describe('TC25: auto-suggest next product code after confirm', () => {
  it('increments numeric tail after last confirmed code', () => {
    expect(suggestNextCode('11460')).toBe('11461');
    expect(getNextSuggestedCode(1, ['11460'], null)).toBe('11461');
  });
});

describe('TC26: manual jump to 12000 continues from 12001', () => {
  it('uses highest numeric code as base', () => {
    const used = ['11460', '12000'];
    expect(getNextSuggestedCode(1, used, null)).toBe('12001');
  });

  it('prefers higher numeric code over lexicographic order', () => {
    const used = ['8898', '12000'];
    expect(getNextSuggestedCode(1, used, null)).toBe('12001');
  });
});

describe('TC27: preserve zero-padded width 00123 → 00124', () => {
  it('pads to original numeric width', () => {
    expect(suggestNextCode('00123')).toBe('00124');
    expect(parseProductCode('00123')).toEqual({ prefix: '', numeric: '00123', width: 5 });
  });
});

describe('TC28: duplicate codes in same batch are detected', () => {
  it('finds duplicates for export gate', () => {
    const dups = findDuplicateCodes(['11460', '11461', '11460']);
    expect([...dups.keys()]).toEqual(['11460']);
  });
});

describe('TC29: different shipments may reuse same code', () => {
  it('duplicate detection is per-code-list not global', () => {
    const shipmentA = ['11460'];
    const shipmentB = ['11460'];
    expect(findDuplicateCodes(shipmentA).size).toBe(0);
    expect(findDuplicateCodes(shipmentB).size).toBe(0);
  });
});

describe('prefix + numeric codes A00123 → A00124', () => {
  it('increments prefixed numeric tail', () => {
    expect(suggestNextCode('A00123')).toBe('A00124');
  });

  it('skips already used codes in batch', () => {
    expect(getNextSuggestedCode(1, ['11460', '11461'], null)).toBe('11462');
    const used = ['11460', '11461', '11462'];
    expect(getNextSuggestedCode(1, used, null)).toBe('11463');
  });

  it('uses stored suggestion when provided', () => {
    expect(getNextSuggestedCode(1, [], 'A00999')).toBe('A00999');
  });

  it('returns null for non-incrementable codes', () => {
    expect(suggestNextCode('ABC')).toBeNull();
    expect(getNextSuggestedCode(1, ['ABC'], null)).toBeNull();
  });
});
