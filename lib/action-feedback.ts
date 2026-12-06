export type ToastTone = 'success' | 'error' | 'warning' | 'info';

export interface ToastInput {
  tone?: ToastTone;
  title?: string;
  message: string;
  durationMs?: number;
  sticky?: boolean;
}

export function getActionErrorMessage(error: unknown, fallback = '操作失败，请稍后重试。'): string {
  if (error == null) return fallback;
  if (typeof error === 'string') {
    const trimmed = error.trim();
    return trimmed || fallback;
  }
  if (error instanceof Error) {
    const trimmed = error.message.trim();
    if (!trimmed || /^unknown error$/i.test(trimmed) || trimmed === 'Failed to fetch') {
      return trimmed === 'Failed to fetch' ? '网络连接失败，请检查服务是否运行。' : fallback;
    }
    return trimmed;
  }
  if (typeof error === 'object') {
    const record = error as Record<string, unknown>;
    if (typeof record.error === 'string' && record.error.trim()) return record.error.trim();
    if (typeof record.message === 'string' && record.message.trim()) return record.message.trim();
  }
  return fallback;
}

export function toastDurationForTone(tone: ToastTone, sticky?: boolean): number {
  if (sticky) return 0;
  if (tone === 'success') return 3000;
  if (tone === 'warning') return 5000;
  if (tone === 'error') return 6000;
  return 4000;
}

export function dedupeToastKey(tone: ToastTone, title: string | undefined, message: string): string {
  return `${tone}|${title ?? ''}|${message}`;
}
