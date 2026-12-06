export const LIST_CONTEXT_STORAGE_PREFIX = 'jc:list-context:v1:';
export const LIST_CONTEXT_SNAPSHOT_TTL_MS = 20 * 60 * 1000;

export type ListContextRoute = '/products' | '/receiving' | '/restock';

export interface ListContextSnapshot {
  version: 1;
  route: ListContextRoute;
  contextKey: string;
  anchorId: string | null;
  anchorOffset: number;
  nextAnchorId: string | null;
  previousAnchorId: string | null;
  scrollTop: number;
  savedAt: number;
}

export function listContextStorageKey(route: ListContextRoute): string {
  return `${LIST_CONTEXT_STORAGE_PREFIX}${route}`;
}

export function buildProductsListContextKey(input: {
  filter: string;
  shipmentId: string;
  workflowFilter: string;
  search: string;
}): string {
  return `tab=${input.filter}&shipmentId=${input.shipmentId}&workflow=${input.workflowFilter}&q=${input.search.trim()}`;
}

export function isListContextSnapshotFresh(
  snapshot: Pick<ListContextSnapshot, 'savedAt'> | null | undefined,
  now = Date.now(),
  ttlMs = LIST_CONTEXT_SNAPSHOT_TTL_MS,
): boolean {
  if (!snapshot) return false;
  return now - snapshot.savedAt <= ttlMs;
}

export function computeRestoreScrollTop(input: {
  currentScrollTop: number;
  currentAnchorTop: number;
  savedAnchorOffset: number;
}): number {
  return Math.max(0, input.currentScrollTop + input.currentAnchorTop - input.savedAnchorOffset);
}

export function resolveRestoreAnchorId(
  snapshot: Pick<ListContextSnapshot, 'anchorId' | 'nextAnchorId' | 'previousAnchorId'>,
  availableIds: Iterable<string | null | undefined>,
): string | null {
  const available = new Set(
    [...availableIds].filter((id): id is string => typeof id === 'string' && id.length > 0),
  );
  if (snapshot.anchorId && available.has(snapshot.anchorId)) return snapshot.anchorId;
  if (snapshot.nextAnchorId && available.has(snapshot.nextAnchorId)) return snapshot.nextAnchorId;
  if (snapshot.previousAnchorId && available.has(snapshot.previousAnchorId)) {
    return snapshot.previousAnchorId;
  }
  return null;
}

export function pickVisibleAnchorIndex(
  rowTops: number[],
  rowBottoms: number[],
  viewportTop = 0,
): number {
  if (rowTops.length === 0) return -1;
  const index = rowBottoms.findIndex((bottom) => bottom > viewportTop);
  return index >= 0 ? index : rowTops.length - 1;
}

export function parseListContextSnapshot(raw: string | null): ListContextSnapshot | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as ListContextSnapshot;
    if (parsed?.version !== 1) return null;
    if (parsed.route !== '/products' && parsed.route !== '/receiving' && parsed.route !== '/restock') {
      return null;
    }
    if (typeof parsed.contextKey !== 'string' || typeof parsed.savedAt !== 'number') return null;
    return parsed;
  } catch {
    return null;
  }
}
