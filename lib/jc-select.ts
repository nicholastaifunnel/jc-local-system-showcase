export type JcSelectOption = {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
};

export function getEnabledOptionIndexes(options: JcSelectOption[]): number[] {
  return options.map((opt, index) => (opt.disabled ? -1 : index)).filter((index) => index >= 0);
}

export function moveActiveOptionIndex(
  options: JcSelectOption[],
  currentIndex: number,
  direction: 1 | -1,
): number {
  const enabled = getEnabledOptionIndexes(options);
  if (enabled.length === 0) return -1;
  if (currentIndex < 0) return direction === 1 ? enabled[0] : enabled[enabled.length - 1];

  const pos = enabled.indexOf(currentIndex);
  if (pos < 0) return direction === 1 ? enabled[0] : enabled[enabled.length - 1];

  const nextPos = Math.min(enabled.length - 1, Math.max(0, pos + direction));
  return enabled[nextPos];
}

export function computeSelectMenuPosition(
  trigger: { top: number; left: number; bottom: number; width: number; height: number },
  menuHeight: number,
  viewport: { width: number; height: number },
  gap = 4,
): { top: number; left: number; width: number; maxHeight: number; placement: 'top' | 'bottom' } {
  const width = Math.max(trigger.width, 160);
  const spaceBelow = viewport.height - trigger.bottom - gap;
  const spaceAbove = trigger.top - gap;
  const preferredMax = 300;
  const placeTop = spaceBelow < Math.min(menuHeight, 160) && spaceAbove > spaceBelow;
  const available = placeTop ? spaceAbove : spaceBelow;
  const maxHeight = Math.max(120, Math.min(preferredMax, available));
  let left = trigger.left;
  if (left + width > viewport.width - 8) left = Math.max(8, viewport.width - width - 8);
  if (left < 8) left = 8;

  const top = placeTop
    ? Math.max(8, trigger.top - gap - Math.min(menuHeight, maxHeight))
    : trigger.bottom + gap;

  return {
    top,
    left,
    width,
    maxHeight,
    placement: placeTop ? 'top' : 'bottom',
  };
}
