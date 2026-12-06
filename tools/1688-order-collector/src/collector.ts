import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright';
import type { CollectorConfig } from './config.js';
import {
  cutoffForLastDays,
  ELIGIBLE_STATUSES,
  findOrderSortConflict,
  orderFingerprint,
  parseOrderTime,
  shouldReadBufferPage,
  TRACKED_STATUSES,
  validatePrintUrl
} from './core.js';
import { CollectorDatabase, type StoredOrder } from './database.js';
import { CollectorBrowser } from './browser.js';
import {
  activeCollectorDiagnostics,
  CollectorDiagnostics,
  persistedCollectorErrorCode,
  sanitizeDiagnosticUrl,
  runWithCollectorDiagnostics,
  type DiagnosticEvidence
} from './diagnostics.js';
import { CollectorLogger } from './logger.js';
import {
  confirmSnapshotAndMainImage,
  SnapshotMainImageError,
  explicitPageAccessState,
  parseOrderCards,
  parseOrderDetail,
  sessionState,
  validatePrintPage
} from './page-parsers.js';
import { pollUntil } from './polling.js';
import { commitPdf, renderPdfDirect, validatePdf } from './pdf.js';
import {
  commitVerifiedImage,
  directorySize,
  existingOrdinalFiles,
  fetchImageWithBrowserSession,
  imageByteSignature,
  orderStagingDir,
  previewExpiredFailures,
  reorderOrdinalImages,
  stagingImportShape,
  verifyImage,
  verifyExistingOrdinalImage,
  writeManifest
} from './storage.js';
import type {
  CollectionQueueEntry,
  OrderDetail,
  OrderManifest,
  OrderSummary,
  RunSummary
} from './types.js';
import { SystemOrderOutput } from './system-order-output.js';
import {
  oneOrderExclusionReason,
  buildCollectionQueue,
  type OneOrderCandidateEvidence
} from './candidate-selection.js';
import {
  phaseElapsedSeconds,
  type CollectorPhaseName,
  type RuntimePhase,
  withPhaseTimeout
} from './phase.js';
import {
  buildPrintDiagnosticUrl,
  capturePrintDiagnostic,
  collectorDiagnosticDatabaseSnapshot,
  latestPrintDiagnosticError,
  latestPrintDiagnosticErrors,
  printDiagnosticEligible,
  productionDatabasePath,
  productionDatabaseSnapshot,
  readExpectedProducts,
  type PrintDiagnosticResult
} from './print-diagnostics.js';

export type CollectorRunMode =
  | 'collect'
  | 'scan-only'
  | 'one-order'
  | 'retry-failed'
  | 'rescan-order'
  | 'resume-queue';
export type RuntimeStatus =
  | 'READY'
  | 'STARTING'
  | 'LOGIN_REQUIRED'
  | 'SCANNING'
  | 'COLLECTING'
  | 'RUNNING'
  | 'PAUSED'
  | 'COMPLETED'
  | 'COMPLETED_WITH_EXCEPTIONS'
  | 'COMPLETED_WITH_REVIEW'
  | 'FAILED';

interface RuntimeIssue {
  code: string;
  message: string;
  pageNumber?: number;
  orderSuffix?: string;
  rawTime?: string;
  previousOrderSuffix?: string;
  previousTime?: string;
  nextOrderSuffix?: string;
  nextTime?: string;
  downloadStarted: boolean;
  filesWritten: boolean;
  recovery: string;
  waitedMs?: number;
  pageSize?: number;
  orderCardCount?: number;
  refreshed?: boolean;
  fallback?: boolean;
}

class CollectorRuntimeError extends Error {
  constructor(readonly issue: RuntimeIssue) {
    super(issue.code);
  }
}

interface RuntimeState {
  status: RuntimeStatus;
  runId: string | null;
  currentOrder: string | null;
  lastScanAt: string | null;
  lastError: string | null;
  pauseReason: string | null;
  summary: RunSummary | null;
  lastIssue: RuntimeIssue | null;
  activePageSize: 100 | 50;
  pageSizeFallback: boolean;
  waitProgress: {
    step: string;
    elapsedMs: number;
    timeoutMs: number;
    page: number;
    pageSize: number;
    orderCardCount: number;
    refreshed: boolean;
    fallback: boolean;
  } | null;
  lastStableMessage: string | null;
  runMode: CollectorRunMode | null;
  targetOrderCount: number | null;
  selectedOrderCount: number;
  currentOrderIndex: number | null;
  currentProductOrdinal: number | null;
  currentPhase: RuntimePhase | null;
  completedOrderCount: number;
  orderStartedAt: string | null;
  processingOrder: 'OLDEST_FIRST';
  queueCreatedAt: string | null;
  queueCandidateCount: number;
  oldestCandidateTime: string | null;
  newestCandidateTime: string | null;
}

function emptySummary(): RunSummary {
  return {
    recentOrders: 0,
    bufferOrdersReadNotPersisted: 0,
    historicalTracked: 0,
    eligibleOrders: 0,
    waitingPayment: 0,
    waitingShipment: 0,
    closed: 0,
    refundReview: 0,
    unknown: 0,
    collectedComplete: 0,
    alreadyComplete: 0,
    reviewRequired: 0,
    failed: 0,
    skipped: 0
  };
}

function errorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split(':')[0] || 'UNKNOWN_ERROR';
}

const PRINT_CONTENT_REVIEW_CODES = new Set([
  'PRINT_PRODUCT_MATCH_AMBIGUOUS',
  'PRINT_PRODUCT_ORDINAL_INVALID'
]);
const SAFE_IMAGE_CONTENT_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/apng',
  'image/gif', 'image/svg+xml', 'application/octet-stream'
]);

function safeImageContentType(value: string): string {
  const mediaType = value.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  return SAFE_IMAGE_CONTENT_TYPES.has(mediaType) ? mediaType : 'UNKNOWN';
}

function safeImageDiagnosticHost(hostname: string): string {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (['localhost', '127.0.0.1', '[::1]'].includes(host)) return 'LOCALHOST';
  if (host === '1688.com' || host.endsWith('.1688.com')) return '1688.com';
  return 'EXTERNAL';
}

function directFileCount(root: string): number {
  if (!fs.existsSync(root)) return 0;
  return fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isFile()).length;
}

function directDirectoryCount(root: string): number {
  if (!fs.existsSync(root)) return 0;
  return fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).length;
}

export class OrderCollector {
  readonly browser: CollectorBrowser;
  readonly systemOrders: SystemOrderOutput;
  private readonly logger: CollectorLogger;
  private state: RuntimeState = {
    status: 'READY',
    runId: null,
    currentOrder: null,
    lastScanAt: null,
    lastError: null,
    pauseReason: null,
    summary: null,
    lastIssue: null,
    activePageSize: 100,
    pageSizeFallback: false,
    waitProgress: null,
    lastStableMessage: null,
    runMode: null,
    targetOrderCount: null,
    selectedOrderCount: 0,
    currentOrderIndex: null,
    currentProductOrdinal: null,
    currentPhase: null,
    completedOrderCount: 0,
    orderStartedAt: null,
    processingOrder: 'OLDEST_FIRST',
    queueCreatedAt: null,
    queueCandidateCount: 0,
    oldestCandidateTime: null,
    newestCandidateTime: null
  };
  private activeRun: Promise<void> | null = null;
  private diagnostics: CollectorDiagnostics | null = null;
  private timeoutDiagnostic: { runId: string; evidence: DiagnosticEvidence } | null = null;
  private activeDiagnostic: {
    orderNumber: string;
    promise: Promise<PrintDiagnosticResult>;
  } | null = null;
  private readonly latestDiagnostics = new Map<string, PrintDiagnosticResult>();
  private pauseRequested = false;
  private resumeWaiters: Array<() => void> = [];
  private lastRequestedMode: CollectorRunMode = 'collect';
  private lastRequestedOrder: string | undefined;

  constructor(readonly config: CollectorConfig, readonly database: CollectorDatabase) {
    this.browser = new CollectorBrowser(config);
    this.browser.setHooks({
      guard: () => this.pausePoint(),
      onProgress: (progress) => {
        this.state.waitProgress = progress;
        this.touchPhase(progress.step);
      },
      onReadinessFailure: (evidence) => {
        const runId = this.state.runId;
        if (!runId) return;
        this.database.event(runId, null, 'ORDER_PAGE_READINESS', JSON.stringify(evidence));
        this.logger.write('WARN', 'order_page_readiness_failure', { runId, ...evidence });
      }
    });
    this.logger = new CollectorLogger(config.paths.logs);
    this.systemOrders = new SystemOrderOutput(config, database);
    this.restoreLatestRun();
  }

  private restoreLatestRun(): void {
    const resumable = this.database.latestResumableRun();
    if (resumable) {
      const queue = this.database.listRunQueue(resumable.run_id);
      let summary = emptySummary();
      try {
        summary = { ...summary, ...(JSON.parse(resumable.summary_json) as Partial<RunSummary>) };
      } catch {
        // Keep the durable queue even if an old progress summary is unreadable.
      }
      this.lastRequestedMode = resumable.mode as CollectorRunMode;
      this.state = {
        ...this.state,
        status: 'PAUSED',
        runId: resumable.run_id,
        lastScanAt: this.database.getMeta('last_scan_at'),
        lastError: 'INTERRUPTED_BY_SHUTDOWN',
        pauseReason: 'INTERRUPTED_BY_SHUTDOWN',
        summary,
        lastStableMessage: '上次收集被中断；原有最旧优先队列已保留，点击继续即可恢复。',
        runMode: resumable.mode as CollectorRunMode,
        targetOrderCount: queue.length,
        selectedOrderCount: queue.length,
        completedOrderCount: queue.filter((entry) =>
          ['COMPLETE', 'FAILED', 'REVIEW', 'SKIPPED'].includes(entry.status)
        ).length,
        processingOrder: 'OLDEST_FIRST',
        queueCreatedAt: resumable.queue_created_at,
        queueCandidateCount: resumable.queue_candidate_count,
        oldestCandidateTime: resumable.oldest_candidate_time,
        newestCandidateTime: resumable.newest_candidate_time
      };
      return;
    }
    const latest = this.database.latestFinishedRun();
    if (!latest) {
      this.state.lastScanAt = this.database.getMeta('last_scan_at');
      return;
    }
    let summary: RunSummary;
    try {
      summary = { ...emptySummary(), ...(JSON.parse(latest.summary_json) as Partial<RunSummary>) };
    } catch {
      summary = emptySummary();
    }
    const terminalStatus: RuntimeStatus = [
      'COMPLETED',
      'COMPLETED_WITH_REVIEW',
      'COMPLETED_WITH_EXCEPTIONS',
      'FAILED'
    ].includes(latest.status)
      ? latest.status as RuntimeStatus
      : latest.status === 'INTERRUPTED_BY_SHUTDOWN'
        ? 'FAILED'
        : 'READY';
    const runMode = ['collect', 'scan-only', 'one-order', 'retry-failed', 'rescan-order']
      .includes(latest.mode)
      ? latest.mode as CollectorRunMode
      : null;
    this.state = {
      ...this.state,
      status: terminalStatus,
      runId: latest.run_id,
      lastScanAt: this.database.getMeta('last_scan_at'),
      lastError: latest.status === 'INTERRUPTED_BY_SHUTDOWN' ? 'INTERRUPTED_BY_SHUTDOWN' : null,
      summary,
      lastStableMessage: terminalStatus === 'FAILED'
        ? '最近一次 Collector 任务未正常完成。'
        : '最近 7 天收集已经结束。',
      runMode,
      targetOrderCount: summary.eligibleOrders,
      selectedOrderCount: summary.eligibleOrders,
      completedOrderCount: summary.collectedComplete + summary.reviewRequired + summary.failed,
      processingOrder: 'OLDEST_FIRST',
      queueCreatedAt: latest.queue_created_at,
      queueCandidateCount: latest.queue_candidate_count,
      oldestCandidateTime: latest.oldest_candidate_time,
      newestCandidateTime: latest.newest_candidate_time
    };
  }

  snapshot() {
    let systemOrders;
    try {
      systemOrders = this.systemOrders.audit();
    } catch (error) {
      systemOrders = {
        root: this.config.systemOrderRoot,
        exists: fs.existsSync(this.config.systemOrderRoot),
        compliantFolderCount: 0,
        maximumFolderNumber: 0,
        pendingMaximumNumber: 0,
        nextNumber: null,
        allocatedCount: this.database.listSystemOrderAllocations().length,
        formalBytes: directorySize(this.config.systemOrderRoot),
        warnings: [errorCode(error)],
        indexExists: fs.existsSync(this.config.systemOrderIndexPath),
        indexHealthy: false,
        indexStorage: 'COLLECTOR_PRIVATE_DATA' as const,
        legacyIndexExists: fs.existsSync(path.join(
          this.config.systemOrderRoot,
          '.jc-system-order-index.json'
        ))
      };
    }
    return {
      ...this.state,
      phaseElapsedSeconds: this.state.currentPhase
        ? phaseElapsedSeconds(this.state.currentPhase)
        : null,
      orderElapsedSeconds: this.state.orderStartedAt
        ? Math.max(0, Math.floor((Date.now() - Date.parse(this.state.orderStartedAt)) / 1000))
        : null,
      browserOpen: this.browser.isOpen,
      runActive: Boolean(this.activeRun),
      diagnosticActive: Boolean(this.activeDiagnostic),
      diagnosticOrder: this.activeDiagnostic?.orderNumber ?? null,
      buildCommit: this.config.buildCommit,
      boundAccount: this.database.getMeta('bound_account_name'),
      processedOrderCount: this.database.listProcessedOrders().length,
      stagingBytes: directorySize(this.config.paths.staging),
      failureBytes: directorySize(this.config.paths.failures),
      stagingOrderCount: directDirectoryCount(this.config.paths.staging),
      metadataFileCount: directFileCount(this.config.paths.metadata),
      partialFileCount: directFileCount(this.config.paths.partial),
      failureOrderCount: directDirectoryCount(this.config.paths.failures),
      runtimeBytes: directorySize(this.config.paths.runtime),
      logBytes: directorySize(this.config.paths.logs),
      lockFileCount: directFileCount(this.config.paths.locks),
      systemOrders,
      scanDays: this.config.scanDays,
      timezone: this.config.timezone
    };
  }

  async open1688(): Promise<void> {
    await this.browser.bringToFront();
  }

  start(mode: CollectorRunMode, orderNumber?: string): { accepted: boolean; runId: string | null } {
    if (this.activeRun || this.activeDiagnostic) return { accepted: false, runId: this.state.runId };
    this.lastRequestedMode = mode;
    this.lastRequestedOrder = orderNumber;
    const runId = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    this.state = {
      ...this.state,
      status: 'STARTING',
      runId,
      currentOrder: null,
      lastError: null,
      pauseReason: null,
      lastIssue: null,
      waitProgress: null,
      lastStableMessage: null,
      pageSizeFallback: false,
      runMode: mode,
      targetOrderCount: mode === 'one-order' ? 1 : null,
      selectedOrderCount: 0,
      currentOrderIndex: null,
      currentProductOrdinal: null,
      currentPhase: null,
      completedOrderCount: 0,
      orderStartedAt: null,
      processingOrder: 'OLDEST_FIRST',
      queueCreatedAt: null,
      queueCandidateCount: 0,
      oldestCandidateTime: null,
      newestCandidateTime: null
    };
    this.pauseRequested = false;
    this.activeRun = this.run(mode, runId, orderNumber).finally(() => {
      this.activeRun = null;
    });
    return { accepted: true, runId };
  }

  printDiagnosticPolicy(order: StoredOrder): {
    eligible: boolean;
    error: string | null;
    latest: PrintDiagnosticResult | null;
  } {
    const error = latestPrintDiagnosticError(this.database, order);
    return {
      eligible: printDiagnosticEligible(order, error),
      error,
      latest: this.latestDiagnostics.get(order.order_number) ?? null
    };
  }

  printDiagnosticPolicies(orders: readonly StoredOrder[]): Map<string, {
    eligible: boolean;
    error: string | null;
    latest: PrintDiagnosticResult | null;
  }> {
    const errors = latestPrintDiagnosticErrors(this.database, orders);
    return new Map(orders.map((order) => {
      const error = errors.get(order.order_number) ?? null;
      return [order.order_number, {
        eligible: printDiagnosticEligible(order, error),
        error,
        latest: this.latestDiagnostics.get(order.order_number) ?? null
      }] as const;
    }));
  }

  exportPrintDiagnostic(orderNumber: string): Promise<PrintDiagnosticResult> {
    if (this.activeRun) return Promise.reject(new Error('COLLECTOR_ALREADY_RUNNING'));
    if (this.activeDiagnostic) {
      return this.activeDiagnostic.orderNumber === orderNumber
        ? this.activeDiagnostic.promise
        : Promise.reject(new Error('DIAGNOSTIC_ALREADY_RUNNING'));
    }
    const order = this.database.getOrder(orderNumber);
    if (!order) return Promise.reject(new Error('ORDER_NOT_FOUND'));
    const policy = this.printDiagnosticPolicy(order);
    if (!policy.eligible) return Promise.reject(new Error('PRINT_DIAGNOSTIC_NOT_ALLOWED'));
    const promise = this.runPrintDiagnostic(order).then((result) => {
      this.latestDiagnostics.set(orderNumber, result);
      return result;
    }).finally(() => {
      this.activeDiagnostic = null;
    });
    this.activeDiagnostic = { orderNumber, promise };
    return promise;
  }

  latestPrintDiagnostic(orderNumber: string): PrintDiagnosticResult | null {
    return this.latestDiagnostics.get(orderNumber) ?? null;
  }

  private async runPrintDiagnostic(order: StoredOrder): Promise<PrintDiagnosticResult> {
    const expectedProducts = readExpectedProducts(
      this.config,
      this.database,
      order.order_number
    );
    if (expectedProducts.length !== order.product_line_count) {
      throw new Error('DIAGNOSTIC_EXPECTED_PRODUCT_COUNT_MISMATCH');
    }
    const collectorDbBefore = collectorDiagnosticDatabaseSnapshot(
      this.database,
      order.order_number
    );
    const productionPath = productionDatabasePath(this.config);
    const productionDbBefore = productionDatabaseSnapshot(productionPath);
    const page = await this.browser.pageForDiagnostic();
    try {
      return await capturePrintDiagnostic({
        page,
        order,
        expectedProducts,
        requestedUrl: buildPrintDiagnosticUrl(this.config, order),
        outputRoot: path.join(this.config.paths.runtime, 'diagnostics'),
        timeoutMs: this.config.printPageTimeoutMs,
        pollIntervalMs: Math.max(100, Math.min(this.config.pollIntervalMs, 500)),
        collectorDbBefore,
        productionDbBefore,
        afterSnapshots: () => ({
          collector: collectorDiagnosticDatabaseSnapshot(this.database, order.order_number),
          production: productionDatabaseSnapshot(productionPath)
        })
      });
    } finally {
      await page.close().catch(() => undefined);
    }
  }

  pause(reason = 'USER_PAUSED'): void {
    this.pauseRequested = true;
    this.state.status = 'PAUSED';
    this.state.pauseReason = reason;
  }

  resume(): void {
    if (this.activeDiagnostic) throw new Error('DIAGNOSTIC_ALREADY_RUNNING');
    const previousReason = this.state.pauseReason;
    this.pauseRequested = false;
    this.state.pauseReason = null;
    if (this.activeRun) this.state.status = 'RUNNING';
    else if (previousReason && ['ORDER_SORT_UNKNOWN', 'PAGE_SIZE_100_NOT_CONFIRMED', 'NEXT_PAGE_NOT_CONFIRMED'].includes(previousReason)) {
      this.state.status = 'PAUSED';
      this.state.pauseReason = previousReason;
      this.state.lastError = 'ORDER_LIST_RESCAN_REQUIRED';
    } else if (previousReason && ['LOGIN_EXPIRED', 'CAPTCHA_REQUIRED'].includes(previousReason)) {
      this.start(this.lastRequestedMode, this.lastRequestedOrder);
    } else if (previousReason === 'INTERRUPTED_BY_SHUTDOWN') {
      const resumable = this.database.latestResumableRun();
      if (!resumable) {
        this.state.status = 'READY';
        this.state.lastError = null;
      } else {
        this.state.status = 'STARTING';
        this.state.lastError = null;
        this.state.runId = resumable.run_id;
        this.activeRun = this.run('resume-queue', resumable.run_id).finally(() => {
          this.activeRun = null;
        });
      }
    } else {
      this.state.status = 'READY';
    }
    for (const resolve of this.resumeWaiters.splice(0)) resolve();
  }

  private async pausePoint(): Promise<void> {
    while (this.pauseRequested) {
      await new Promise<void>((resolve) => this.resumeWaiters.push(resolve));
    }
  }

  private startPhase(
    runId: string,
    name: CollectorPhaseName,
    timeoutMs: number,
    detail: string,
    ordinal: number | null = null,
    attempt = 1
  ): void {
    const now = new Date().toISOString();
    this.diagnosticsForCurrentRun()?.setPhase(name);
    this.state.currentProductOrdinal = ordinal;
    this.state.currentPhase = {
      name,
      startedAt: now,
      lastProgressAt: now,
      timeoutSeconds: Math.ceil(timeoutMs / 1000),
      orderSuffix: this.state.currentOrder?.slice(-6) ?? null,
      ordinal,
      attempt,
      detail
    };
    this.database.event(runId, this.state.currentOrder, 'PHASE_STARTED', JSON.stringify(this.state.currentPhase));
  }

  private touchPhase(detail?: string): void {
    if (!this.state.currentPhase) return;
    this.state.currentPhase.lastProgressAt = new Date().toISOString();
    if (detail) this.state.currentPhase.detail = detail;
  }

  private finishPhase(runId: string, outcome: 'COMPLETED' | 'FAILED' | 'TIMEOUT', detail?: string): void {
    const phase = this.state.currentPhase;
    if (!phase || phase.finishedAt) return;
    const persistedDetail = outcome === 'COMPLETED'
      ? detail ?? phase.detail
      : persistedCollectorErrorCode(new Error(detail ?? phase.detail));
    this.touchPhase(outcome === 'COMPLETED' ? detail : persistedDetail);
    phase.finishedAt = new Date().toISOString();
    phase.outcome = outcome;
    this.diagnosticsForCurrentRun()?.setPhase(null);
    this.database.event(runId, this.state.currentOrder, `PHASE_${outcome}`, JSON.stringify({
      ...phase,
      elapsedSeconds: phaseElapsedSeconds(phase),
      detail: persistedDetail
    }));
  }

  private async boundedPhase<T>(
    runId: string,
    name: CollectorPhaseName,
    timeoutMs: number,
    detail: string,
    operation: (signal?: AbortSignal) => Promise<T>,
    input?: { ordinal?: number | null; attempt?: number; onTimeout?: () => void }
  ): Promise<T> {
    this.startPhase(
      runId,
      name,
      timeoutMs,
      detail,
      input?.ordinal ?? null,
      input?.attempt ?? 1
    );
    try {
      const result = await withPhaseTimeout(
        (signal) => operation(signal),
        timeoutMs,
        `${name}_TIMEOUT`,
        () => {
          const diagnostics = this.diagnosticsForCurrentRun();
          if (diagnostics) {
            this.timeoutDiagnostic = {
              runId,
              evidence: diagnostics.evidence(
                'PHASE_TIMEOUT', diagnostics.evidence('RUN_FAILED').currentOperation
              )
            };
            try {
              this.database.event(runId, null, 'RUN_DIAGNOSTICS_IMMEDIATE', JSON.stringify(this.timeoutDiagnostic.evidence));
            } catch {
              // Persist cached timeout evidence before asynchronous unwinding or cleanup, best-effort.
            }
          }
          input?.onTimeout?.();
        }
      );
      this.finishPhase(runId, 'COMPLETED');
      return result;
    } catch (error) {
      const code = errorCode(error);
      this.finishPhase(runId, code.endsWith('_TIMEOUT') ? 'TIMEOUT' : 'FAILED', code);
      throw error;
    }
  }

  private diagnosticsForCurrentRun(): CollectorDiagnostics | null {
    return activeCollectorDiagnostics() ?? this.diagnostics;
  }

  private diagnosticOperation<T>(
    started: string,
    completed: string,
    failed: string,
    budgetMs: number | null,
    operation: () => Promise<T>
  ): Promise<T> {
    const diagnostics = this.diagnosticsForCurrentRun();
    return diagnostics
      ? diagnostics.operation({ started, completed, failed, budgetMs }, operation)
      : operation();
  }

  private run(mode: CollectorRunMode, runId: string, orderNumber?: string): Promise<void> {
    const diagnostics = new CollectorDiagnostics(runId, (evidence) => {
      if (this.diagnostics !== diagnostics) return;
      try {
        this.database.event(runId, null, 'OPERATION_STALLED', JSON.stringify(evidence));
      } catch {
        // A diagnostic persistence failure must not affect the Collector run.
      }
    });
    this.diagnostics = diagnostics;
    this.browser.setDiagnosticRun(diagnostics);
    diagnostics.mark('RUN_EXECUTION_ENTER');
    return runWithCollectorDiagnostics(diagnostics, () => this.runScoped(mode, runId, orderNumber, diagnostics));
  }

  private async runScoped(
    mode: CollectorRunMode,
    runId: string,
    orderNumber: string | undefined,
    diagnostics: CollectorDiagnostics
  ): Promise<void> {
    const isResume = mode === 'resume-queue';
    const resumable = isResume ? this.database.latestResumableRun() : null;
    let failureEvidence: DiagnosticEvidence | null = null;
    let summary = emptySummary();
    if (resumable) {
      try {
        summary = { ...summary, ...(JSON.parse(resumable.summary_json) as Partial<RunSummary>) };
      } catch {
        summary = emptySummary();
      }
      this.database.resumeRun(runId);
      this.state.runMode = resumable.mode as CollectorRunMode;
    } else {
      this.database.startRun(runId, mode);
    }
    try {
      await this.browser.open();
      const currentSession = await this.browser.getSession();
      let activeListPage = currentSession.listPage;
      let session = currentSession.session;
      diagnostics.mark('AUTH_CHECK_START');
      diagnostics.mark('AUTH_CHECK_END');
      if (session.captcha) {
        this.pause('CAPTCHA_REQUIRED');
        this.database.finishRun(runId, 'PAUSED', summary);
        return;
      }
      if (!session.loggedIn) {
        this.state.status = 'LOGIN_REQUIRED';
        this.state.pauseReason = '请在1688专用窗口完成扫码登录';
        const authenticated = await this.browser.waitForAuthenticatedSession();
        activeListPage = authenticated.listPage;
        session = authenticated.session;
        diagnostics.mark('AUTH_CHECK_START');
        diagnostics.mark('AUTH_CHECK_END');
        if (session.captcha) {
          this.pause('CAPTCHA_REQUIRED');
          this.database.finishRun(runId, 'PAUSED', summary);
          return;
        }
        if (!session.loggedIn) throw new Error('LOGIN_EXPIRED');
        this.state.pauseReason = null;
      }
      await this.diagnosticOperation(
        'ACCOUNT_BIND_START', 'ACCOUNT_BIND_END', 'ACCOUNT_BIND_FAILED', null,
        async () => this.database.bindOrVerifyAccount(session.accountName, session.accountId)
      );
      if (!isResume) {
        this.state.status = 'SCANNING';
        this.browser.beginOrderPageReadiness(activeListPage);
        diagnostics.mark('SCANNING_PAGE_SIZE_ENTER');
        const pageSize = await this.boundedPhase(
          runId,
          'SCANNING_PAGE_SIZE',
          this.config.pageSizeTimeoutMs,
          '确认订单列表并切换每页100条',
          async (signal) => {
            await this.browser.ensureAllOrdersPage(activeListPage, signal);
            return this.browser.ensurePreferredPageSize(activeListPage, signal);
          },
          {
            onTimeout: () => this.browser.reportOrderPageTimeout(
              activeListPage, this.config.pageSizeTimeoutMs, 'SCANNING_PAGE_SIZE_TIMEOUT'
            )
          }
        );
        this.state.activePageSize = pageSize.pageSize;
        this.state.pageSizeFallback = pageSize.fallback;
        this.state.waitProgress = null;
        this.state.lastStableMessage = pageSize.fallback
          ? `100条加载失败，已安全降级为50条；第1页已稳定，共读取${pageSize.snapshot.orderCardCount}张订单卡。`
          : `订单列表已稳定，共读取${pageSize.snapshot.orderCardCount}张订单卡。`;
      }
      let candidates: OrderSummary[];
      const historicalCandidateNumbers = new Set<string>();
      if (isResume) {
        const durableQueue = this.database.listRunQueue(runId);
        candidates = durableQueue
          .filter((entry) => ['PENDING', 'PROCESSING'].includes(entry.status))
          .map((entry) => ({
            orderNumber: entry.order_number,
            orderTime: entry.order_time,
            rawStatus: entry.raw_status,
            normalizedStatus: entry.normalized_status,
            detailUrl: entry.detail_url,
            sourcePage: entry.source_page ?? undefined,
            sourceCardIndex: entry.source_card_index ?? undefined
          }));
        this.state.queueCreatedAt = resumable?.queue_created_at ?? null;
        this.state.queueCandidateCount = durableQueue.length;
        this.state.oldestCandidateTime = resumable?.oldest_candidate_time ?? null;
        this.state.newestCandidateTime = resumable?.newest_candidate_time ?? null;
        this.state.targetOrderCount = durableQueue.length;
        this.state.selectedOrderCount = durableQueue.length;
        this.state.completedOrderCount = durableQueue.length - candidates.length;
      } else if (mode === 'retry-failed') {
        candidates = this.database.failedOrReview().map(this.storedToSummary);
      } else if (mode === 'rescan-order' && orderNumber) {
        const stored = this.database.getOrder(orderNumber);
        if (!stored) throw new Error('ORDER_NOT_FOUND');
        candidates = [this.storedToSummary(stored)];
      } else {
        const historicalAtStart = new Map(
          this.database.historicalTracked()
            .map(this.storedToSummary)
            .map((order) => [order.orderNumber, order])
        );
        candidates = await this.scanRecent(activeListPage, summary, historicalAtStart, runId);
        const recentNumbers = new Set(candidates.map((order) => order.orderNumber));
        const historical = [...historicalAtStart.values()]
          .filter((order) => !recentNumbers.has(order.orderNumber));
        for (const order of historical) historicalCandidateNumbers.add(order.orderNumber);
        summary.historicalTracked = historical.length;
        candidates.push(...historical);
      }
      if (!isResume) {
        this.state.lastScanAt = new Date().toISOString();
        this.database.setMeta('last_scan_at', this.state.lastScanAt);
      }
      if (mode === 'scan-only') {
        this.startPhase(runId, 'SELECTING_CANDIDATES', 15_000, '生成可收集订单只读预览');
        const previewCandidates = candidates.filter((candidate) => {
          const evidence = this.oneOrderEvidence(candidate);
          const reason = oneOrderExclusionReason(candidate, evidence);
          if (!reason) return true;
          if (
            reason === 'STATUS_NOT_ELIGIBLE' &&
            historicalCandidateNumbers.has(candidate.orderNumber) &&
            TRACKED_STATUSES.has(candidate.normalizedStatus)
          ) return true;
          return reason === 'VERIFIED_STAGING' && !evidence.successfulManifest;
        });
        const previewQueue = buildCollectionQueue(previewCandidates);
        this.database.recordRunQueuePreview(runId, previewQueue);
        this.state.queueCreatedAt = new Date().toISOString();
        this.state.queueCandidateCount = previewQueue.length;
        this.state.oldestCandidateTime = previewQueue[0]?.orderTime ?? null;
        this.state.newestCandidateTime = previewQueue.at(-1)?.orderTime ?? null;
        this.state.targetOrderCount = previewQueue.length;
        this.state.selectedOrderCount = previewQueue.length;
        this.state.completedOrderCount = 0;
        this.state.lastStableMessage = `只读扫描完成；可收集队列预览${previewQueue.length}笔，未建立可恢复队列。`;
        this.finishPhase(runId, 'COMPLETED', `${previewQueue.length}笔预览候选，未写入收集队列`);
        this.finishStatus(runId, summary);
        return;
      }
      this.startPhase(runId, 'SELECTING_CANDIDATES', 15_000, '筛选尚未处理的可收集订单');
      let previouslyHandledForOneOrder = 0;
      if (isResume) {
        // The queue was already filtered and frozen before the interrupted run.
      } else if (mode === 'one-order') {
        candidates = candidates.filter((candidate) => {
          const reason = oneOrderExclusionReason(candidate, this.oneOrderEvidence(candidate));
          if (!reason) return true;
          if (reason === 'MANUALLY_IGNORED' || reason === 'STATUS_NOT_ELIGIBLE') summary.skipped += 1;
          else {
            previouslyHandledForOneOrder += 1;
            summary.alreadyComplete += 1;
          }
          return false;
        });
      } else if (mode === 'collect') {
        candidates = candidates.filter((candidate) => {
          const evidence = this.oneOrderEvidence(candidate);
          const reason = oneOrderExclusionReason(candidate, evidence);
          if (!reason) return true;
          if (
            reason === 'STATUS_NOT_ELIGIBLE' &&
            historicalCandidateNumbers.has(candidate.orderNumber) &&
            TRACKED_STATUSES.has(candidate.normalizedStatus)
          ) {
            return true;
          }
          if (reason === 'STATUS_NOT_ELIGIBLE' || reason === 'MANUALLY_IGNORED') {
            summary.skipped += 1;
          } else if (reason === 'VERIFIED_STAGING' && !evidence.successfulManifest) {
            // A complete staging folder without a successful manifest must be
            // resumed and published, not silently treated as already handled.
            return true;
          } else {
            summary.alreadyComplete += 1;
          }
          return false;
        });
      }
      const invalidTimeCandidates = candidates.filter((candidate) => parseOrderTime(candidate.orderTime) == null);
      for (const candidate of invalidTimeCandidates) {
        const stored = this.database.getOrder(candidate.orderNumber);
        if (stored) {
          this.database.updateCollection(candidate.orderNumber, {
            status: 'REVIEW_REQUIRED',
            error: 'ORDER_TIME_PARSE_FAILED'
          });
        }
        summary.reviewRequired += 1;
      }
      let queue: CollectionQueueEntry[];
      if (isResume) {
        const positionByOrder = new Map(
          this.database.listRunQueue(runId).map((entry) => [entry.order_number, entry.queue_position])
        );
        queue = candidates
          .map((candidate) => ({ ...candidate, queuePosition: positionByOrder.get(candidate.orderNumber)! }))
          .sort((left, right) => left.queuePosition - right.queuePosition);
      } else {
        queue = buildCollectionQueue(candidates);
        if (mode === 'one-order') queue = queue.slice(0, 1);
        this.database.saveRunQueue(runId, queue);
        this.state.queueCreatedAt = new Date().toISOString();
        this.state.queueCandidateCount = queue.length;
        this.state.oldestCandidateTime = queue[0]?.orderTime ?? null;
        this.state.newestCandidateTime = queue.at(-1)?.orderTime ?? null;
      }
      this.state.targetOrderCount = isResume
        ? this.database.listRunQueue(runId).length
        : queue.length;
      this.state.selectedOrderCount = this.state.targetOrderCount;
      if (mode === 'one-order' && queue.length === 0) {
        this.state.lastStableMessage = previouslyHandledForOneOrder > 0
          ? `已跳过${previouslyHandledForOneOrder}笔此前已处理订单；最近7天没有尚未处理的可测试订单。`
          : '最近7天没有尚未处理的可测试订单；没有下载文件，也没有把任何订单标记为失败。';
        this.finishStatus(runId, summary);
        return;
      }
      this.database.updateRunProgress(runId, 'COLLECTING', summary);
      this.finishPhase(runId, 'COMPLETED', `${queue.length}笔待处理，按最旧到最新排序`);
      this.state.status = 'COLLECTING';
      const maxCollectOrders = mode === 'one-order' ? 1 : Number.POSITIVE_INFINITY;
      let attempted = 0;
      for (const candidate of queue) {
        this.state.currentOrder = null;
        await this.pausePoint();
        if (attempted >= maxCollectOrders) break;
        this.state.currentOrder = candidate.orderNumber;
        this.state.orderStartedAt = new Date().toISOString();
        if (mode === 'one-order') {
          const reason = oneOrderExclusionReason(candidate, this.oneOrderEvidence(candidate));
          if (reason) {
            if (reason === 'MANUALLY_IGNORED' || reason === 'STATUS_NOT_ELIGIBLE') summary.skipped += 1;
            else {
              previouslyHandledForOneOrder += 1;
              summary.alreadyComplete += 1;
            }
            continue;
          }
        } else {
          const stored = this.database.getOrder(candidate.orderNumber);
          if (stored?.manual_ignored) {
            summary.skipped += 1;
            continue;
          }
        }
        if (!ELIGIBLE_STATUSES.has(candidate.normalizedStatus) && !TRACKED_STATUSES.has(candidate.normalizedStatus)) {
          summary.skipped += 1;
          continue;
        }
        attempted += 1;
        this.state.currentOrderIndex = candidate.queuePosition;
        this.database.markRunQueueEntry(runId, candidate.orderNumber, 'PROCESSING');
        const result = await this.processOrder(candidate, runId);
        if (result === 'collected') {
          summary.collectedComplete += 1;
        } else if (result === 'already') {
          summary.alreadyComplete += 1;
        } else if (result === 'review') summary.reviewRequired += 1;
        else if (result === 'failed') summary.failed += 1;
        else summary.skipped += 1;
        const allocation = this.database.getSystemOrderAllocation(candidate.orderNumber);
        this.database.markRunQueueEntry(
          runId,
          candidate.orderNumber,
          result === 'collected' ? 'COMPLETE'
            : result === 'failed' ? 'FAILED'
              : result === 'review' ? 'REVIEW'
                : 'SKIPPED',
          allocation?.system_order_number ?? null
        );
        this.database.updateRunProgress(runId, 'COLLECTING', summary);
        if (result !== 'already' && result !== 'skipped') this.state.completedOrderCount += 1;
        if (mode === 'one-order') {
          if (result === 'already' || result === 'skipped') {
            attempted -= 1;
            this.state.currentOrderIndex = null;
            previouslyHandledForOneOrder += result === 'already' ? 1 : 0;
            this.state.lastStableMessage = '该订单此前已处理，本轮已跳过；正在寻找下一笔尚未处理订单。';
            continue;
          }
          const skippedPrefix = previouslyHandledForOneOrder > 0
            ? `已跳过${previouslyHandledForOneOrder}笔此前已处理订单。`
            : '';
          this.state.lastStableMessage = result === 'collected'
            ? `${skippedPrefix}${this.state.lastStableMessage ?? '测试订单处理完成。'} 任务已结束，只处理了这一笔新订单。`
            : `${skippedPrefix}测试订单失败，任务已结束。不会继续处理其他订单。`;
          break;
        }
      }
      this.state.currentOrder = null;
      if (mode === 'one-order' && attempted === 0) {
        this.state.lastStableMessage =
          `已跳过${previouslyHandledForOneOrder}笔此前已处理订单；最近7天没有尚未处理的可测试订单。`;
      }
      this.startPhase(runId, 'FINALIZING_RUN', 15_000, '核对本轮订单终态');
      this.state.lastStableMessage = this.state.lastStableMessage ??
        '本轮已按最旧订单到最新订单顺序完成。';
      this.finishStatus(runId, summary);
      this.finishPhase(runId, 'COMPLETED');
    } catch (error) {
      const code = errorCode(error);
      const persistedCode = persistedCollectorErrorCode(error);
      const timeoutEvidence = this.timeoutDiagnostic?.runId === runId &&
          code === `${this.timeoutDiagnostic.evidence.phaseName}_TIMEOUT`
        ? this.timeoutDiagnostic.evidence : null;
      failureEvidence = timeoutEvidence ?? diagnostics.evidence(
          code.endsWith('_TIMEOUT') ? 'PHASE_TIMEOUT' : 'RUN_FAILED',
          diagnostics.evidence('RUN_FAILED').currentOperation
        );
      if (!timeoutEvidence) {
        try {
          this.database.event(runId, null, 'RUN_DIAGNOSTICS_IMMEDIATE', JSON.stringify(failureEvidence));
        } catch {
          // Persist the failure boundary before browser cleanup, best-effort.
        }
      }
      const pauseable = [
        'ACCOUNT_SWITCH_BLOCKED',
        'LOGIN_EXPIRED',
        'CAPTCHA_REQUIRED',
        'ORDER_SORT_UNKNOWN',
        'PAGE_SIZE_100_NOT_CONFIRMED',
        'NEXT_PAGE_NOT_CONFIRMED'
      ].includes(code);
      this.state.status = pauseable ? 'PAUSED' : 'FAILED';
      if (this.state.currentPhase && !this.state.currentPhase.finishedAt) {
        this.finishPhase(runId, code.endsWith('_TIMEOUT') ? 'TIMEOUT' : 'FAILED', code);
      }
      this.state.pauseReason = pauseable ? code : null;
      this.state.lastError = persistedCode;
      this.state.lastIssue = error instanceof CollectorRuntimeError ? error.issue : this.state.lastIssue;
      if (!this.state.lastIssue && ['PAGE_SIZE_100_NOT_CONFIRMED', 'NEXT_PAGE_NOT_CONFIRMED'].includes(code)) {
        const progress = this.state.waitProgress;
        this.state.lastIssue = {
          code,
          message: code === 'PAGE_SIZE_100_NOT_CONFIRMED'
            ? '每页100条与安全降级50条都未能确认，已安全暂停。'
            : '下一页未能确认，已安全暂停。',
          pageNumber: progress?.page,
          downloadStarted: false,
          filesWritten: false,
          recovery: '页面恢复正常后，请重新开始扫描；系统不会无限刷新或继续使用旧页面。',
          waitedMs: progress?.elapsedMs,
          pageSize: progress?.pageSize,
          orderCardCount: progress?.orderCardCount,
          refreshed: progress?.refreshed,
          fallback: progress?.fallback
        };
      }
      this.database.event(runId, this.state.currentOrder, persistedCode, persistedCode);
      this.database.finishRun(runId, this.state.status, summary);
      this.logger.write('ERROR', 'run_failed', { runId, code: persistedCode });
    } finally {
      this.state.currentOrder = null;
      this.state.summary = summary;
      if (!['PAUSED', 'FAILED'].includes(this.state.status)) this.state.waitProgress = null;
      try {
        if (this.state.currentPhase?.outcome === 'TIMEOUT') await this.browser.close();
        else await this.browser.closeWorkPage();
      } finally {
        this.browser.setDiagnosticRun(null);
        if (failureEvidence) {
          const finalEvidence = diagnostics.evidence(
            failureEvidence.trigger,
            failureEvidence.currentOperation
          );
          try {
            this.database.event(runId, null, 'RUN_DIAGNOSTICS_FINAL', JSON.stringify(finalEvidence));
          } catch {
            // Diagnostics remain best-effort and never alter run status.
          }
        } else if (/^COMPLETED/.test(this.state.status)) {
          try {
            this.database.event(runId, null, 'RUN_DIAGNOSTICS_SUMMARY', JSON.stringify(diagnostics.successSummary()));
          } catch {
            // Diagnostics remain best-effort and never alter run status.
          }
        }
        diagnostics.dispose();
        if (this.diagnostics === diagnostics) this.diagnostics = null;
        if (this.timeoutDiagnostic?.runId === runId) this.timeoutDiagnostic = null;
      }
    }
  }

  private finishStatus(runId: string, summary: RunSummary): void {
    const hasExceptions = summary.failed > 0 || summary.reviewRequired > 0 || summary.unknown > 0;
    this.state.status = hasExceptions ? 'COMPLETED_WITH_REVIEW' : 'COMPLETED';
    this.state.summary = summary;
    this.database.finishRun(runId, this.state.status, summary);
  }

  private storedToSummary = (order: StoredOrder): OrderSummary => ({
    orderNumber: order.order_number,
    orderTime: order.order_time,
    rawStatus: order.raw_status,
    normalizedStatus: order.normalized_status,
    detailUrl: order.detail_url
  });

  private oneOrderEvidence(candidate: OrderSummary): OneOrderCandidateEvidence {
    const stored = this.database.getOrder(candidate.orderNumber);
    const metadataPath = path.join(this.config.paths.metadata, `${candidate.orderNumber}.manifest.json`);
    let successfulMetadata = false;
    try {
      successfulMetadata = (
        JSON.parse(fs.readFileSync(metadataPath, 'utf8')) as { collectionStatus?: string }
      ).collectionStatus === 'COLLECTED_COMPLETE';
    } catch {
      successfulMetadata = false;
    }
    const staging = stagingImportShape(orderStagingDir(this.config.paths, candidate.orderNumber));
    const verifiedStaging = Boolean(
      stored &&
      stored.product_line_count > 0 &&
      staging.valid &&
      staging.pdfs.length === 1 &&
      staging.images.length === stored.product_line_count
    );
    return {
      stored,
      successfulManifest: successfulMetadata || this.database.hasSuccessfulManifest(candidate.orderNumber),
      verifiedStaging
    };
  }

  private async scanRecent(
    listPage: Page,
    summary: RunSummary,
    historicalAtStart: Map<string, OrderSummary>,
    runId: string
  ): Promise<OrderSummary[]> {
    const cutoff = cutoffForLastDays(new Date(), this.config.scanDays);
    const found = new Map<string, OrderSummary>();
    const seen = new Set<string>();
    let bufferConsumed = false;
    let previousOldest: OrderSummary | null = null;
    this.startPhase(runId, 'SCANNING_PAGE', this.config.pageNavigationTimeoutMs, '扫描第1页订单');
    let currentSnapshot = await this.browser.waitForStableOrderList(listPage, {
      expectedPage: 1,
      expectedPageSize: this.state.activePageSize,
      step: '正在确认第1页订单稳定……'
    });
    if (currentSnapshot.readinessStatus === 'READY_EMPTY') {
      this.finishPhase(runId, 'COMPLETED', '订单页面已确认为空');
      return [];
    }
    this.state.waitProgress = null;
    for (let pageNumber = 1; pageNumber <= 200; pageNumber += 1) {
      await this.pausePoint();
      if (pageNumber > 1) {
        this.startPhase(
          runId,
          bufferConsumed ? 'SCANNING_BUFFER_PAGE' : 'SCANNING_PAGE',
          this.config.pageNavigationTimeoutMs,
          `扫描第${pageNumber}页订单`
        );
        const nextSnapshot = await this.browser.goToNextOrderPage(
          listPage,
          pageNumber,
          this.state.activePageSize,
          currentSnapshot.orderIds
        );
        if (!nextSnapshot) {
          this.finishPhase(runId, 'COMPLETED', '已经到达订单列表末页');
          break;
        }
        currentSnapshot = nextSnapshot;
        this.state.waitProgress = null;
        this.state.lastStableMessage =
          `第${pageNumber}页订单已稳定，共读取${currentSnapshot.orderCardCount}张订单卡。`;
      }
      const session = await this.diagnosticOperation(
        'SESSION_STATE_START', 'SESSION_STATE_END', 'SESSION_STATE_FAILED',
        this.config.orderListTimeoutMs, () => sessionState(listPage)
      );
      if (session.captcha) throw new Error('CAPTCHA_REQUIRED');
      if (!session.loggedIn) throw new Error('LOGIN_EXPIRED');
      const orders = await parseOrderCards(listPage);
      if (orders.length === 0) {
        this.finishPhase(runId, 'COMPLETED', `第${pageNumber}页没有订单`);
        break;
      }
      for (const [sourceCardIndex, parsedOrder] of orders.entries()) {
        const order: OrderSummary = {
          ...parsedOrder,
          sourcePage: pageNumber,
          sourceCardIndex
        };
        if (seen.has(order.orderNumber)) continue;
        seen.add(order.orderNumber);
        const time = parseOrderTime(order.orderTime);
        if (!time) {
          const priorHistorical = historicalAtStart.has(order.orderNumber);
          if (priorHistorical) {
            this.database.upsertSummary(order);
            historicalAtStart.set(order.orderNumber, order);
          } else {
            summary.bufferOrdersReadNotPersisted += 1;
          }
          summary.reviewRequired += 1;
          const issue: RuntimeIssue = {
            code: 'ORDER_TIME_PARSE_FAILED',
            message: '订单时间无法识别，订单已列为需检查，其他订单继续扫描。',
            pageNumber,
            orderSuffix: order.orderNumber.slice(-6),
            rawTime: order.orderTime || '(空白)',
            downloadStarted: false,
            filesWritten: false,
            recovery: '无需继续；检查该订单时间后重新扫描该订单。'
          };
          this.state.lastError = issue.code;
          this.state.lastIssue = issue;
          this.database.event(this.state.runId, priorHistorical ? order.orderNumber : null, issue.code, JSON.stringify(issue));
          continue;
        }
        if (time >= cutoff) {
          this.database.upsertSummary(order);
          this.countStatus(summary, order.normalizedStatus);
          found.set(order.orderNumber, order);
        } else if (historicalAtStart.has(order.orderNumber)) {
          this.database.upsertSummary(order);
          historicalAtStart.set(order.orderNumber, order);
        } else {
          summary.bufferOrdersReadNotPersisted += 1;
        }
      }

      const conflict = findOrderSortConflict(orders);
      if (conflict) throw this.sortError(pageNumber, conflict.previous, conflict.next);
      const validOrders = orders.filter((order) => parseOrderTime(order.orderTime) != null);
      const newest = validOrders[0] ?? null;
      if (previousOldest && newest &&
          parseOrderTime(previousOldest.orderTime)!.getTime() < parseOrderTime(newest.orderTime)!.getTime()) {
        throw this.sortError(pageNumber, previousOldest, newest);
      }
      previousOldest = validOrders.at(-1) ?? previousOldest;
      this.finishPhase(runId, 'COMPLETED', `第${pageNumber}页读取${orders.length}笔`);
      if (bufferConsumed) break;
      if (shouldReadBufferPage(orders, cutoff)) bufferConsumed = true;
    }
    summary.recentOrders = found.size;
    summary.eligibleOrders = [...found.values()].filter((order) => ELIGIBLE_STATUSES.has(order.normalizedStatus)).length;
    return [...found.values()];
  }

  private sortError(pageNumber: number, previous: OrderSummary, next: OrderSummary): CollectorRuntimeError {
    return new CollectorRuntimeError({
      code: 'ORDER_SORT_UNKNOWN',
      message: '订单排序异常，已安全暂停。',
      pageNumber,
      previousOrderSuffix: previous.orderNumber.slice(-6),
      previousTime: previous.orderTime,
      nextOrderSuffix: next.orderNumber.slice(-6),
      nextTime: next.orderTime,
      downloadStarted: false,
      filesWritten: false,
      recovery: '不要点继续；确认页面排序恢复后重新开始扫描。'
    });
  }

  private async waitForPageValue<T>(
    page: Page,
    step: string,
    timeoutMs: number,
    inspect: () => Promise<T>,
    timeoutCode: string
  ): Promise<T> {
    let lastInspectionError: string | null = null;
    let result;
    try {
      result = await pollUntil<{ value: T | null; error: string | null }>({
        timeoutMs,
        intervalMs: this.config.pollIntervalMs,
        guard: async () => {
          await this.pausePoint();
          const access = await explicitPageAccessState(page);
          if (access === 'CAPTCHA_REQUIRED') throw new Error('CAPTCHA_REQUIRED');
          if (access === 'LOGIN_REQUIRED') throw new Error('LOGIN_EXPIRED');
        },
        inspect: async () => {
          try {
            return { value: await inspect(), error: null };
          } catch (error) {
            lastInspectionError = error instanceof Error ? error.message : String(error);
            return { value: null, error: errorCode(error) };
          }
        },
        ready: (current) => current.value != null,
        onProgress: ({ elapsedMs, timeoutMs: maximum }) => {
          this.state.waitProgress = {
            step,
            elapsedMs,
            timeoutMs: maximum,
            page: 0,
            pageSize: this.state.activePageSize,
            orderCardCount: 0,
            refreshed: false,
            fallback: this.state.pageSizeFallback
          };
        },
        timeoutCode
      });
    } catch (error) {
      if (errorCode(error) === timeoutCode && lastInspectionError) {
        const inspectionCode = String(lastInspectionError).split(':', 1)[0] ?? '';
        if (PRINT_CONTENT_REVIEW_CODES.has(inspectionCode)) {
          throw new Error(inspectionCode);
        }
        throw new Error(`${timeoutCode}:${lastInspectionError}`);
      }
      throw error;
    }
    this.state.waitProgress = null;
    return result.value.value!;
  }

  private countStatus(summary: RunSummary, status: OrderSummary['normalizedStatus']): void {
    if (status === 'WAITING_PAYMENT') summary.waitingPayment += 1;
    else if (status === 'WAITING_SHIPMENT') summary.waitingShipment += 1;
    else if (status === 'CLOSED') summary.closed += 1;
    else if (status === 'REFUND_REVIEW' || status === 'REFUND_COMPLETED') summary.refundReview += 1;
    else if (status === 'UNKNOWN') summary.unknown += 1;
  }

  private async processOrder(summary: OrderSummary, runId: string): Promise<'collected' | 'already' | 'review' | 'failed' | 'skipped'> {
    const work = await this.browser.pageForWork();
    try {
      this.startPhase(runId, 'OPENING_ORDER_DETAIL', this.config.orderDetailTimeoutMs, '打开订单详情');
      await this.browser.safeNavigate(work, summary.detailUrl, 'ORDER_DETAIL', '订单详情');
      this.finishPhase(runId, 'COMPLETED');
      let detail: OrderDetail;
      try {
        this.startPhase(runId, 'PARSING_ORDER_DETAIL', this.config.orderDetailTimeoutMs, '读取订单详情', null, 1);
        detail = await this.waitForPageValue(
          work,
          `正在等待订单尾号…${summary.orderNumber.slice(-6)}详情加载……`,
          this.config.orderDetailTimeoutMs,
          () => parseOrderDetail(work, summary),
          'ORDER_DETAIL_PAGE_NOT_READY'
        );
        this.finishPhase(runId, 'COMPLETED');
      } catch (error) {
        const code = errorCode(error);
        this.finishPhase(runId, 'FAILED', code);
        if (['LOGIN_EXPIRED', 'CAPTCHA_REQUIRED'].includes(code)) throw error;
        this.startPhase(runId, 'OPENING_ORDER_DETAIL', this.config.orderDetailTimeoutMs, '刷新订单详情', null, 2);
        await work.reload({
          waitUntil: 'commit',
          timeout: this.config.orderDetailTimeoutMs
        });
        this.finishPhase(runId, 'COMPLETED');
        this.startPhase(runId, 'PARSING_ORDER_DETAIL', this.config.orderDetailTimeoutMs, '刷新后读取订单详情', null, 2);
        detail = await this.waitForPageValue(
          work,
          `订单详情首次超时，刷新后再次等待……`,
          this.config.orderDetailTimeoutMs,
          () => parseOrderDetail(work, summary),
          'ORDER_DETAIL_STRUCTURE_UNKNOWN'
        );
        this.finishPhase(runId, 'COMPLETED');
      }
      if (detail.normalizedStatus !== summary.normalizedStatus) {
        this.database.event(runId, summary.orderNumber, 'STATUS_CONFLICT', `${summary.rawStatus} -> ${detail.rawStatus}`);
      }
      this.database.upsertSummary(detail);
      if (!ELIGIBLE_STATUSES.has(detail.normalizedStatus)) {
        if (detail.normalizedStatus === 'PARTIALLY_SHIPPED' || detail.normalizedStatus === 'REFUND_REVIEW' || detail.normalizedStatus === 'UNKNOWN') {
          this.database.updateCollection(detail.orderNumber, { status: 'REVIEW_REQUIRED', error: detail.normalizedStatus });
          return 'review';
        }
        return 'skipped';
      }
      const fingerprint = orderFingerprint(detail);
      const processed = this.database.getProcessedOrder(detail.orderNumber);
      if (processed) {
        if (processed.fingerprint !== fingerprint) {
          this.database.updateCollection(detail.orderNumber, {
            status: 'REVIEW_REQUIRED',
            complete: false,
            error: 'ORDER_CHANGED'
          });
          return 'review';
        }
        this.state.lastStableMessage = '该订单此前已处理，本轮已跳过。';
        return 'already';
      }
      const revision = this.database.applyDetail(detail, fingerprint);
      if (revision.changed) return 'review';
      let existingSystemOrder;
      try {
        existingSystemOrder = this.systemOrders.findExisting(detail.orderNumber, fingerprint);
      } catch (error) {
        if (errorCode(error) !== 'ORDER_CHANGED') throw error;
        this.database.updateCollection(detail.orderNumber, {
          status: 'REVIEW_REQUIRED',
          complete: false,
          error: 'ORDER_CHANGED'
        });
        return 'review';
      }
      if (existingSystemOrder) {
        this.database.updateCollection(detail.orderNumber, {
          status: 'COLLECTED_COMPLETE',
          imageCompleteCount: detail.productLines.length,
          pdfStatus: 'COMPLETE',
          manifestStatus: 'COMPLETE',
          complete: true,
          error: existingSystemOrder.movedOrMissing ? 'SYSTEM_ORDER_FOLDER_MOVED_OR_MISSING' : null
        });
        this.state.lastStableMessage = existingSystemOrder.movedOrMissing
          ? `该订单已分配为${existingSystemOrder.folderName}，本地文件夹已移动或未找到。`
          : `该订单已分配为${existingSystemOrder.folderName}，不会重复下载或分配新号码。`;
        return 'already';
      }
      if (revision.alreadyComplete) return 'already';
      this.database.updateCollection(detail.orderNumber, { status: 'COLLECTING', error: null });
      return await this.collectDetail(work, detail, fingerprint, revision.revision, runId);
    } catch (error) {
      const code = errorCode(error);
      this.finishPhase(runId, 'FAILED', code);
      const persistedCode = persistedCollectorErrorCode(error);
      if (code === 'LOGIN_EXPIRED' || code === 'CAPTCHA_REQUIRED') {
        this.database.event(runId, summary.orderNumber, persistedCode, persistedCode);
        throw error;
      }
      this.database.updateCollection(summary.orderNumber, {
        status: code === 'SNAPSHOT_PAGE_NOT_CONFIRMED' || code === 'PRODUCT_ORDER_MISMATCH' || PRINT_CONTENT_REVIEW_CODES.has(code) ? 'REVIEW_REQUIRED' : 'FAILED',
        error: persistedCode,
        complete: false
      });
      this.database.event(runId, summary.orderNumber, persistedCode, persistedCode);
      await this.captureFailure(work, summary.orderNumber, persistedCode);
      return code === 'SNAPSHOT_PAGE_NOT_CONFIRMED' || code === 'PRODUCT_ORDER_MISMATCH' || PRINT_CONTENT_REVIEW_CODES.has(code) ? 'review' : 'failed';
    } finally {
      this.state.currentProductOrdinal = null;
      this.state.orderStartedAt = null;
    }
  }

  private async collectDetail(
    work: Page,
    detail: OrderDetail,
    fingerprint: string,
    revision: number,
    runId: string
  ): Promise<'collected' | 'review' | 'failed'> {
    const errors: string[] = [];
    let completedImages = 0;
    for (const line of detail.productLines) {
      await this.pausePoint();
      const prior = existingOrdinalFiles(orderStagingDir(this.config.paths, detail.orderNumber), line.lineIndex);
      if (prior.length > 1) {
        line.imageStatus = 'REVIEW_REQUIRED';
        errors.push('IMAGE_ORDINAL_EXTENSION_CONFLICT');
        continue;
      }
      if (prior.length === 1) {
        const verified = await verifyExistingOrdinalImage(
          orderStagingDir(this.config.paths, detail.orderNumber),
          line.lineIndex
        );
        line.finalImageFilename = verified.filename;
        line.imageSha256 = verified.sha256;
        line.imageWidth = verified.width;
        line.imageHeight = verified.height;
        line.imageStatus = 'COMPLETE';
        completedImages += 1;
        this.database.event(runId, detail.orderNumber, 'EXISTING_IMAGE_REUSED', JSON.stringify({
          productOrdinal: line.lineIndex,
          filename: verified.filename,
          sha256: verified.sha256
        }));
        continue;
      }
      let imageDiagnostic: Record<string, unknown> | null = null;
      let snapshotInspection: Record<string, unknown> | null = null;
      const inspectSnapshot = async () => {
        try {
          const image = await confirmSnapshotAndMainImage(work);
          snapshotInspection = null;
          return image;
        } catch (error) {
          snapshotInspection = {
            inspectionCode: persistedCollectorErrorCode(error),
            ...(error instanceof SnapshotMainImageError ? error.evidence : {})
          };
          throw error;
        }
      };
      try {
        this.startPhase(
          runId,
          'OPENING_SNAPSHOT',
          this.config.snapshotTimeoutMs,
          `打开商品${line.lineIndex}成交快照`,
          line.lineIndex,
          1
        );
        await this.browser.safeNavigate(work, line.snapshotUrl, 'PRODUCT_SNAPSHOT', line.productTitle);
        let image: Awaited<ReturnType<typeof confirmSnapshotAndMainImage>>;
        try {
          image = await this.waitForPageValue(
            work,
            `正在等待商品${line.lineIndex}快照页面……`,
            this.config.snapshotTimeoutMs,
            inspectSnapshot,
            'SNAPSHOT_PAGE_NOT_READY'
          );
          this.finishPhase(runId, 'COMPLETED');
        } catch (error) {
          const code = errorCode(error);
          this.finishPhase(runId, 'FAILED', code);
          if (['LOGIN_EXPIRED', 'CAPTCHA_REQUIRED'].includes(code)) throw error;
          this.startPhase(
            runId,
            'OPENING_SNAPSHOT',
            this.config.snapshotTimeoutMs,
            `重新打开商品${line.lineIndex}成交快照`,
            line.lineIndex,
            2
          );
          await this.browser.safeNavigate(work, line.snapshotUrl, 'PRODUCT_SNAPSHOT', line.productTitle);
          image = await this.waitForPageValue(
            work,
            `商品${line.lineIndex}快照首次超时，重新打开后等待……`,
            this.config.snapshotTimeoutMs,
            inspectSnapshot,
            'SNAPSHOT_PAGE_STRUCTURE_UNKNOWN'
          );
          this.finishPhase(runId, 'COMPLETED');
        }
        const referer = work.url();
        const downloaded = await this.boundedPhase(
          runId,
          'DOWNLOADING_IMAGE',
          this.config.imageDownloadTimeoutMs,
          `下载商品${line.lineIndex}第一张主图`,
          () => fetchImageWithBrowserSession({
            request: work.context().request,
            url: image.url,
            referer,
            timeoutMs: this.config.imageDownloadTimeoutMs
          }),
          { ordinal: line.lineIndex }
        );
        const diagnosticBase = {
          orderSuffix: detail.orderNumber.slice(-6),
          productOrdinal: line.lineIndex,
          pageType: 'SNAPSHOT',
          source: image.source,
          image: this.sanitizedUrl(image.url),
          final: this.sanitizedUrl(downloaded.finalUrl),
          httpStatus: downloaded.response.status(),
          contentType: safeImageContentType(downloaded.contentType),
          redirectCount: downloaded.redirectCount,
          byteLength: downloaded.bytes.length,
          magicBytes: downloaded.bytes.subarray(0, 16).toString('hex'),
          byteSignature: imageByteSignature(downloaded.bytes)
        };
        imageDiagnostic = diagnosticBase;
        if (!downloaded.response.ok()) {
          this.database.event(runId, detail.orderNumber, `IMAGE_HTTP_${downloaded.response.status()}`, JSON.stringify(diagnosticBase));
          throw new Error(`IMAGE_HTTP_${downloaded.response.status()}`);
        }
        const verified = await this.boundedPhase(
          runId,
          'VALIDATING_IMAGE',
          15_000,
          `验证商品${line.lineIndex}图片`,
          () => verifyImage(downloaded.bytes, downloaded.contentType),
          { ordinal: line.lineIndex }
        );
        const filename = commitVerifiedImage({
          paths: this.config.paths,
          orderNumber: detail.orderNumber,
          ordinal: line.lineIndex,
          extension: verified.extension,
          bytes: downloaded.bytes
        });
        line.finalImageFilename = filename;
        line.imageSha256 = verified.sha256;
        line.imageWidth = verified.width;
        line.imageHeight = verified.height;
        line.imageStatus = 'COMPLETE';
        completedImages += 1;
        this.database.event(runId, detail.orderNumber, 'IMAGE_DOWNLOAD_VERIFIED', JSON.stringify({
          ...diagnosticBase,
          decode: 'OK',
          width: verified.width,
          height: verified.height,
          actualFormat: verified.extension,
          warnings: verified.warnings
        }));
      } catch (error) {
        const code = errorCode(error);
        if (code === 'LOGIN_EXPIRED' || code === 'CAPTCHA_REQUIRED') throw error;
        line.imageStatus = code === 'SNAPSHOT_PAGE_NOT_CONFIRMED' ? 'REVIEW_REQUIRED' : 'FAILED';
        errors.push(persistedCollectorErrorCode(error));
        this.database.event(runId, detail.orderNumber, persistedCollectorErrorCode(error), JSON.stringify({
          orderSuffix: detail.orderNumber.slice(-6),
          productOrdinal: line.lineIndex,
          ...(imageDiagnostic ?? {}),
          ...(snapshotInspection ? {
            snapshotInspection,
            snapshotLocation: this.sanitizedUrl(work.url())
          } : {}),
          decode: 'FAILED',
          errorCode: persistedCollectorErrorCode(error)
        }));
      }
    }

    let pdfFilename: string | null = null;
    let pdfSha256: string | null = null;
    let pdfPageCount: number | null = null;
    let printOrderToDetailIndices = detail.productLines.map((_, index) => index);
    try {
      const existingPdfPath = path.join(
        orderStagingDir(this.config.paths, detail.orderNumber),
        `${detail.orderNumber}.pdf`
      );
      let pdfBytes: Buffer;
      if (fs.existsSync(existingPdfPath)) {
        pdfBytes = fs.readFileSync(existingPdfPath);
      } else {
        const printUrl = validatePrintUrl(detail.printUrl, detail.orderNumber, this.config.baseUrl);
        this.startPhase(runId, 'OPENING_PRINT_PAGE', this.config.printPageTimeoutMs, '打开1688订单打印版', null, 1);
        await this.browser.safeNavigate(work, printUrl.toString(), 'PRINT_ORDER_DETAIL', '打印订单详情');
        try {
          const printValidation = await this.waitForPageValue(
            work,
            `正在等待订单尾号…${detail.orderNumber.slice(-6)}打印版页面……`,
            this.config.printPageTimeoutMs,
            () => validatePrintPage(work, detail.orderNumber, detail.productLines),
            'PRINT_PAGE_NOT_READY'
          );
          printOrderToDetailIndices = printValidation.printOrderToDetailIndices;
          this.finishPhase(runId, 'COMPLETED');
        } catch (error) {
          const code = errorCode(error);
          this.finishPhase(runId, 'FAILED', code);
          if (['LOGIN_EXPIRED', 'CAPTCHA_REQUIRED'].includes(code)) throw error;
          if (PRINT_CONTENT_REVIEW_CODES.has(code)) throw error;
          this.startPhase(runId, 'OPENING_PRINT_PAGE', this.config.printPageTimeoutMs, '重新打开1688订单打印版', null, 2);
          await this.browser.safeNavigate(work, printUrl.toString(), 'PRINT_ORDER_DETAIL', '打印订单详情');
          const printValidation = await this.waitForPageValue(
            work,
            '打印版页面首次超时，重新打开后等待……',
            this.config.printPageTimeoutMs,
            () => validatePrintPage(work, detail.orderNumber, detail.productLines),
            'PRINT_PAGE_STRUCTURE_UNKNOWN'
          );
          printOrderToDetailIndices = printValidation.printOrderToDetailIndices;
          this.finishPhase(runId, 'COMPLETED');
        }
        pdfBytes = await this.boundedPhase(
          runId,
          'GENERATING_PDF',
          45_000,
          '直接生成带文字层PDF',
          () => renderPdfDirect(work),
          { onTimeout: () => { void work.close().catch(() => undefined); } }
        );
      }
      const printOrderedProducts = printOrderToDetailIndices.map(
        (detailIndex, printIndex) => ({ ...detail.productLines[detailIndex]!, lineIndex: printIndex + 1 })
      );
      const pdf = await this.boundedPhase(
        runId,
        'VALIDATING_PDF',
        30_000,
        '验证PDF订单号、文字层、商品顺序与数量',
        () => validatePdf(pdfBytes, detail.orderNumber, printOrderedProducts)
      );
      const printOrderChanged = printOrderToDetailIndices.some((detailIndex, index) => detailIndex !== index);
      if (!fs.existsSync(existingPdfPath) && printOrderChanged &&
          completedImages !== detail.productLines.length) {
        throw new Error('IMAGE_SET_INCOMPLETE_FOR_PRINT_ORDER');
      }
      if (!fs.existsSync(existingPdfPath) && completedImages === detail.productLines.length) {
        detail.productLines = reorderOrdinalImages(
          orderStagingDir(this.config.paths, detail.orderNumber),
          detail.productLines,
          printOrderToDetailIndices
        );
      }
      pdfFilename = fs.existsSync(existingPdfPath)
        ? path.basename(existingPdfPath)
        : commitPdf(this.config.paths, detail.orderNumber, pdfBytes);
      pdfSha256 = pdf.sha256;
      pdfPageCount = pdf.pageCount;
    } catch (error) {
      const code = errorCode(error);
      if (code === 'LOGIN_EXPIRED' || code === 'CAPTCHA_REQUIRED') throw error;
      errors.push(persistedCollectorErrorCode(error));
      this.database.event(runId, detail.orderNumber, 'PDF_COLLECTION_FAILED',
        persistedCollectorErrorCode(error));
    }

    const artifactsComplete = errors.length === 0 &&
      completedImages === detail.productLines.length &&
      pdfFilename != null;
    const collectionStatus = artifactsComplete ? 'COLLECTING' : errors.some((code) =>
      /MISMATCH|NOT_CONFIRMED|CONFLICT|UNKNOWN/.test(code) || PRINT_CONTENT_REVIEW_CODES.has(code)
    ) ? 'REVIEW_REQUIRED' : 'FAILED';
    const manifest: OrderManifest = {
      schemaVersion: 1,
      orderNumber: detail.orderNumber,
      orderTime: detail.orderTime,
      rawStatus: detail.rawStatus,
      normalizedStatus: detail.normalizedStatus,
      sellerName: detail.sellerName,
      orderFingerprint: fingerprint,
      collectionRevision: revision,
      collectedAt: null,
      lastCheckedAt: new Date().toISOString(),
      productLineCount: detail.productLines.length,
      pdfFilename,
      pdfSha256,
      pdfPageCount,
      collectionStatus,
      errorCodes: [...new Set(errors)],
      productLines: detail.productLines
    };
    this.startPhase(runId, 'WRITING_MANIFEST', 15_000, '写入Collector Manifest');
    writeManifest(this.config.paths, detail.orderNumber, manifest);
    this.finishPhase(runId, 'COMPLETED');
    if (!artifactsComplete) {
      this.database.saveManifestRevision(manifest);
      this.database.updateCollection(detail.orderNumber, {
        status: collectionStatus,
        imageCompleteCount: completedImages,
        pdfStatus: pdfFilename ? 'COMPLETE' : 'FAILED',
        manifestStatus: 'COMPLETE',
        complete: false,
        error: errors[0] ?? null
      });
      return collectionStatus === 'REVIEW_REQUIRED' ? 'review' : 'failed';
    }
    if (!stagingImportShape(orderStagingDir(this.config.paths, detail.orderNumber)).valid) {
      this.database.updateCollection(detail.orderNumber, { status: 'REVIEW_REQUIRED', complete: false, error: 'STAGING_SHAPE_INVALID' });
      return 'review';
    }
    this.startPhase(runId, 'ALLOCATING_SYSTEM_ORDER', 30_000, '分配永久系统订单编号');
    this.touchPhase('验证编号与pending目录');
    this.finishPhase(runId, 'COMPLETED');
    this.startPhase(runId, 'PUBLISHING_SYSTEM_ORDER', 30_000, '发布永久系统订单目录');
    const published = await this.systemOrders.publish({
      orderNumber: detail.orderNumber,
      fingerprint,
      runId,
      expectedProducts: detail.productLines.length
    });
    this.finishPhase(runId, 'COMPLETED');
    manifest.systemOrderNumber = published.systemOrderNumber;
    manifest.systemOrderFolder = published.folderName;
    manifest.collectionStatus = 'COLLECTED_COMPLETE';
    manifest.collectedAt = new Date().toISOString();
    this.startPhase(runId, 'FINALIZING_ORDER', 15_000, '保存最终Manifest与订单终态');
    writeManifest(this.config.paths, detail.orderNumber, manifest);
    this.database.saveManifestRevision(manifest);
    this.database.updateCollection(detail.orderNumber, {
      status: 'COLLECTED_COMPLETE',
      imageCompleteCount: completedImages,
      pdfStatus: 'COMPLETE',
      manifestStatus: 'COMPLETE',
      complete: true,
      error: null
    });
    this.finishPhase(runId, 'COMPLETED');
    this.state.lastStableMessage =
      `订单收集完成：${published.folderName}。位置：${published.folderPath}`;
    return 'collected';
  }

  private async captureFailure(page: Page, orderNumber: string, persistedCode: string): Promise<void> {
    try {
      const dir = path.join(this.config.paths.failures, orderNumber);
      fs.mkdirSync(dir, { recursive: true });
      const screenshot = path.join(dir, 'latest-error.png');
      await page.screenshot({ path: screenshot, fullPage: false });
      fs.writeFileSync(path.join(dir, 'latest-error.log'), `${new Date().toISOString()} ${persistedCode}\n`, 'utf8');
    } catch {
      // Failure evidence is best-effort and never changes the order outcome.
    }
  }

  private sanitizedUrl(value: string): { host: string; path: string } {
    try {
      const safe = sanitizeDiagnosticUrl(value);
      if (!safe || safe === 'INVALID_URL') return { host: '(invalid)', path: '(invalid)' };
      const url = new URL(safe);
      return { host: safeImageDiagnosticHost(url.hostname), path: url.pathname };
    } catch {
      return { host: '(invalid)', path: '(invalid)' };
    }
  }

  cleanupPreview() {
    return previewExpiredFailures(this.config.paths.failures, new Date(), this.config.failureRetentionDays);
  }

  async shutdown(): Promise<void> {
    await this.browser.close();
    await this.activeRun?.catch(() => undefined);
  }
}
