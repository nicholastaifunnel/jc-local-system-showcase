'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  dedupeToastKey,
  toastDurationForTone,
  type ToastInput,
  type ToastTone,
} from '@/lib/action-feedback';

export interface ToastItem {
  id: string;
  tone: ToastTone;
  title?: string;
  message: string;
  sticky: boolean;
  createdAt: number;
}

interface ToastContextValue {
  toasts: ToastItem[];
  push: (input: ToastInput) => string;
  dismiss: (id: string) => void;
  success: (message: string, title?: string) => string;
  error: (message: string, title?: string, sticky?: boolean) => string;
  warning: (message: string, title?: string) => string;
  info: (message: string, title?: string) => string;
}

const ToastContext = createContext<ToastContextValue | null>(null);

let toastSeq = 0;

function nextToastId() {
  toastSeq += 1;
  return `toast-${Date.now()}-${toastSeq}`;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timersRef = useRef<Map<string, number>>(new Map());

  const clearTimer = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer != null) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
  }, []);

  const dismiss = useCallback(
    (id: string) => {
      clearTimer(id);
      setToasts((prev) => prev.filter((t) => t.id !== id));
    },
    [clearTimer],
  );

  const scheduleAutoDismiss = useCallback(
    (id: string, duration: number) => {
      clearTimer(id);
      if (duration <= 0) return;
      const timer = window.setTimeout(() => dismiss(id), duration);
      timersRef.current.set(id, timer);
    },
    [clearTimer, dismiss],
  );

  const push = useCallback(
    (input: ToastInput) => {
      const tone = input.tone ?? 'info';
      const message = input.message.trim();
      if (!message) return '';

      const sticky = !!input.sticky || input.durationMs === 0;
      const duration = input.durationMs ?? toastDurationForTone(tone, sticky);
      const key = dedupeToastKey(tone, input.title, message);

      let resultId = '';
      setToasts((prev) => {
        const existing = prev.find((t) => dedupeToastKey(t.tone, t.title, t.message) === key);
        if (existing) {
          resultId = existing.id;
          scheduleAutoDismiss(existing.id, duration);
          return prev.map((t) =>
            t.id === existing.id ? { ...t, createdAt: Date.now(), sticky } : t,
          );
        }
        const id = nextToastId();
        resultId = id;
        scheduleAutoDismiss(id, duration);
        const item: ToastItem = {
          id,
          tone,
          title: input.title,
          message,
          sticky,
          createdAt: Date.now(),
        };
        return [...prev, item].slice(-6);
      });
      return resultId;
    },
    [scheduleAutoDismiss],
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const value = useMemo<ToastContextValue>(
    () => ({
      toasts,
      push,
      dismiss,
      success: (message, title) => push({ tone: 'success', message, title }),
      error: (message, title, sticky) => push({ tone: 'error', message, title, sticky }),
      warning: (message, title) => push({ tone: 'warning', message, title }),
      info: (message, title) => push({ tone: 'info', message, title }),
    }),
    [toasts, push, dismiss],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <ToastViewport toasts={toasts} onDismiss={dismiss} />
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useToast must be used within ToastProvider');
  }
  return ctx;
}

function ToastViewport({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}) {
  return (
    <div
      className="jc-toast-viewport"
      data-testid="toast-viewport"
      aria-live="polite"
      aria-relevant="additions text"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={`jc-toast jc-toast-${toast.tone}`}
          data-testid={`toast-${toast.tone}`}
          role={toast.tone === 'error' ? 'alert' : 'status'}
          aria-live={toast.tone === 'error' ? 'assertive' : 'polite'}
        >
          <div className="min-w-0 flex-1">
            {toast.title && <div className="jc-toast-title">{toast.title}</div>}
            <div className="jc-toast-message">{toast.message}</div>
          </div>
          <button
            type="button"
            className="jc-toast-close"
            aria-label="关闭提示"
            data-testid={`toast-dismiss-${toast.id}`}
            onClick={() => onDismiss(toast.id)}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
