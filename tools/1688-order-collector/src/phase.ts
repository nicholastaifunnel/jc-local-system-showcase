export type CollectorPhaseName =
  | 'SCANNING_PAGE_SIZE'
  | 'SCANNING_PAGE'
  | 'SCANNING_BUFFER_PAGE'
  | 'SELECTING_CANDIDATES'
  | 'OPENING_ORDER_DETAIL'
  | 'PARSING_ORDER_DETAIL'
  | 'OPENING_SNAPSHOT'
  | 'DOWNLOADING_IMAGE'
  | 'VALIDATING_IMAGE'
  | 'OPENING_PRINT_PAGE'
  | 'GENERATING_PDF'
  | 'VALIDATING_PDF'
  | 'WRITING_MANIFEST'
  | 'ALLOCATING_SYSTEM_ORDER'
  | 'PUBLISHING_SYSTEM_ORDER'
  | 'FINALIZING_ORDER'
  | 'FINALIZING_RUN';

export interface RuntimePhase {
  name: CollectorPhaseName;
  startedAt: string;
  lastProgressAt: string;
  timeoutSeconds: number;
  orderSuffix: string | null;
  ordinal: number | null;
  attempt: number;
  detail: string;
  finishedAt?: string;
  outcome?: 'COMPLETED' | 'FAILED' | 'TIMEOUT';
}

export interface PhaseTimer {
  set(callback: () => void, milliseconds: number): unknown;
  clear(handle: unknown): void;
}

const defaultTimer: PhaseTimer = {
  set: (callback, milliseconds) => setTimeout(callback, milliseconds),
  clear: (handle) => clearTimeout(handle as NodeJS.Timeout)
};

export async function withPhaseTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  timeoutCode: string,
  onTimeout?: () => void,
  timer: PhaseTimer = defaultTimer
): Promise<T> {
  const controller = new AbortController();
  let handle: unknown;
  const timeout = new Promise<never>((_, reject) => {
    handle = timer.set(() => {
      reject(new Error(timeoutCode));
      controller.abort();
      try {
        onTimeout?.();
      } catch {
        // Timeout finalization must still reject with the watchdog code.
      }
    }, timeoutMs);
  });
  try {
    return await Promise.race([Promise.resolve().then(() => operation(controller.signal)), timeout]);
  } finally {
    if (handle != null) timer.clear(handle);
  }
}

export function phaseElapsedSeconds(phase: RuntimePhase, now = Date.now()): number {
  const end = phase.finishedAt ? Date.parse(phase.finishedAt) : now;
  return Math.max(0, Math.floor((end - Date.parse(phase.startedAt)) / 1000));
}
