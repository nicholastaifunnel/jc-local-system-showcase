import { describe, expect, it } from 'vitest';
import {
  composeLiveDisplayName,
  LiveNameSuffixValidationError,
  normalizeLiveNameSuffix,
} from '@/lib/live-display-name';

describe('live name suffix normalization', () => {
  it.each([
    ['50个', '50个'],
    [' 50个 ', '50个'],
    ['(50个)', '50个'],
    ['（50个）', '50个'],
    ['   ', ''],
    ['一套(8个)', '一套(8个)'],
  ])('normalizes %s', (input, expected) => {
    expect(normalizeLiveNameSuffix(input)).toBe(expected);
  });

  it.each(['50个\n', '50个\t', `50个${String.fromCharCode(1)}`, '一二三四五六七八九十'.repeat(3)])(
    'rejects unsafe suffix input',
    (input) => expect(() => normalizeLiveNameSuffix(input)).toThrow(LiveNameSuffixValidationError),
  );
});

describe('live display name composition', () => {
  it.each([
    ['卷卷贴', '50个', '卷卷贴（50个）'],
    ['笔记本', '200页', '笔记本（200页）'],
    ['挂件', '8个/套', '挂件（8个/套）'],
    ['卷卷贴', '', '卷卷贴'],
    ['星星人｜卷卷贴（50个）', '50个', '星星人｜卷卷贴（50个）'],
    ['卷卷贴（8个）', '50个', '卷卷贴（8个）（50个）'],
    ['', '50个', ''],
  ])('%s + %s', (base, suffix, expected) => {
    expect(composeLiveDisplayName(base, suffix)).toBe(expected);
  });
});
