'use client';

import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import {
  computeRestoreScrollTop,
  isListContextSnapshotFresh,
  listContextStorageKey,
  parseListContextSnapshot,
  resolveRestoreAnchorId,
  type ListContextRoute,
  type ListContextSnapshot,
} from '@/lib/list-context-restoration';

interface UseListContextRestorationOptions {
  route: ListContextRoute;
  contextKey: string;
  loaded: boolean;
  itemSelector: string;
  /** Bump after soft refetch/list replace so restore can run without remounting. */
  listRevision?: number | string;
}

/**
 * Stores one scroll anchor per list route. It deliberately never stores React
 * state such as selections, drafts, dialogs, or pending mutations.
 */
export function useListContextRestoration({
  route,
  contextKey,
  loaded,
  itemSelector,
  listRevision = 0,
}: UseListContextRestorationOptions) {
  const pendingSnapshotRef = useRef<ListContextSnapshot | null>(null);
  const restoredTokenRef = useRef<string | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const restoreGenerationRef = useRef(0);

  const capture = useCallback(
    (preferredAnchorId?: string | null) => {
      if (typeof window === 'undefined') return null;
      const rows = Array.from(document.querySelectorAll<HTMLElement>(itemSelector));
      const viewportTop = 0;
      let anchorIndex = -1;
      if (preferredAnchorId) {
        anchorIndex = rows.findIndex((row) => row.dataset.listAnchor === preferredAnchorId);
      }
      if (anchorIndex < 0) {
        anchorIndex = rows.findIndex((row) => row.getBoundingClientRect().bottom > viewportTop);
      }
      if (anchorIndex < 0) anchorIndex = rows.length - 1;
      const anchor = rows[anchorIndex];
      const snapshot: ListContextSnapshot = {
        version: 1,
        route,
        contextKey,
        anchorId: anchor?.dataset.listAnchor ?? preferredAnchorId ?? null,
        anchorOffset: anchor ? anchor.getBoundingClientRect().top - viewportTop : 0,
        nextAnchorId: rows[anchorIndex + 1]?.dataset.listAnchor ?? null,
        previousAnchorId: rows[anchorIndex - 1]?.dataset.listAnchor ?? null,
        scrollTop: window.scrollY,
        savedAt: Date.now(),
      };
      pendingSnapshotRef.current = snapshot;
      // Allow a later reload/refetch in the same context to restore again.
      restoredTokenRef.current = null;
      restoreGenerationRef.current += 1;
      try {
        sessionStorage.setItem(listContextStorageKey(route), JSON.stringify(snapshot));
      } catch {
        // Context restoration is optional when browser storage is unavailable.
      }
      return snapshot;
    },
    [contextKey, itemSelector, route],
  );

  const scheduleCapture = useCallback(() => {
    if (saveTimerRef.current != null) return;
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      capture();
    }, 200);
  }, [capture]);

  useEffect(() => {
    const onScroll = () => scheduleCapture();
    const onFinalSave = () => capture();
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') onFinalSave();
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', onFinalSave);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', onFinalSave);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (saveTimerRef.current != null) window.clearTimeout(saveTimerRef.current);
    };
  }, [capture, scheduleCapture]);

  useLayoutEffect(() => {
    if (!loaded || typeof window === 'undefined') return;
    const snapshot = pendingSnapshotRef.current ?? (() => {
      try {
        return parseListContextSnapshot(sessionStorage.getItem(listContextStorageKey(route)));
      } catch {
        return null;
      }
    })();
    if (
      !snapshot ||
      snapshot.contextKey !== contextKey ||
      !isListContextSnapshotFresh(snapshot) ||
      restoredTokenRef.current === contextKey
    ) {
      return;
    }

    const generation = restoreGenerationRef.current;
    let attempts = 0;
    let frame = 0;
    const restore = () => {
      if (generation !== restoreGenerationRef.current) return;
      attempts += 1;
      const rows = Array.from(document.querySelectorAll<HTMLElement>(itemSelector));
      const availableIds = rows.map((row) => row.dataset.listAnchor);
      const targetId = resolveRestoreAnchorId(snapshot, availableIds);
      const target = targetId
        ? rows.find((row) => row.dataset.listAnchor === targetId)
        : undefined;
      if (target) {
        window.scrollTo({
          top: computeRestoreScrollTop({
            currentScrollTop: window.scrollY,
            currentAnchorTop: target.getBoundingClientRect().top,
            savedAnchorOffset: snapshot.anchorOffset,
          }),
        });
        restoredTokenRef.current = contextKey;
        pendingSnapshotRef.current = null;
        return;
      }
      if (rows.length === 0 || attempts >= 5) {
        const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        window.scrollTo({ top: Math.min(Math.max(0, snapshot.scrollTop), maxScroll) });
        restoredTokenRef.current = contextKey;
        pendingSnapshotRef.current = null;
        return;
      }
      frame = window.requestAnimationFrame(restore);
    };
    frame = window.requestAnimationFrame(restore);
    return () => window.cancelAnimationFrame(frame);
  }, [contextKey, itemSelector, listRevision, loaded, route]);

  return { captureListContext: capture };
}
