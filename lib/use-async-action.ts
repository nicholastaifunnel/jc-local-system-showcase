'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getActionErrorMessage } from '@/lib/action-feedback';

export type AsyncActionStatus = 'idle' | 'loading' | 'success' | 'error';

export function useAsyncAction<TArgs extends unknown[] = [], TResult = void>(options?: {
  successHoldMs?: number;
  onSuccess?: (result: TResult) => void;
  onError?: (message: string) => void;
}) {
  const successHoldMs = options?.successHoldMs ?? 700;
  const [status, setStatus] = useState<AsyncActionStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<TResult | null>(null);
  const mountedRef = useRef(true);
  const pendingRef = useRef(false);
  const holdTimerRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (holdTimerRef.current != null) window.clearTimeout(holdTimerRef.current);
    };
  }, []);

  const reset = useCallback(() => {
    if (holdTimerRef.current != null) window.clearTimeout(holdTimerRef.current);
    pendingRef.current = false;
    setStatus('idle');
    setError(null);
  }, []);

  const run = useCallback(
    async (action: (...args: TArgs) => Promise<TResult>, ...args: TArgs): Promise<TResult | undefined> => {
      if (pendingRef.current) return undefined;
      pendingRef.current = true;
      setStatus('loading');
      setError(null);
      try {
        const result = await action(...args);
        if (!mountedRef.current) return result;
        setLastResult(result);
        setStatus('success');
        options?.onSuccess?.(result);
        if (holdTimerRef.current != null) window.clearTimeout(holdTimerRef.current);
        holdTimerRef.current = window.setTimeout(() => {
          if (!mountedRef.current) return;
          pendingRef.current = false;
          setStatus('idle');
        }, successHoldMs);
        return result;
      } catch (err) {
        const message = getActionErrorMessage(err);
        if (!mountedRef.current) return undefined;
        setError(message);
        setStatus('error');
        options?.onError?.(message);
        pendingRef.current = false;
        return undefined;
      }
    },
    [options, successHoldMs],
  );

  return {
    status,
    isLoading: status === 'loading',
    isSuccess: status === 'success',
    error,
    lastResult,
    run,
    reset,
  };
}
