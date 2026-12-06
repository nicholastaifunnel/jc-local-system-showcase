import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';

export type DiagnosticErrorCode =
  | 'PLAYWRIGHT_TIMEOUT'
  | 'TARGET_CLOSED'
  | 'PAGE_CLOSED'
  | 'CONTEXT_CLOSED'
  | 'BROWSER_DISCONNECTED'
  | 'NAVIGATION_FAILED'
  | 'REQUEST_FAILED'
  | 'HTTP_4XX'
  | 'HTTP_5XX'
  | 'PAGE_CRASHED'
  | 'PAGE_ERROR'
  | 'EXECUTION_CONTEXT_DESTROYED'
  | 'OPERATION_STALLED'
  | 'UNKNOWN';

export type DiagnosticLifecycleType =
  | 'CONTEXT_CLOSED'
  | 'BROWSER_DISCONNECTED'
  | 'PAGE_CLOSED'
  | 'PAGE_CRASHED'
  | 'PAGE_ERROR'
  | 'MAIN_FRAME_REQUEST'
  | 'MAIN_FRAME_RESPONSE'
  | 'MAIN_FRAME_REQUEST_FAILED'
  | 'MAIN_FRAME_NAVIGATED';

export interface DiagnosticLifecycleEvent {
  at: string;
  elapsedMs: number;
  type: DiagnosticLifecycleType;
  originPath?: string;
  status?: number;
  errorCode?: DiagnosticErrorCode;
  errorType?: string;
  pageRole?: 'LIST' | 'WORK' | 'OTHER';
}

export interface DiagnosticCheckpointEvent {
  at: string;
  elapsedMs: number;
  checkpoint: string;
  status: 'CHECKPOINT' | 'STARTED' | 'COMPLETED' | 'FAILED';
  durationMs?: number;
  errorCode?: DiagnosticErrorCode;
}

interface PendingOperation {
  id: number;
  name: string;
  startedAt: string;
  startedMono: number;
  budgetMs: number | null;
  timer: NodeJS.Timeout | null;
  stallReported: boolean;
}

export interface DiagnosticEvidence {
  schemaVersion: 1;
  runId: string;
  trigger: 'OPERATION_STALLED' | 'RUN_FAILED' | 'PHASE_TIMEOUT';
  detectedAt: string;
  lastStartedCheckpoint: string | null;
  lastStartedAt: string | null;
  lastCompletedCheckpoint: string | null;
  lastCompletedAt: string | null;
  currentOperation: string | null;
  stalledOperation: string | null;
  lastFailedCheckpoint: string | null;
  lastFailureCode: DiagnosticErrorCode | null;
  currentOperationElapsedMs: number | null;
  runElapsedMs: number;
  phaseName: string | null;
  phaseElapsedMs: number | null;
  browserOpen: boolean;
  contextClosed: boolean;
  pageClosed: boolean;
  pageCrashed: boolean;
  currentOriginPath: string | null;
  checkpointTimeline: DiagnosticCheckpointEvent[];
  lifecycle: DiagnosticLifecycleEvent[];
}

export interface DiagnosticSummary {
  schemaVersion: 1;
  runId: string;
  outcome: 'COMPLETED';
  runElapsedMs: number;
  checkpointCount: number;
  lastStartedCheckpoint: string | null;
  lastCompletedCheckpoint: string | null;
  operationMetrics: Record<string, { count: number; totalMs: number; maxMs: number }>;
}

export interface DiagnosticClock {
  monotonicNow(): number;
  utcNow(): string;
  setTimer(callback: () => void, milliseconds: number): NodeJS.Timeout;
  clearTimer(timer: NodeJS.Timeout): void;
}

const defaultClock: DiagnosticClock = {
  monotonicNow: () => performance.now(),
  utcNow: () => new Date().toISOString(),
  setTimer: (callback, milliseconds) => setTimeout(callback, milliseconds),
  clearTimer: (timer) => clearTimeout(timer)
};

const MAX_STALL_EVENTS_PER_RUN = 5;

const ALLOWED_ERROR_CODES = new Set<DiagnosticErrorCode>([
  'PLAYWRIGHT_TIMEOUT', 'TARGET_CLOSED', 'PAGE_CLOSED', 'CONTEXT_CLOSED',
  'BROWSER_DISCONNECTED', 'NAVIGATION_FAILED', 'REQUEST_FAILED', 'HTTP_4XX',
  'HTTP_5XX', 'PAGE_CRASHED', 'PAGE_ERROR', 'EXECUTION_CONTEXT_DESTROYED',
  'OPERATION_STALLED', 'UNKNOWN'
]);
const ALLOWED_ERROR_TYPES = new Set([
  'Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError',
  'URIError', 'EvalError', 'AggregateError'
]);

// Preserve finite Collector event identities without accepting arbitrary uppercase text.
const COLLECTOR_ERROR_CODES = new Set([
  'ACCOUNT_SWITCH_BLOCKED', 'LOGIN_EXPIRED', 'CAPTCHA_REQUIRED', 'USER_PAUSED',
  'ORDER_CHANGED', 'ORDER_NOT_FOUND', 'ORDER_SORT_UNKNOWN', 'ORDER_TIME_PARSE_FAILED',
  'BROWSER_NOT_OPEN', 'NAVIGATION_HOST_BLOCKED',
  'POLL_ABORTED', 'ORDER_LIST_PAGE_CLOSED', 'ORDER_LIST_NOT_STABLE', 'ORDER_PAGE_TIMEOUT',
  'ORDER_PAGE_WRONG_ROUTE',
  'PAGE_SIZE_CONTROL_MISSING', 'PAGE_SIZE_100_NOT_CONFIRMED', 'NEXT_PAGE_NOT_CONFIRMED',
  'ORDER_DETAIL_STRUCTURE_UNKNOWN', 'ORDER_DETAIL_PAGE_NOT_READY', 'ORDER_DETAIL_ORDER_MISMATCH',
  'ORDER_DETAIL_STATUS_MISSING', 'ORDER_DETAIL_PRODUCT_TABLE_MISSING', 'ORDER_DETAIL_PRODUCT_STRUCTURE_UNKNOWN',
  'SNAPSHOT_PAGE_NOT_CONFIRMED', 'SNAPSHOT_PAGE_NOT_READY', 'SNAPSHOT_PAGE_STRUCTURE_UNKNOWN', 'SNAPSHOT_MAIN_IMAGE_MISSING',
  'PRODUCT_ORDER_MISMATCH', 'PRINT_ORDER_DETAIL_LINK_MISSING', 'PRINT_PAGE_NOT_READY',
  'PRINT_PAGE_STRUCTURE_UNKNOWN', 'PRINT_PAGE_ORDER_MISMATCH', 'PRINT_PAGE_PRODUCT_TABLE_MISSING',
  'PRINT_PRODUCT_MATCH_AMBIGUOUS', 'PRINT_PRODUCT_ORDINAL_INVALID',
  'PRINT_URL_HOST_INVALID', 'PRINT_URL_PATH_INVALID', 'PRINT_URL_ORDER_ID_MISMATCH',
  'PDF_PRODUCT_COUNT_MISMATCH', 'PDF_ORDER_NUMBER_MISMATCH',
  'PDF_NO_TEXT_LAYER', 'PDF_PRINT_PAGE_INVALID', 'PDF_HASH_CONFLICT', 'PDF_EMPTY',
  'IMAGE_SET_INCOMPLETE_FOR_PRINT_ORDER', 'IMAGE_ORDINAL_EXTENSION_CONFLICT',
  'IMAGE_JSON_RESPONSE', 'IMAGE_XML_RESPONSE', 'IMAGE_HTML_RESPONSE', 'IMAGE_DECODE_FAILED',
  'IMAGE_DIMENSIONS_INVALID', 'IMAGE_FORMAT_UNSUPPORTED', 'IMAGE_REDIRECT_INVALID',
  'IMAGE_ORDINAL_MISSING', 'IMAGE_ORDINAL_HASH_CONFLICT', 'ATOMIC_WRITE_SIZE_MISMATCH',
  'SYSTEM_ORDER_ALLOCATION_CONFLICT', 'SYSTEM_ORDER_SEQUENCE_LOCKED', 'SYSTEM_ORDER_ROOT_UNSAFE',
  'SYSTEM_ORDER_NUMBER_INVALID', 'SYSTEM_ORDER_PATH_OUTSIDE_ROOT', 'SYSTEM_ORDER_FOLDER_SHAPE_INVALID',
  'SYSTEM_ORDER_IMAGE_ORDINAL_GAP', 'SYSTEM_ORDER_PDF_INVALID', 'SYSTEM_ORDER_SOURCE_NOT_FLAT',
  'SYSTEM_ORDER_INDEX_PATH_UNSAFE', 'SYSTEM_ORDER_INDEX_INVALID', 'SYSTEM_ORDER_TARGET_EXISTS',
  'SYSTEM_ORDER_INDEX_DATABASE_CONFLICT', 'PROCESSED_ORDER_FINGERPRINT_CONFLICT',
  'DANGEROUS_CLICK_BLOCKED', 'UNKNOWN_ERROR',
  ...[
    'SCANNING_PAGE_SIZE', 'SCANNING_PAGE', 'SCANNING_BUFFER_PAGE', 'SELECTING_CANDIDATES',
    'OPENING_ORDER_DETAIL', 'PARSING_ORDER_DETAIL', 'OPENING_SNAPSHOT', 'DOWNLOADING_IMAGE',
    'VALIDATING_IMAGE', 'OPENING_PRINT_PAGE', 'GENERATING_PDF', 'VALIDATING_PDF',
    'WRITING_MANIFEST', 'ALLOCATING_SYSTEM_ORDER', 'PUBLISHING_SYSTEM_ORDER', 'FINALIZING_ORDER',
    'FINALIZING_RUN'
  ].map((phase) => `${phase}_TIMEOUT`)
]);

export function persistedCollectorErrorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const code = message.split(':')[0] ?? '';
  if (ALLOWED_ERROR_CODES.has(code as DiagnosticErrorCode)) return code;
  if (COLLECTOR_ERROR_CODES.has(code) || /^IMAGE_HTTP_[1-5]\d{2}$/.test(code)) return code;
  return normalizeDiagnosticError(error);
}

export function normalizeDiagnosticError(error: unknown): DiagnosticErrorCode {
  const errorName = error instanceof Error ? error.name : '';
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const normalized = `${errorName} ${message}`.toLowerCase();
  if (/timeout|timed out/.test(normalized)) return 'PLAYWRIGHT_TIMEOUT';
  if (/\bhttp[_\s-]*(?:status[_\s-]*)?4\d\d\b|http_4xx/.test(normalized)) return 'HTTP_4XX';
  if (/\bhttp[_\s-]*(?:status[_\s-]*)?5\d\d\b|http_5xx/.test(normalized)) return 'HTTP_5XX';
  if (/page.*crash|renderer.*crash/.test(normalized)) return 'PAGE_CRASHED';
  if (/net::err_|requestfailed|request failed/.test(normalized)) return 'REQUEST_FAILED';
  if (/browser.*disconnected|disconnected.*browser/.test(normalized)) return 'BROWSER_DISCONNECTED';
  if (/target.*closed|targetclosed/.test(normalized)) return 'TARGET_CLOSED';
  if (/page.*closed|pageclosed/.test(normalized)) return 'PAGE_CLOSED';
  if (/context.*closed|contextclosed/.test(normalized)) return 'CONTEXT_CLOSED';
  if (/execution context was destroyed|cannot find context with specified id/.test(normalized)) {
    return 'EXECUTION_CONTEXT_DESTROYED';
  }
  if (/navigation.*failed|failed.*navigation/.test(normalized)) return 'NAVIGATION_FAILED';
  return 'UNKNOWN';
}

export function sanitizeDiagnosticUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const rawSegments = url.pathname.split('/');
    const routeSegments = new Set([
      '', 'order', 'buyer_order_list.htm', 'buyer-order-list.html', 'app', 'ctf-page',
      'trade-order-list', 'detail', 'offer', 'snapshot', 'vm-seller-print',
      'buyer-order-print.html', 'fake', 'login', 'images', 'main.jpg'
    ]);
    const segments: string[] = rawSegments.map((raw) => {
      let segment = raw;
      try { segment = decodeURIComponent(raw); } catch { /* Unknown encoding is redacted below. */ }
      // A path is evidence only for a known route. Dynamic or opaque segments are hidden.
      if (!routeSegments.has(segment.toLowerCase())) return '[redacted]';
      return segment.replace(/[?#/\\\u0000-\u001f]/g, '');
    });
    const origin = url.origin;
    if (origin === 'null') return 'INVALID_URL';
    return `${origin}${segments.join('/')}`.slice(0, 300);
  } catch {
    return 'INVALID_URL';
  }
}

export function normalizedPageErrorType(error: Error): string {
  const allowed = new Set([
    'Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError',
    'URIError', 'EvalError', 'AggregateError'
  ]);
  return allowed.has(error.name) ? error.name : 'Error';
}

export function diagnosticHttpError(status: number): DiagnosticErrorCode | undefined {
  if (status >= 400 && status < 500) return 'HTTP_4XX';
  if (status >= 500 && status < 600) return 'HTTP_5XX';
  return undefined;
}

export class CollectorDiagnostics {
  private readonly startedMono: number;
  private readonly startedAt: string;
  private readonly pending = new Map<number, PendingOperation>();
  private readonly lifecycle: DiagnosticLifecycleEvent[] = [];
  private readonly checkpointTimeline: DiagnosticCheckpointEvent[] = [];
  private readonly operationMetrics = new Map<string, { count: number; totalMs: number; maxMs: number }>();
  private readonly markerTimes = new Map<string, number>();
  private nextId = 1;
  private lastStartedCheckpoint: string | null = null;
  private lastStartedAt: string | null = null;
  private lastCompletedCheckpoint: string | null = null;
  private lastCompletedAt: string | null = null;
  private lastFailedCheckpoint: string | null = null;
  private lastFailureCode: DiagnosticErrorCode | null = null;
  private phaseName: string | null = null;
  private phaseStartedMono: number | null = null;
  private browserOpen = false;
  private contextClosed = false;
  private pageClosed = false;
  private pageCrashed = false;
  private currentOriginPath: string | null = null;
  private stallEventCount = 0;
  private disposed = false;
  private checkpointCount = 0;

  constructor(
    readonly runId: string,
    private readonly onStall: (evidence: DiagnosticEvidence) => void,
    private readonly clock: DiagnosticClock = defaultClock
  ) {
    this.startedMono = clock.monotonicNow();
    this.startedAt = clock.utcNow();
  }

  mark(checkpoint: string, rateLimitMs = 0): void {
    if (this.disposed) return;
    const now = this.clock.monotonicNow();
    const previous = this.markerTimes.get(checkpoint);
    if (previous != null && now - previous < rateLimitMs) return;
    this.markerTimes.set(checkpoint, now);
    const at = this.clock.utcNow();
    if (this.pending.size === 0) {
      this.lastStartedCheckpoint = checkpoint;
      this.lastStartedAt = at;
    }
    this.checkpointCount += 1;
    this.pushCheckpoint({ at, elapsedMs: Math.max(0, Math.round(now - this.startedMono)), checkpoint, status: 'CHECKPOINT' });
  }

  setPhase(name: string | null): void {
    this.phaseName = name;
    this.phaseStartedMono = name ? this.clock.monotonicNow() : null;
  }

  setBrowserState(state: {
    browserOpen?: boolean;
    contextClosed?: boolean;
    pageClosed?: boolean;
    pageCrashed?: boolean;
    pageRole?: 'LIST' | 'WORK' | 'OTHER';
    currentUrl?: string | null;
  }): void {
    if (state.browserOpen != null) this.browserOpen = state.browserOpen;
    if (state.contextClosed != null) this.contextClosed = state.contextClosed;
    if (state.pageRole === 'LIST' && state.pageClosed != null) this.pageClosed = state.pageClosed;
    if (state.pageRole === 'LIST' && state.pageCrashed != null) this.pageCrashed = state.pageCrashed;
    if (state.currentUrl !== undefined) this.currentOriginPath = sanitizeDiagnosticUrl(state.currentUrl);
  }

  async operation<T>(input: {
    started: string;
    completed: string;
    failed: string;
    budgetMs?: number | null;
  }, action: () => Promise<T>): Promise<T> {
    const handle = this.begin(input.started, input.budgetMs ?? null);
    try {
      const result = await action();
      handle.complete(input.completed);
      return result;
    } catch (error) {
      handle.fail(input.failed, normalizeDiagnosticError(error));
      throw error;
    }
  }

  begin(checkpoint: string, budgetMs: number | null = null): {
    complete: (checkpoint: string) => void;
    fail: (checkpoint: string, code: DiagnosticErrorCode) => void;
  } {
    if (this.disposed) return { complete: () => undefined, fail: () => undefined };
    const now = this.clock.monotonicNow();
    const operation: PendingOperation = {
      id: this.nextId++,
      name: checkpoint.replace(/_START$/, ''),
      startedAt: this.clock.utcNow(),
      startedMono: now,
      budgetMs: budgetMs != null && Number.isFinite(budgetMs) && budgetMs > 0 ? budgetMs : null,
      timer: null,
      stallReported: false
    };
    this.pending.set(operation.id, operation);
    this.lastStartedCheckpoint = checkpoint;
    this.lastStartedAt = operation.startedAt;
    this.checkpointCount += 1;
    this.pushCheckpoint({
      at: operation.startedAt,
      elapsedMs: Math.max(0, Math.round(now - this.startedMono)),
      checkpoint,
      status: 'STARTED'
    });

    if (operation.budgetMs != null) {
      operation.timer = this.clock.setTimer(() => {
        if (
          this.disposed || operation.stallReported || this.stallEventCount >= MAX_STALL_EVENTS_PER_RUN ||
          this.latestPending()?.id !== operation.id
        ) return;
        operation.stallReported = true;
        this.stallEventCount += 1;
        try {
          this.onStall(this.evidence('OPERATION_STALLED', operation.name));
        } catch {
          // Diagnostics must never change the result of the observed operation.
        }
      }, operation.budgetMs);
    }

    const finish = (completion: string, errorCode?: DiagnosticErrorCode): void => {
      if (this.disposed || !this.pending.has(operation.id)) return;
      if (operation.timer) this.clock.clearTimer(operation.timer);
      this.pending.delete(operation.id);
      const finishedAt = this.clock.utcNow();
      const durationMs = Math.max(0, Math.round(this.clock.monotonicNow() - operation.startedMono));
      if (errorCode) {
        this.lastFailedCheckpoint = completion;
        this.lastFailureCode = ALLOWED_ERROR_CODES.has(errorCode) ? errorCode : 'UNKNOWN';
        this.pushCheckpoint({
          at: finishedAt,
          elapsedMs: Math.max(0, Math.round(this.clock.monotonicNow() - this.startedMono)),
          checkpoint: completion,
          status: 'FAILED',
          durationMs,
          errorCode: this.lastFailureCode
        });
      } else {
        this.lastCompletedCheckpoint = completion;
        this.lastCompletedAt = finishedAt;
        this.pushCheckpoint({
          at: finishedAt,
          elapsedMs: Math.max(0, Math.round(this.clock.monotonicNow() - this.startedMono)),
          checkpoint: completion,
          status: 'COMPLETED',
          durationMs
        });
        const metrics = this.operationMetrics.get(operation.name) ?? { count: 0, totalMs: 0, maxMs: 0 };
        metrics.count += 1;
        metrics.totalMs += durationMs;
        metrics.maxMs = Math.max(metrics.maxMs, durationMs);
        this.operationMetrics.set(operation.name, metrics);
      }
      this.checkpointCount += 1;
    };
    return {
      complete: (completion) => finish(completion),
      fail: (completion, code) => finish(completion, ALLOWED_ERROR_CODES.has(code) ? code : 'UNKNOWN')
    };
  }

  recordLifecycle(type: DiagnosticLifecycleType, detail: {
    url?: string | null;
    status?: number;
    errorCode?: DiagnosticErrorCode;
    errorType?: string;
    pageRole?: 'LIST' | 'WORK' | 'OTHER';
  } = {}): void {
    if (this.disposed) return;
    const event: DiagnosticLifecycleEvent = {
      at: this.clock.utcNow(),
      elapsedMs: Math.max(0, Math.round(this.clock.monotonicNow() - this.startedMono)),
      type,
      ...(detail.url !== undefined ? { originPath: sanitizeDiagnosticUrl(detail.url) ?? undefined } : {}),
      ...(Number.isInteger(detail.status) && detail.status! >= 100 && detail.status! < 600
        ? { status: detail.status }
        : {}),
      ...(detail.errorCode && ALLOWED_ERROR_CODES.has(detail.errorCode)
        ? { errorCode: detail.errorCode }
        : {}),
      ...(detail.errorType && ALLOWED_ERROR_TYPES.has(detail.errorType)
        ? { errorType: detail.errorType }
        : {}),
      ...(detail.pageRole ? { pageRole: detail.pageRole } : {})
    };
    this.lifecycle.push(event);
    if (this.lifecycle.length > 50) this.lifecycle.splice(0, this.lifecycle.length - 50);
    if (event.originPath && detail.pageRole === 'LIST' &&
        ['MAIN_FRAME_NAVIGATED', 'PAGE_CLOSED', 'PAGE_CRASHED', 'PAGE_ERROR'].includes(type)) {
      this.currentOriginPath = event.originPath;
    }
    if (type === 'CONTEXT_CLOSED') {
      this.contextClosed = true;
      this.browserOpen = false;
    }
    if (detail.pageRole === 'LIST' && type === 'PAGE_CLOSED') this.pageClosed = true;
    if (detail.pageRole === 'LIST' && type === 'PAGE_CRASHED') this.pageCrashed = true;
  }

  evidence(
    trigger: DiagnosticEvidence['trigger'],
    stalledOperation: string | null = null
  ): DiagnosticEvidence {
    const now = this.clock.monotonicNow();
    const current = this.latestPending();
    return {
      schemaVersion: 1,
      runId: this.runId,
      trigger,
      detectedAt: this.clock.utcNow(),
      lastStartedCheckpoint: this.lastStartedCheckpoint,
      lastStartedAt: this.lastStartedAt,
      lastCompletedCheckpoint: this.lastCompletedCheckpoint,
      lastCompletedAt: this.lastCompletedAt,
      currentOperation: current?.name ?? null,
      stalledOperation,
      lastFailedCheckpoint: this.lastFailedCheckpoint,
      lastFailureCode: this.lastFailureCode,
      currentOperationElapsedMs: current
        ? Math.max(0, Math.round(now - current.startedMono))
        : null,
      runElapsedMs: Math.max(0, Math.round(now - this.startedMono)),
      phaseName: this.phaseName,
      phaseElapsedMs: this.phaseStartedMono == null
        ? null
        : Math.max(0, Math.round(now - this.phaseStartedMono)),
      browserOpen: this.browserOpen,
      contextClosed: this.contextClosed,
      pageClosed: this.pageClosed,
      pageCrashed: this.pageCrashed,
      currentOriginPath: this.currentOriginPath,
      checkpointTimeline: [...this.checkpointTimeline],
      lifecycle: [...this.lifecycle]
    };
  }

  successSummary(): DiagnosticSummary {
    return {
      schemaVersion: 1,
      runId: this.runId,
      outcome: 'COMPLETED',
      runElapsedMs: Math.max(0, Math.round(this.clock.monotonicNow() - this.startedMono)),
      checkpointCount: this.checkpointCount,
      lastStartedCheckpoint: this.lastStartedCheckpoint,
      lastCompletedCheckpoint: this.lastCompletedCheckpoint,
      operationMetrics: Object.fromEntries(this.operationMetrics)
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const operation of this.pending.values()) {
      if (operation.timer) this.clock.clearTimer(operation.timer);
    }
    this.pending.clear();
    this.lifecycle.length = Math.min(this.lifecycle.length, 50);
  }

  private latestPending(): PendingOperation | null {
    let latest: PendingOperation | null = null;
    for (const operation of this.pending.values()) {
      if (!latest || operation.id > latest.id) latest = operation;
    }
    return latest;
  }

  private pushCheckpoint(event: DiagnosticCheckpointEvent): void {
    this.checkpointTimeline.push(event);
    if (this.checkpointTimeline.length > 100) {
      this.checkpointTimeline.splice(0, this.checkpointTimeline.length - 100);
    }
  }
}

const diagnosticsScope = new AsyncLocalStorage<CollectorDiagnostics>();

export function runWithCollectorDiagnostics<T>(
  diagnostics: CollectorDiagnostics,
  operation: () => T
): T {
  return diagnosticsScope.run(diagnostics, operation);
}

export function activeCollectorDiagnostics(): CollectorDiagnostics | null {
  return diagnosticsScope.getStore() ?? null;
}
