export interface PollProgress<T> {
  attempt: number;
  elapsedMs: number;
  timeoutMs: number;
  value: T;
}

export interface PollOptions<T> {
  timeoutMs: number;
  intervalMs: number;
  inspect: () => Promise<T>;
  ready: (value: T, previous: T | undefined) => boolean;
  guard?: () => Promise<void>;
  signal?: AbortSignal;
  onProgress?: (progress: PollProgress<T>) => void;
  now?: () => number;
  delay?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  timeoutCode?: string;
}

export interface PollResult<T> {
  value: T;
  attempts: number;
  elapsedMs: number;
}

export class PollTimeoutError<T> extends Error {
  constructor(
    code: string,
    readonly elapsedMs: number,
    readonly lastValue: T | undefined
  ) {
    super(code);
  }
}

function abortableWork<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return operation;
  if (signal.aborted) return Promise.reject(new Error('POLL_ABORTED'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new Error('POLL_ABORTED'));
    signal.addEventListener('abort', onAbort, { once: true });
    operation.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

export function abortableDelay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new Error('POLL_ABORTED'));
  return new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(resolve, milliseconds);
    signal?.addEventListener('abort', () => {
      clearTimeout(timeout);
      reject(new Error('POLL_ABORTED'));
    }, { once: true });
  });
}

export async function pollUntil<T>(options: PollOptions<T>): Promise<PollResult<T>> {
  const now = options.now ?? Date.now;
  const delay = options.delay ?? abortableDelay;
  const startedAt = now();
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = (): void => controller.abort();
  options.signal?.addEventListener('abort', onExternalAbort, { once: true });
  const deadline = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs);
  let previous: T | undefined;
  let attempts = 0;
  try {
    for (;;) {
      if (timedOut) throw new PollTimeoutError(options.timeoutCode ?? 'POLL_TIMEOUT', now() - startedAt, previous);
      if (options.signal?.aborted) throw new Error('POLL_ABORTED');
      try {
        if (options.guard) await abortableWork(options.guard(), controller.signal);
        const value = await abortableWork(options.inspect(), controller.signal);
        if (timedOut) throw new PollTimeoutError(options.timeoutCode ?? 'POLL_TIMEOUT', now() - startedAt, previous);
        if (options.signal?.aborted) throw new Error('POLL_ABORTED');
        attempts += 1;
        const elapsedMs = Math.max(0, now() - startedAt);
        options.onProgress?.({ attempt: attempts, elapsedMs, timeoutMs: options.timeoutMs, value });
        if (options.ready(value, previous)) return { value, attempts, elapsedMs };
        previous = value;
        if (elapsedMs >= options.timeoutMs) {
          throw new PollTimeoutError(options.timeoutCode ?? 'POLL_TIMEOUT', elapsedMs, value);
        }
        await delay(Math.min(options.intervalMs, options.timeoutMs - elapsedMs), controller.signal);
      } catch (error) {
        if (timedOut && !(error instanceof PollTimeoutError)) {
          throw new PollTimeoutError(options.timeoutCode ?? 'POLL_TIMEOUT', Math.max(0, now() - startedAt), previous);
        }
        throw error;
      }
    }
  } finally {
    clearTimeout(deadline);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}
