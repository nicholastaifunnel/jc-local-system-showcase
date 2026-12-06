import { describe, expect, it } from 'vitest';
import {
  buildProductsListContextKey,
  computeRestoreScrollTop,
  isListContextSnapshotFresh,
  LIST_CONTEXT_SNAPSHOT_TTL_MS,
  parseListContextSnapshot,
  pickVisibleAnchorIndex,
  resolveRestoreAnchorId,
} from '@/lib/list-context-restoration';

describe('list context restoration helpers', () => {
  it('builds stable and distinct product pool scope keys', () => {
    const a = buildProductsListContextKey({
      filter: 'pool',
      shipmentId: '',
      workflowFilter: 'in_progress',
      search: 'abc',
    });
    const b = buildProductsListContextKey({
      filter: 'all',
      shipmentId: '',
      workflowFilter: 'in_progress',
      search: 'abc',
    });
    const c = buildProductsListContextKey({
      filter: 'pool',
      shipmentId: '',
      workflowFilter: 'in_progress',
      search: 'xyz',
    });
    expect(a).toBe('tab=pool&shipmentId=&workflow=in_progress&q=abc');
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
  });

  it('computes restore delta from anchor offset', () => {
    expect(
      computeRestoreScrollTop({
        currentScrollTop: 1000,
        currentAnchorTop: 40,
        savedAnchorOffset: 248,
      }),
    ).toBe(792);
  });

  it('resolves target then next then previous neighbors', () => {
    const snapshot = {
      anchorId: 'product:10',
      nextAnchorId: 'product:11',
      previousAnchorId: 'product:9',
    };
    expect(resolveRestoreAnchorId(snapshot, ['product:10', 'product:11'])).toBe('product:10');
    expect(resolveRestoreAnchorId(snapshot, ['product:11', 'product:12'])).toBe('product:11');
    expect(resolveRestoreAnchorId(snapshot, ['product:9'])).toBe('product:9');
    expect(resolveRestoreAnchorId(snapshot, ['product:99'])).toBeNull();
  });

  it('ignores expired and invalid snapshots', () => {
    const now = 1_000_000;
    expect(isListContextSnapshotFresh({ savedAt: now - 1000 }, now)).toBe(true);
    expect(
      isListContextSnapshotFresh({ savedAt: now - LIST_CONTEXT_SNAPSHOT_TTL_MS - 1 }, now),
    ).toBe(false);
    expect(parseListContextSnapshot(null)).toBeNull();
    expect(parseListContextSnapshot('{"version":2}')).toBeNull();
    expect(
      parseListContextSnapshot(
        JSON.stringify({
          version: 1,
          route: '/products',
          contextKey: 'tab=pool&shipmentId=&workflow=in_progress&q=',
          anchorId: 'product:1',
          anchorOffset: 120,
          nextAnchorId: null,
          previousAnchorId: null,
          scrollTop: 800,
          savedAt: now,
        }),
      )?.anchorId,
    ).toBe('product:1');
  });

  it('picks the first product whose bottom is still below the viewport top', () => {
    // First row still intersects viewport (bottom 10 > 0).
    expect(pickVisibleAnchorIndex([-100, 20, 400], [10, 80, 500], 0)).toBe(0);
    // All rows above viewport → last row fallback.
    expect(pickVisibleAnchorIndex([-200, -100], [-150, -20], 0)).toBe(1);
  });
});
