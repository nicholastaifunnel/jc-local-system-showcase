import { describe, expect, it } from 'vitest';
import {
  computeSelectMenuPosition,
  getEnabledOptionIndexes,
  moveActiveOptionIndex,
  type JcSelectOption,
} from '@/lib/jc-select';

const options: JcSelectOption[] = [
  { value: 'a', label: 'A' },
  { value: 'b', label: 'B', disabled: true },
  { value: 'c', label: 'C' },
  { value: 'd', label: 'D' },
];

describe('jc-select helpers', () => {
  it('skips disabled options when moving', () => {
    expect(getEnabledOptionIndexes(options)).toEqual([0, 2, 3]);
    expect(moveActiveOptionIndex(options, 0, 1)).toBe(2);
    expect(moveActiveOptionIndex(options, 2, -1)).toBe(0);
    expect(moveActiveOptionIndex(options, -1, 1)).toBe(0);
    expect(moveActiveOptionIndex(options, options.length, -1)).toBe(3);
  });

  it('opens downward when space below is enough', () => {
    const pos = computeSelectMenuPosition(
      { top: 100, left: 40, bottom: 144, width: 220, height: 44 },
      200,
      { width: 1366, height: 768 },
    );
    expect(pos.placement).toBe('bottom');
    expect(pos.top).toBeGreaterThan(144);
    expect(pos.width).toBeGreaterThanOrEqual(220);
    expect(pos.left + pos.width).toBeLessThanOrEqual(1366);
  });

  it('opens upward when space below is tight', () => {
    const pos = computeSelectMenuPosition(
      { top: 700, left: 40, bottom: 744, width: 220, height: 44 },
      280,
      { width: 1366, height: 768 },
    );
    expect(pos.placement).toBe('top');
    expect(pos.top).toBeLessThan(700);
  });

  it('keeps menu inside the viewport horizontally', () => {
    const pos = computeSelectMenuPosition(
      { top: 100, left: 1300, bottom: 144, width: 260, height: 44 },
      180,
      { width: 1366, height: 768 },
    );
    expect(pos.left).toBeGreaterThanOrEqual(8);
    expect(pos.left + pos.width).toBeLessThanOrEqual(1366 - 8);
  });
});
