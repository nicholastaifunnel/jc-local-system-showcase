import { describe, expect, it } from 'vitest';
import {
  advanceAfterSavedCode,
  applySuggestedCodeToRecord,
  buildReceivingSavePayload,
  countReceivingByStatus,
  filterReceivingItems,
  formatShipmentLabel,
  formatShipmentOptionLabel,
  getReceivingBundleSelectionIssue,
  matchesReceivingQuantity,
  matchesReceivingSearch,
  matchesReceivingStatus,
  parseReceivedQuantityInput,
  reconcileReceivingEditsAfterAction,
} from '@/lib/receiving-ui';

describe('received quantity input validation', () => {
  it('accepts zero, decimals, and over-receiving values', () => {
    expect(parseReceivedQuantityInput('0')).toBe(0);
    expect(parseReceivedQuantityInput('0.5')).toBe(0.5);
    expect(parseReceivedQuantityInput('25')).toBe(25);
  });

  it('rejects blank, negative, non-finite, and partially numeric input', () => {
    for (const value of ['', '  ', '-1', '-0.5', 'NaN', 'Infinity', '1e309', '12件']) {
      expect(parseReceivedQuantityInput(value)).toBeNull();
    }
  });
});

describe('receiving save payload', () => {
  it('saves and confirms directly without a cost-allocation mode', () => {
    expect(buildReceivingSavePayload('7001', 18, false)).toEqual({
      productCode: '7001', receivedQuantity: 18, status: 'draft',
    });
    expect(buildReceivingSavePayload('7001', 25, true)).toEqual({
      productCode: '7001', receivedQuantity: 25, status: 'confirmed',
    });
    expect(buildReceivingSavePayload('7001', 18, false)).not.toHaveProperty('quantityMode');
  });
});

const sampleItems = [
  {
    id: 1,
    defaultQuantity: 20,
    receivedQuantity: 20,
    productCode: '8898',
    status: 'confirmed',
    shortName: '卫生巾收纳包',
    originalName: '收纳包大号',
    originalColor: '挽手星',
    originalSpec: '1个',
    primaryTracking: '77341234567046',
    trackingValues: ['77341234567046', 'LP001'],
  },
  {
    id: 2,
    defaultQuantity: 20,
    receivedQuantity: 20,
    productCode: null,
    status: 'draft',
    shortName: '便携水杯',
    originalName: '水杯保温',
    originalColor: '蓝色',
    originalSpec: '500ml',
    primaryTracking: '99887766554433',
    trackingValues: ['99887766554433'],
  },
  {
    id: 3,
    defaultQuantity: 10,
    receivedQuantity: 10,
    productCode: null,
    status: 'draft',
    shortName: '收纳袋',
    originalName: '收纳袋套装',
    originalColor: null,
    originalSpec: null,
    primaryTracking: null,
    trackingValues: [],
  },
];

describe('receiving status filter', () => {
  it('matches pending and confirmed correctly', () => {
    expect(matchesReceivingStatus(sampleItems[0], 'pending')).toBe(false);
    expect(matchesReceivingStatus(sampleItems[1], 'pending')).toBe(true);
    expect(matchesReceivingStatus(sampleItems[0], 'confirmed')).toBe(true);
    expect(matchesReceivingStatus(sampleItems[1], 'all')).toBe(true);
  });

  it('counts status buckets', () => {
    expect(countReceivingByStatus(sampleItems)).toEqual({
      pending: 2,
      confirmed: 1,
      all: 3,
      hidden: 0,
    });
  });

  it('moves one confirmed item back to pending without changing the total', () => {
    const items = Array.from({ length: 180 }, (_, index) => ({
      ...sampleItems[index === 0 ? 1 : 0],
      id: index + 1,
      status: index === 0 ? 'draft' : 'confirmed',
    }));
    expect(countReceivingByStatus(items)).toEqual({ pending: 1, confirmed: 179, all: 180, hidden: 0 });

    const reopened = items.map((item) =>
      item.id === 2 ? { ...item, status: 'draft' } : item,
    );
    expect(countReceivingByStatus(reopened)).toEqual({ pending: 2, confirmed: 178, all: 180, hidden: 0 });
  });

  it('keeps manually hidden rows out of normal tabs and in the hidden tab', () => {
    const hiddenDraft = { ...sampleItems[1], isManuallyHidden: true };
    const hiddenConfirmed = { ...sampleItems[0], id: 4, isManuallyHidden: true };
    const items = [sampleItems[0], sampleItems[2], hiddenDraft, hiddenConfirmed];

    expect(countReceivingByStatus(items)).toEqual({ pending: 1, confirmed: 1, all: 2, hidden: 2 });
    expect(filterReceivingItems(items, { quantity: '', search: '', status: 'pending' }).map((item) => item.id)).toEqual([3]);
    expect(filterReceivingItems(items, { quantity: '', search: '', status: 'confirmed' }).map((item) => item.id)).toEqual([1]);
    expect(filterReceivingItems(items, { quantity: '', search: '', status: 'all' }).map((item) => item.id)).toEqual([1, 3]);
    expect(filterReceivingItems(items, { quantity: '', search: '', status: 'hidden' }).map((item) => item.id)).toEqual([2, 4]);
  });

  it('applies search and quantity filters inside the hidden tab', () => {
    const items = sampleItems.map((item, index) => ({ ...item, isManuallyHidden: index > 0 }));
    expect(filterReceivingItems(items, { quantity: '20', search: '水杯', status: 'hidden' }).map((item) => item.id)).toEqual([2]);
  });

  it('defaults pending filter to non-confirmed rows only', () => {
    const pending = filterReceivingItems(sampleItems, { quantity: '', search: '', status: 'pending' });
    expect(pending).toHaveLength(2);
    expect(pending.every((i) => i.status !== 'confirmed')).toBe(true);
  });

  it('combines status with quantity and search filters', () => {
    const filtered = filterReceivingItems(sampleItems, {
      quantity: '20',
      search: '水杯',
      status: 'pending',
    });
    expect(filtered).toHaveLength(1);
    expect(filtered[0].id).toBe(2);
  });
});

describe('receiving bundle selection protection', () => {
  it('accepts only complete selections of at least two visible drafts', () => {
    expect(getReceivingBundleSelectionIssue([
      { status: 'draft', isManuallyHidden: false },
      { status: 'draft', isManuallyHidden: false },
    ], 2)).toBeNull();
    expect(getReceivingBundleSelectionIssue([{ status: 'draft' }], 1)).toContain('至少选择两件');
  });

  it('rejects mixed, confirmed, hidden, or stale selections without taking a subset', () => {
    expect(getReceivingBundleSelectionIssue([
      { status: 'draft' },
      { status: 'confirmed' },
    ], 2)).toContain('已点货');
    expect(getReceivingBundleSelectionIssue([
      { status: 'draft' },
      { status: 'draft', isManuallyHidden: true },
    ], 2)).toContain('已隐藏');
    expect(getReceivingBundleSelectionIssue([{ status: 'confirmed' }], 1)).toContain('已点货');
    expect(getReceivingBundleSelectionIssue([{ status: 'draft', isManuallyHidden: true }], 1)).toContain('已隐藏');
    expect(getReceivingBundleSelectionIssue([{ status: 'draft' }], 2)).toContain('不在当前列表');
  });
});

describe('receiving filters', () => {
  it('filters by exact quantity using received or default quantity', () => {
    expect(matchesReceivingQuantity(sampleItems[0], '20')).toBe(true);
    expect(matchesReceivingQuantity(sampleItems[2], '20')).toBe(false);
    expect(filterReceivingItems(sampleItems, { quantity: '20', search: '', status: 'all' })).toHaveLength(2);
  });

  it('searches short name, original name, color, spec, code, and tracking', () => {
    expect(matchesReceivingSearch(sampleItems[0], '收纳包')).toBe(true);
    expect(matchesReceivingSearch(sampleItems[0], '大号')).toBe(true);
    expect(matchesReceivingSearch(sampleItems[0], '挽手星')).toBe(true);
    expect(matchesReceivingSearch(sampleItems[0], '8898')).toBe(true);
    expect(matchesReceivingSearch(sampleItems[0], '77341234567046')).toBe(true);
    expect(matchesReceivingSearch(sampleItems[1], '99887766554433')).toBe(true);
  });

  it('searches live-name suffixes and their composed display names', () => {
    const item = {
      ...sampleItems[0],
      liveNameSuffix: '200页',
      displayLiveName: '卫生巾收纳包（200页）',
    };
    expect(matchesReceivingSearch(item, '200页')).toBe(true);
    expect(matchesReceivingSearch(item, '收纳包（200页）')).toBe(true);
  });

  it('clears filters by showing all items', () => {
    const filtered = filterReceivingItems(sampleItems, {
      quantity: '20',
      search: '收纳包',
      status: 'all',
    });
    expect(filtered).toHaveLength(1);
    expect(filterReceivingItems(sampleItems, { quantity: '', search: '', status: 'all' })).toHaveLength(3);
  });
});

describe('receiving code helpers', () => {
  it('advances after saved code and skips used values', () => {
    expect(advanceAfterSavedCode('8898', ['8898'])).toBe('8899');
    expect(advanceAfterSavedCode('8898', ['8898', '8899'])).toBe('8900');
    expect(advanceAfterSavedCode('12000', ['8898', '12000'])).toBe('12001');
    expect(advanceAfterSavedCode('00123', ['00123'])).toBe('00124');
    expect(advanceAfterSavedCode('A00123', ['A00123'])).toBe('A00124');
    expect(advanceAfterSavedCode('ABC', ['ABC'])).toBeNull();
  });

  it('formats shipment labels and completed option suffix', () => {
    expect(formatShipmentLabel('60978115', '第一批')).toBe('60978115｜第一批');
    expect(formatShipmentOptionLabel('60979853', '第二批', 'completed')).toBe('60979853｜第二批｜已完成');
    expect(formatShipmentOptionLabel('60979853', '第二批', 'in_progress')).toBe('60979853｜第二批');
  });
});

describe('reconcileReceivingEditsAfterAction', () => {
  it('refreshes only the saved record and preserves every other draft edit', () => {
    const previous = {
      1: { productCode: '', receivedQuantity: '20' },
      2: { productCode: 'UNSAVED-2', receivedQuantity: '19' },
      3: { productCode: '5551', receivedQuantity: '10' },
    };
    const refreshed = [
      { id: 1, productCode: null, receivedQuantity: 20 },
      { id: 2, productCode: null, receivedQuantity: 20 },
      { id: 3, productCode: '5551', receivedQuantity: 10 },
    ];

    const next = reconcileReceivingEditsAfterAction(previous, refreshed, 3);

    expect(next[1]).toBe(previous[1]);
    expect(next[2]).toBe(previous[2]);
    expect(next[3]).toEqual({ productCode: '5551', receivedQuantity: '10' });
    expect(next[3]).not.toBe(previous[3]);
  });

  it('does not create a suggested code or next-record focus target', () => {
    const previous = {
      1: { productCode: '', receivedQuantity: '20' },
      2: { productCode: '', receivedQuantity: '20' },
      3: { productCode: '5551', receivedQuantity: '10' },
    };
    const refreshedAfterConfirm = [
      { id: 1, productCode: null, receivedQuantity: 20 },
      { id: 2, productCode: null, receivedQuantity: 20 },
    ];

    const next = reconcileReceivingEditsAfterAction(previous, refreshedAfterConfirm, 3);

    expect(next).toEqual({
      1: previous[1],
      2: previous[2],
    });
    expect(Object.values(next).some((edit) => edit.productCode === '5552')).toBe(false);
    expect(next[3]).toBeUndefined();
  });
});

describe('applySuggestedCodeToRecord', () => {
  it('updates only the target receiving record id', () => {
    const edits = {
      1: { productCode: '', receivedQuantity: '1' },
      2: { productCode: '', receivedQuantity: '2' },
      3: { productCode: '', receivedQuantity: '3' },
    };
    const row1 = edits[1];
    const row2 = edits[2];
    const next = applySuggestedCodeToRecord(edits, 3, '5548');

    expect(next[3].productCode).toBe('5548');
    expect(next[1].productCode).toBe('');
    expect(next[2].productCode).toBe('');
    expect(next[1]).toBe(row1);
    expect(next[2]).toBe(row2);
    expect(next).not.toBe(edits);
    expect(edits[3].productCode).toBe('');
  });

  it('fails closed when target id is missing', () => {
    const edits = {
      1: { productCode: '', receivedQuantity: '1' },
    };
    const next = applySuggestedCodeToRecord(edits, 99, '5548');
    expect(next).toBe(edits);
    expect(next[99]).toBeUndefined();
  });

  it('replaces an existing draft code on the same id without touching others', () => {
    const edits = {
      1: { productCode: '1000', receivedQuantity: '1' },
      2: { productCode: '2000', receivedQuantity: '2' },
    };
    const next = applySuggestedCodeToRecord(edits, 2, '5548');
    expect(next[2].productCode).toBe('5548');
    expect(next[1].productCode).toBe('1000');
  });

  it('ignores blank suggested codes', () => {
    const edits = {
      1: { productCode: '1000', receivedQuantity: '1' },
    };
    expect(applySuggestedCodeToRecord(edits, 1, '   ')).toBe(edits);
  });
});
