import crypto from 'node:crypto';
import type { Browser, BrowserContext, Page, Request, Response } from 'playwright';
import { chromium } from 'playwright';
import type { CollectorConfig } from './config.js';
import { assertAllowedClick } from './core.js';
import {
  activeCollectorDiagnostics,
  CollectorDiagnostics,
  diagnosticHttpError,
  normalizedPageErrorType,
  sanitizeDiagnosticUrl
} from './diagnostics.js';
import { is1688BuyerOrderListUrl, sessionState, type SessionState } from './page-parsers.js';
import { pollUntil, PollTimeoutError } from './polling.js';

export interface OrderListSnapshot {
  page: number;
  pageSize: number;
  total: number;
  totalKnown?: boolean;
  orderCardCount: number;
  orderIds: string[];
  firstOrderId: string | null;
  lastOrderId: string | null;
  generation: string;
  signature: string;
  readinessStatus?: OrderPageReadinessStatus;
}

export interface BrowserWaitProgress {
  step: string;
  elapsedMs: number;
  timeoutMs: number;
  page: number;
  pageSize: number;
  orderCardCount: number;
  refreshed: boolean;
  fallback: boolean;
}

export interface BrowserHooks {
  guard?: () => Promise<void>;
  onProgress?: (progress: BrowserWaitProgress) => void;
  onReadinessFailure?: (evidence: OrderPageReadinessEvidence) => void;
}

export interface PageSizeResult {
  pageSize: 100 | 50;
  fallback: boolean;
  refreshed: boolean;
  snapshot: OrderListSnapshot;
}

export type OrderPageReadinessStatus =
  | 'READY_WITH_ORDERS'
  | 'READY_EMPTY'
  | 'NOT_READY'
  | 'WRONG_PAGE'
  | 'AUTH_REQUIRED'
  | 'BLOCKED_OR_CHALLENGE'
  | 'TIMEOUT';

export interface OrderPageReadinessEvidence {
  status: OrderPageReadinessStatus;
  sampled: boolean;
  observedAt: string;
  currentUrl: string;
  pageTitle: '已买到的货品' | 'OTHER' | 'EMPTY';
  readyState: string;
  expectedPageState: 'BUYER_ORDER_LIST';
  routeMatches: boolean;
  orderCardCount: number;
  orderIdCount: number;
  page: number;
  pageSize: number;
  totalKnown: boolean;
  total: number | null;
  orderListContainerDetected: boolean;
  legacyOrderMarkerCount: number;
  paginationDetected: boolean;
  loadingDetected: boolean;
  emptyStateDetected: boolean;
  authRequiredDetected: boolean;
  challengeDetected: boolean;
  allOrdersStatusActive: boolean;
  matchedSignals: string[];
  missingSignals: string[];
  timeoutSeconds?: number;
  finalErrorCode?: string;
  timeoutSource?: 'PHASE_WATCHDOG' | 'READINESS_POLL';
  timedOutAt?: string;
}

export interface OrderPageReadinessResult {
  evidence: OrderPageReadinessEvidence;
  snapshot: OrderListSnapshot;
}

export class CollectorBrowser {
  private context: BrowserContext | null = null;
  private listPage: Page | null = null;
  private workPage: Page | null = null;
  private hooks: BrowserHooks = {};
  private readonly latestReadiness = new WeakMap<Page, OrderPageReadinessEvidence>();
  private readonly latestOrderSnapshots = new WeakMap<Page, OrderListSnapshot>();
  private diagnostics: CollectorDiagnostics | null = null;
  private lifecycleDetachers: Array<() => void> = [];
  private lifecycleContext: BrowserContext | null = null;
  private pageListenerDetachers = new WeakMap<Page, () => void>();
  private seenLifecyclePages = new WeakSet<Page>();

  constructor(private readonly config: CollectorConfig) {}

  setDiagnosticRun(diagnostics: CollectorDiagnostics | null): void {
    this.detachLifecycleListeners();
    this.diagnostics = diagnostics;
    this.pageListenerDetachers = new WeakMap<Page, () => void>();
    this.seenLifecyclePages = new WeakSet<Page>();
    if (diagnostics && this.context) this.attachLifecycleListeners(this.context);
  }

  private diagnosticOperation<T>(
    started: string,
    completed: string,
    failed: string,
    budgetMs: number | null,
    operation: () => Promise<T>
  ): Promise<T> {
    const diagnostics = activeCollectorDiagnostics() ?? this.diagnostics;
    return diagnostics
      ? diagnostics.operation({ started, completed, failed, budgetMs }, operation)
      : operation();
  }

  private diagnosticsForCurrentRun(): CollectorDiagnostics | null {
    return activeCollectorDiagnostics() ?? this.diagnostics;
  }

  private attachLifecycleListeners(context: BrowserContext): void {
    const diagnostics = this.diagnostics;
    if (!diagnostics || this.lifecycleContext === context) return;
    this.detachLifecycleListeners();
    this.lifecycleContext = context;
    diagnostics.setBrowserState({ browserOpen: true, contextClosed: false });
    const onContextClose = (): void => {
      diagnostics.recordLifecycle('CONTEXT_CLOSED');
    };
    context.on('close', onContextClose);
    this.lifecycleDetachers.push(() => context.off('close', onContextClose));
    const browser: Browser | null = context.browser();
    if (browser) {
      const onDisconnected = (): void => {
        diagnostics.recordLifecycle('BROWSER_DISCONNECTED');
        diagnostics.setBrowserState({ browserOpen: false });
      };
      browser.on('disconnected', onDisconnected);
      this.lifecycleDetachers.push(() => browser.off('disconnected', onDisconnected));
    }
    const attachPage = (page: Page): void => this.attachPageLifecycleListeners(page, diagnostics);
    context.pages().forEach(attachPage);
    context.on('page', attachPage);
    this.lifecycleDetachers.push(() => context.off('page', attachPage));
  }

  private attachPageLifecycleListeners(page: Page, diagnostics: CollectorDiagnostics): void {
    if (this.seenLifecyclePages.has(page)) return;
    this.seenLifecyclePages.add(page);
    const originPath = (): string | null => sanitizeDiagnosticUrl(page.url());
    const pageRole = (): 'LIST' | 'WORK' | 'OTHER' =>
      page === this.listPage ? 'LIST' : page === this.workPage ? 'WORK' : 'OTHER';
    const onClose = (): void => {
      const role = pageRole();
      diagnostics.recordLifecycle('PAGE_CLOSED', { url: originPath(), pageRole: role });
      diagnostics.setBrowserState({ pageClosed: true, pageRole: role });
      this.pageListenerDetachers.get(page)?.();
    };
    const onCrash = (): void => {
      const role = pageRole();
      diagnostics.recordLifecycle('PAGE_CRASHED', {
        url: originPath(), errorCode: 'PAGE_CRASHED', pageRole: role
      });
      diagnostics.setBrowserState({ pageCrashed: true, pageRole: role });
    };
    const onPageError = (error: Error): void => {
      diagnostics.recordLifecycle('PAGE_ERROR', {
        url: originPath(), errorCode: 'PAGE_ERROR', errorType: normalizedPageErrorType(error),
        pageRole: pageRole()
      });
    };
    const isMainFrameNavigation = (request: Request): boolean => {
      try { return request.isNavigationRequest() && request.frame() === page.mainFrame(); }
      catch { return false; }
    };
    const onRequest = (request: Request): void => {
      if (!isMainFrameNavigation(request)) return;
      const url = request.url();
      const role = pageRole();
      diagnostics.recordLifecycle('MAIN_FRAME_REQUEST', { url, pageRole: role });
    };
    const onResponse = (response: Response): void => {
      const request = response.request();
      if (!isMainFrameNavigation(request)) return;
      const status = response.status();
      diagnostics.recordLifecycle('MAIN_FRAME_RESPONSE', {
        url: request.url(), status, errorCode: diagnosticHttpError(status), pageRole: pageRole()
      });
    };
    const onRequestFailed = (request: Request): void => {
      if (!isMainFrameNavigation(request)) return;
      diagnostics.recordLifecycle('MAIN_FRAME_REQUEST_FAILED', {
        url: request.url(), errorCode: 'REQUEST_FAILED', pageRole: pageRole()
      });
    };
    const onFrameNavigated = (frame: import('playwright').Frame): void => {
      if (frame !== page.mainFrame()) return;
      const url = frame.url();
      const role = pageRole();
      if (role === 'LIST') diagnostics.setBrowserState({ currentUrl: url, pageClosed: false, pageRole: role });
      diagnostics.recordLifecycle('MAIN_FRAME_NAVIGATED', { url, pageRole: role });
    };
    page.on('close', onClose);
    page.on('crash', onCrash);
    page.on('pageerror', onPageError);
    page.on('request', onRequest);
    page.on('response', onResponse);
    page.on('requestfailed', onRequestFailed);
    page.on('framenavigated', onFrameNavigated);
    const detach = (): void => {
      page.off('close', onClose);
      page.off('crash', onCrash);
      page.off('pageerror', onPageError);
      page.off('request', onRequest);
      page.off('response', onResponse);
      page.off('requestfailed', onRequestFailed);
      page.off('framenavigated', onFrameNavigated);
      this.pageListenerDetachers.delete(page);
      const index = this.lifecycleDetachers.indexOf(detach);
      if (index >= 0) this.lifecycleDetachers.splice(index, 1);
    };
    this.pageListenerDetachers.set(page, detach);
    this.lifecycleDetachers.push(detach);
    const role = pageRole();
    diagnostics.setBrowserState({
      browserOpen: true,
      contextClosed: false,
      pageClosed: page.isClosed(),
      pageRole: role,
      currentUrl: role === 'LIST' ? page.url() : undefined
    });
  }

  private detachLifecycleListeners(): void {
    for (const detach of this.lifecycleDetachers.splice(0)) {
      try { detach(); } catch { /* Listener cleanup is best-effort. */ }
    }
    this.lifecycleContext = null;
  }

  setHooks(hooks: BrowserHooks): void {
    this.hooks = hooks;
  }

  beginOrderPageReadiness(page: Page): void {
    const currentUrl = page.url();
    this.latestOrderSnapshots.delete(page);
    this.diagnosticsForCurrentRun()?.setBrowserState({ currentUrl, pageClosed: page.isClosed(), pageRole: 'LIST' });
    this.latestReadiness.set(page, {
      status: 'NOT_READY', sampled: false, observedAt: new Date().toISOString(),
      currentUrl: this.sanitizedPageUrl(currentUrl), pageTitle: 'EMPTY' as const,
      readyState: 'NOT_SAMPLED', expectedPageState: 'BUYER_ORDER_LIST' as const,
      routeMatches: is1688BuyerOrderListUrl(currentUrl) || this.isConfiguredOrderListRoute(currentUrl),
      orderCardCount: 0, orderIdCount: 0, page: 0, pageSize: 0, totalKnown: false, total: null,
      orderListContainerDetected: false, legacyOrderMarkerCount: 0,
      paginationDetected: false, loadingDetected: false, emptyStateDetected: false,
      authRequiredDetected: false, challengeDetected: false, allOrdersStatusActive: false,
      matchedSignals: [], missingSignals: ['readiness-not-sampled']
    });
  }

  reportOrderPageTimeout(
    page: Page,
    timeoutMs: number,
    errorCode: string,
    timeoutSource: 'PHASE_WATCHDOG' | 'READINESS_POLL' = 'PHASE_WATCHDOG'
  ): void {
    // Never issue a fresh DOM request from a watchdog: the request itself may be stuck.
    const latest = this.latestReadiness.get(page) ?? {
      status: 'NOT_READY' as const, sampled: false, observedAt: new Date().toISOString(),
      currentUrl: 'UNKNOWN_URL', pageTitle: 'EMPTY' as const,
      readyState: 'NOT_SAMPLED', expectedPageState: 'BUYER_ORDER_LIST' as const,
      routeMatches: false,
      orderCardCount: 0, orderIdCount: 0, page: 0, pageSize: 0, totalKnown: false, total: null,
      orderListContainerDetected: false, legacyOrderMarkerCount: 0,
      paginationDetected: false, loadingDetected: false, emptyStateDetected: false,
      authRequiredDetected: false, challengeDetected: false, allOrdersStatusActive: false,
      matchedSignals: [], missingSignals: ['readiness-not-sampled']
    };
    this.hooks.onReadinessFailure?.({
      ...latest, status: 'TIMEOUT', timeoutSource, timedOutAt: new Date().toISOString(),
      timeoutSeconds: Math.ceil(timeoutMs / 1000), finalErrorCode: errorCode
    });
  }

  get isOpen(): boolean {
    return this.context != null;
  }

  async open(): Promise<{ context: BrowserContext; listPage: Page }> {
    return this.diagnosticOperation(
      'BROWSER_OPEN_START', 'BROWSER_OPEN_END', 'BROWSER_OPEN_FAILED', null,
      async () => {
        if (this.context && this.listPage && !this.listPage.isClosed()) {
          this.diagnostics?.mark('BROWSER_OPEN_CONTEXT_REUSED');
          this.attachLifecycleListeners(this.context);
          await this.diagnosticOperation(
            'BROWSER_PAGE_SELECT_START', 'BROWSER_PAGE_SELECT_END', 'BROWSER_PAGE_SELECT_FAILED',
            this.config.orderListTimeoutMs, () => this.listPage!.bringToFront()
          );
          return { context: this.context, listPage: this.listPage };
        }
        if (this.context) {
          this.diagnostics?.mark('BROWSER_OPEN_CONTEXT_REUSED');
          this.attachLifecycleListeners(this.context);
          this.listPage = await this.diagnosticOperation(
            'BROWSER_PAGE_SELECT_START', 'BROWSER_PAGE_SELECT_END', 'BROWSER_PAGE_SELECT_FAILED',
            this.config.orderListTimeoutMs, async () =>
              this.context!.pages().find((page) => !page.isClosed()) ?? await this.context!.newPage()
          );
          const diagnostics = activeCollectorDiagnostics() ?? this.diagnostics;
          if (diagnostics) this.attachPageLifecycleListeners(this.listPage, diagnostics);
          if (this.listPage.url() === 'about:blank') await this.initialNavigate(this.listPage);
          diagnostics?.setBrowserState({ currentUrl: this.listPage.url(), pageClosed: false, pageRole: 'LIST' });
          return { context: this.context, listPage: this.listPage };
        }
        this.diagnostics?.setBrowserState({ browserOpen: false, contextClosed: false, pageClosed: false });
        this.context = await this.diagnosticOperation(
          'BROWSER_OPEN_CONTEXT_LAUNCH_START', 'BROWSER_OPEN_CONTEXT_LAUNCH_END',
          'BROWSER_OPEN_CONTEXT_LAUNCH_FAILED', this.config.orderListTimeoutMs,
          () => chromium.launchPersistentContext(this.config.paths.profile, {
            headless: this.config.headless,
            acceptDownloads: false,
            viewport: this.config.headless ? { width: 1440, height: 1000 } : null,
            locale: 'zh-CN',
            timezoneId: 'Asia/Kuala_Lumpur'
          })
        );
        this.diagnostics?.setBrowserState({ browserOpen: true, contextClosed: false });
        this.attachLifecycleListeners(this.context);
        this.listPage = await this.diagnosticOperation(
          'BROWSER_PAGE_SELECT_START', 'BROWSER_PAGE_SELECT_END', 'BROWSER_PAGE_SELECT_FAILED',
          this.config.orderListTimeoutMs, async () =>
            this.context!.pages()[0] ?? await this.context!.newPage()
        );
        const diagnostics = activeCollectorDiagnostics() ?? this.diagnostics;
        if (diagnostics) this.attachPageLifecycleListeners(this.listPage, diagnostics);
        await this.initialNavigate(this.listPage);
        return { context: this.context, listPage: this.listPage };
      }
    );
  }

  private async initialNavigate(page: Page): Promise<void> {
    this.diagnosticsForCurrentRun()?.setBrowserState({ currentUrl: page.url(), pageClosed: false, pageRole: 'LIST' });
    await this.diagnosticOperation(
      'BROWSER_INITIAL_NAV_START', 'BROWSER_INITIAL_NAV_COMMIT', 'BROWSER_INITIAL_NAV_FAILED',
      this.config.orderListTimeoutMs, () => page.goto(this.config.orderListUrl, {
        waitUntil: 'commit',
        timeout: this.config.orderListTimeoutMs
      }).then(() => undefined)
    );
    this.diagnosticsForCurrentRun()?.setBrowserState({ currentUrl: page.url(), pageClosed: false, pageRole: 'LIST' });
  }

  private async accountFallback(): Promise<string> {
    return this.diagnosticOperation(
      'ACCOUNT_FALLBACK_START', 'ACCOUNT_FALLBACK_END', 'ACCOUNT_FALLBACK_FAILED',
      this.config.orderListTimeoutMs,
      async () => {
        if (!this.context) return this.profileIdentity();
        const cookies = await this.context.cookies();
        const accountCookie = ['__last_memberid__', '__last_loginid__', '_nk_', 'lid', 'unb']
          .map((name) => cookies.find((cookie) => cookie.name === name)?.value)
          .find(Boolean);
        if (!accountCookie) return this.profileIdentity();
        return `cookie:${crypto.createHash('sha256').update(accountCookie).digest('hex').slice(0, 32)}`;
      }
    );
  }

  private profileIdentity(): string {
    return `profile:${crypto.createHash('sha256').update(this.config.paths.profile).digest('hex').slice(0, 32)}`;
  }

  private isConfiguredOrderListRoute(value: string): boolean {
    try {
      const current = new URL(value);
      const configured = new URL(this.config.orderListUrl);
      return current.host === configured.host && current.pathname === configured.pathname;
    } catch {
      return false;
    }
  }

  private sanitizedPageUrl(value: string): string {
    return sanitizeDiagnosticUrl(value) ?? 'INVALID_URL';
  }

  private async readOrderPageSignals(page: Page): Promise<{
    readyState: string;
    pageTitle: OrderPageReadinessEvidence['pageTitle'];
    loadingDetected: boolean;
    emptyStateDetected: boolean;
    authRequiredDetected: boolean;
    challengeDetected: boolean;
    allOrdersStatusActive: boolean;
    paginationDetected: boolean;
    orderListContainerDetected: boolean;
    legacyOrderMarkerCount: number;
  }> {
    return this.diagnosticOperation(
      'ORDER_PAGE_SIGNALS_START', 'ORDER_PAGE_SIGNALS_END', 'ORDER_PAGE_SIGNALS_FAILED',
      this.config.orderListTimeoutMs, () => this.readOrderPageSignalsImpl(page)
    );
  }

  private async readOrderPageSignalsImpl(page: Page): Promise<{
    readyState: string;
    pageTitle: OrderPageReadinessEvidence['pageTitle'];
    loadingDetected: boolean;
    emptyStateDetected: boolean;
    authRequiredDetected: boolean;
    challengeDetected: boolean;
    allOrdersStatusActive: boolean;
    paginationDetected: boolean;
    orderListContainerDetected: boolean;
    legacyOrderMarkerCount: number;
  }> {
    const [documentSignals, pageTitle, paginationDetected, orderListContainerDetected, legacyOrderMarkerCount] = await Promise.all([
      page.evaluate(() => {
        const roots: Array<Document | ShadowRoot> = [document];
        const signals = { auth: false, challenge: false, loadingText: false, empty: false, loading: 0, allOrders: false };
        const textParts: string[] = [];
        const selectors = [
          'h1', 'h2', 'button', 'a', '[role="alert"]', '[role="status"]', '[role="tab"]',
          '[aria-label]', '[aria-busy="true"]', '[role="progressbar"]', '[data-loading="true"]',
          '[data-empty-state]', '[data-testid*="empty"]', '[class*="loading"]', '[class*="empty"]',
          '.menu-item.active'
        ].join(',');
        const visible = (element: Element): boolean => {
          const style = window.getComputedStyle(element);
          const bounds = element.getBoundingClientRect();
          return style.display !== 'none' && style.visibility !== 'hidden' &&
            Number(style.opacity || '1') > 0 && bounds.width > 0 && bounds.height > 0;
        };
        for (let index = 0; index < roots.length; index += 1) {
          const root = roots[index]!;
          if (root instanceof Document) {
            textParts.push(root.body?.innerText ?? '');
          } else {
            textParts.push(...Array.from(root.children).filter(visible).map((child) =>
              (child as HTMLElement).innerText ?? ''
            ));
          }
          for (const element of Array.from(root.querySelectorAll(selectors))) {
            if (!visible(element)) continue;
            const text = ((element as HTMLElement).innerText ?? element.textContent ?? '')
              .replace(/\s+/g, ' ').trim();
            if (/^(全部订单|已买到的货品)$/.test(text) && (
              element.classList.contains('active') || element.getAttribute('aria-selected') === 'true' ||
              Boolean(element.getAttribute('aria-current'))
            )) signals.allOrders = true;
            if (
              element.matches('[aria-busy="true"], [role="progressbar"], [data-loading="true"]') &&
              element.closest('[data-order-list-container], [data-testid="order-list"], [role="list"]')
            ) signals.loading += 1;
          }
          for (const container of Array.from(root.querySelectorAll(
            '[data-order-list-container][aria-busy="false"], [data-testid="order-list"][aria-busy="false"], [role="list"][aria-busy="false"]'
          ))) {
            if (!visible(container)) continue;
            const listText = ((container as HTMLElement).innerText ?? container.textContent ?? '')
              .replace(/\s+/g, ' ').trim();
            if (/暂无订单|暂时没有订单|没有符合条件的订单|未查询到订单|当前没有订单/.test(listText)) {
              signals.empty = true;
            }
          }
          for (const element of Array.from(root.querySelectorAll('*'))) {
            if (element.shadowRoot) roots.push(element.shadowRoot);
          }
        }
        const visibleText = textParts.join('\n').replace(/\s+/g, ' ');
        signals.auth = /扫码登录|请先登录|请登录|立即登录|登录后(?:查看|继续)/.test(visibleText);
        signals.challenge = /验证码|滑块验证|安全验证|访问过于频繁|人机验证|安全检查/.test(visibleText);
        signals.loadingText = /订单.{0,8}(?:正在加载|加载中)|(?:正在加载|加载中).{0,8}订单|请稍候.*订单|loading.{0,12}order/i.test(visibleText);
        return { readyState: document.readyState, ...signals };
      }).catch(() => ({ readyState: 'loading', auth: false, challenge: false, loadingText: false, empty: false, loading: 0, allOrders: false })),
      page.title().catch(() => ''),
      page.locator('q-pagination:visible').count().then((count) => count > 0).catch(() => false),
      page.locator('[data-order-list-container][aria-busy="false"], [data-testid="order-list"][aria-busy="false"], [role="list"][aria-busy="false"]').count()
        .then((count) => count > 0).catch(() => false),
      page.locator('.order-item-header, .order-id').count().catch(() => 0)
    ]);
    const authRequiredDetected = documentSignals.auth ||
      /login|signin|member\/login/i.test(new URL(page.url(), 'https://www.1688.com').pathname);
    return {
      readyState: documentSignals.readyState,
      pageTitle: pageTitle.includes('已买到的货品') ? '已买到的货品' : pageTitle.trim() ? 'OTHER' : 'EMPTY',
      loadingDetected: documentSignals.loading > 0 || documentSignals.loadingText,
      emptyStateDetected: documentSignals.empty,
      authRequiredDetected,
      challengeDetected: documentSignals.challenge,
      allOrdersStatusActive: documentSignals.allOrders,
      paginationDetected,
      orderListContainerDetected,
      legacyOrderMarkerCount
    };
  }

  async detectOrderPageReady(
    page: Page,
    snapshot?: OrderListSnapshot,
    timeout?: { timeoutMs: number; errorCode: string }
  ): Promise<OrderPageReadinessResult> {
    const currentUrl = page.url();
    const routeMatches = is1688BuyerOrderListUrl(currentUrl) || this.isConfiguredOrderListRoute(currentUrl);
    const currentSnapshot = snapshot ?? await this.readOrderListSnapshotDuringNavigation(page);
    const signals = await this.readOrderPageSignals(page);
    const cardsComplete = currentSnapshot.totalKnown
      ? currentSnapshot.orderCardCount === Math.min(currentSnapshot.pageSize,
        Math.max(0, currentSnapshot.total - (currentSnapshot.page - 1) * currentSnapshot.pageSize))
      : currentSnapshot.orderCardCount === currentSnapshot.pageSize;
    let status: OrderPageReadinessStatus = 'NOT_READY';
    if (signals.challengeDetected) status = 'BLOCKED_OR_CHALLENGE';
    else if (signals.authRequiredDetected) status = 'AUTH_REQUIRED';
    else if (!routeMatches) status = 'WRONG_PAGE';
    else if (!signals.loadingDetected) {
      if (
        signals.paginationDetected &&
        currentSnapshot.orderCardCount > 0 &&
        currentSnapshot.orderIds.length === currentSnapshot.orderCardCount &&
        new Set(currentSnapshot.orderIds).size === currentSnapshot.orderCardCount &&
        currentSnapshot.page > 0 &&
        currentSnapshot.pageSize > 0 &&
        currentSnapshot.orderCardCount <= currentSnapshot.pageSize &&
        cardsComplete
      ) {
        status = 'READY_WITH_ORDERS';
      } else if (
        currentSnapshot.orderCardCount === 0 &&
        signals.emptyStateDetected &&
        signals.paginationDetected &&
        currentSnapshot.totalKnown === true && currentSnapshot.total === 0 &&
        currentSnapshot.page === 1 && currentSnapshot.pageSize > 0 &&
        signals.orderListContainerDetected &&
        signals.allOrdersStatusActive
      ) {
        status = 'READY_EMPTY';
      }
    }
    const matchedSignals = [
      ...(routeMatches ? ['buyer-order-list-route'] : []),
      ...(signals.readyState !== 'loading' ? ['document-interactive'] : []),
      ...(signals.paginationDetected ? ['pagination'] : []),
      ...(currentSnapshot.orderCardCount > 0 ? ['order-cards'] : []),
      ...(currentSnapshot.orderIds.length > 0 ? ['order-ids'] : []),
      ...(cardsComplete && currentSnapshot.orderCardCount > 0 ? ['card-set-complete'] : []),
      ...(signals.emptyStateDetected ? ['empty-state'] : []),
      ...(signals.allOrdersStatusActive ? ['all-orders-status-active'] : [])
    ];
    const missingSignals = [
      ...(!routeMatches ? ['buyer-order-list-route'] : []),
      ...(signals.readyState === 'loading' ? ['document-interactive'] : []),
      ...(!signals.paginationDetected ? ['pagination'] : []),
      ...(currentSnapshot.orderCardCount === 0 ? ['order-cards'] : []),
      ...(currentSnapshot.orderIds.length === 0 ? ['order-ids'] : []),
      ...(!cardsComplete && currentSnapshot.orderCardCount > 0 ? ['card-set-complete'] : []),
      ...(signals.loadingDetected ? ['loading-finished'] : [])
    ];
    const result: OrderPageReadinessResult = {
      evidence: {
        status: timeout ? 'TIMEOUT' : status,
        sampled: true,
        observedAt: new Date().toISOString(),
        currentUrl: this.sanitizedPageUrl(currentUrl),
        pageTitle: signals.pageTitle,
        readyState: signals.readyState,
        expectedPageState: 'BUYER_ORDER_LIST',
        routeMatches,
        orderCardCount: currentSnapshot.orderCardCount,
        orderIdCount: currentSnapshot.orderIds.length,
        page: currentSnapshot.page,
        pageSize: currentSnapshot.pageSize,
        totalKnown: currentSnapshot.totalKnown === true,
        total: currentSnapshot.totalKnown ? currentSnapshot.total : null,
        orderListContainerDetected: signals.orderListContainerDetected,
        legacyOrderMarkerCount: signals.legacyOrderMarkerCount,
        paginationDetected: signals.paginationDetected,
        loadingDetected: signals.loadingDetected,
        emptyStateDetected: signals.emptyStateDetected,
        authRequiredDetected: signals.authRequiredDetected,
        challengeDetected: signals.challengeDetected,
        allOrdersStatusActive: signals.allOrdersStatusActive,
        matchedSignals,
        missingSignals,
        ...(timeout ? {
          timeoutSeconds: Math.ceil(timeout.timeoutMs / 1000),
          finalErrorCode: timeout.errorCode
        } : {})
      },
      snapshot: currentSnapshot
    };
    this.latestReadiness.set(page, result.evidence);
    this.latestOrderSnapshots.set(page, currentSnapshot);
    this.diagnosticsForCurrentRun()?.mark('ORDER_LIST_READINESS_SAMPLE_COMPLETED');
    this.diagnosticsForCurrentRun()?.setBrowserState({ currentUrl, pageClosed: page.isClosed(), pageRole: 'LIST' });
    return result;
  }

  private readinessError(evidence: OrderPageReadinessEvidence, code: string): Error {
    this.hooks.onReadinessFailure?.({ ...evidence, finalErrorCode: code });
    return new Error(code);
  }

  private async currentStatusIsAllOrders(page: Page): Promise<boolean> {
    const configured = new URL(this.config.orderListUrl);
    const current = new URL(page.url());
    if (current.origin !== configured.origin || current.pathname !== configured.pathname) return false;
    const paginationKeys = new Set(['page', 'pageno', 'pagenum', 'pagesize', 'current', 'total']);
    const normalizeParams = (params: URLSearchParams): string => JSON.stringify(
      [...params.entries()]
        .filter(([key]) => !paginationKeys.has(key.toLowerCase()))
        .sort(([leftKey, leftValue], [rightKey, rightValue]) =>
          leftKey.localeCompare(rightKey) || leftValue.localeCompare(rightValue))
    );
    if (normalizeParams(current.searchParams) !== normalizeParams(configured.searchParams)) return false;
    // A new scan always starts at page one, even if a prior run left the all-orders tab open.
    const pagination = page.locator('q-pagination:visible').last();
    if (await pagination.count() === 0 || await pagination.getAttribute('current') !== '1') return false;
    const activeTabs = await page.locator(
      '.menu-item.active, [role="tab"][aria-selected="true"], [aria-current="page"]'
    ).evaluateAll((nodes) => nodes.map((node) =>
      ((node as HTMLElement).innerText ?? node.textContent ?? '').replace(/\s+/g, ' ').trim()
    )).catch(() => []);
    return activeTabs.some((text) => /^(全部订单|已买到的货品)$/.test(text));
  }

  async ensureAllOrdersPage(page: Page, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) throw new Error('POLL_ABORTED');
    const alreadyAllOrders = await this.diagnosticOperation(
      'ALL_ORDERS_STATUS_CHECK_START', 'ALL_ORDERS_STATUS_CHECK_END',
      'ALL_ORDERS_STATUS_CHECK_FAILED', this.config.orderListTimeoutMs,
      () => this.currentStatusIsAllOrders(page)
    );
    if (alreadyAllOrders) return false;
    if (signal?.aborted) throw new Error('POLL_ABORTED');
    await this.safeNavigate(page, this.config.orderListUrl, 'ALL_ORDERS_TAB', '全部订单');
    return true;
  }

  private async sessionFor(page: Page): Promise<SessionState> {
    let session = await this.diagnosticOperation(
      'SESSION_STATE_START', 'SESSION_STATE_END', 'SESSION_STATE_FAILED',
      this.config.orderListTimeoutMs, () => sessionState(page)
    );
    if (session.loggedIn && !session.accountId && is1688BuyerOrderListUrl(page.url())) {
      await this.diagnosticOperation(
        'SESSION_ACCOUNT_MARKER_WAIT_START', 'SESSION_ACCOUNT_MARKER_WAIT_END',
        'SESSION_ACCOUNT_MARKER_WAIT_FAILED', 3_000,
        () => page.locator('.userNick.cbu-translate-disable, .order-item-header').first()
          .waitFor({ state: 'attached', timeout: 3_000 })
      ).catch(() => undefined);
      session = await this.diagnosticOperation(
        'SESSION_STATE_START', 'SESSION_STATE_END', 'SESSION_STATE_FAILED',
        this.config.orderListTimeoutMs, () => sessionState(page)
      );
    }
    if (session.loggedIn && !session.accountId) {
      session.accountId = await this.accountFallback();
    }
    return session;
  }

  async getSession(): Promise<{ listPage: Page; session: SessionState }> {
    return this.diagnosticOperation(
      'GET_SESSION_START', 'GET_SESSION_END', 'GET_SESSION_FAILED', null,
      async () => {
        await this.open();
        if (!this.context || !this.listPage) throw new Error('BROWSER_NOT_OPEN');
        const pages = this.context.pages().filter((page) => !page.isClosed());
        for (const page of [...pages].reverse()) {
          const session = await this.diagnosticOperation(
            'GET_SESSION_PAGE_START', 'GET_SESSION_PAGE_END', 'GET_SESSION_PAGE_FAILED', null,
            () => this.sessionFor(page)
          );
          if (session.loggedIn || session.captcha) {
            this.listPage = page;
            this.diagnosticsForCurrentRun()?.setBrowserState({
              currentUrl: page.url(), pageClosed: page.isClosed(), pageRole: 'LIST'
            });
            return { listPage: page, session };
          }
        }
        const session = await this.diagnosticOperation(
          'GET_SESSION_PAGE_START', 'GET_SESSION_PAGE_END', 'GET_SESSION_PAGE_FAILED', null,
          () => this.sessionFor(this.listPage!)
        );
        return { listPage: this.listPage, session };
      }
    );
  }

  async waitForAuthenticatedSession(): Promise<{ listPage: Page; session: SessionState }> {
    return this.diagnosticOperation(
      'WAIT_AUTH_START', 'WAIT_AUTH_END', 'WAIT_AUTH_FAILED', null,
      async () => {
        for (;;) {
          this.diagnosticsForCurrentRun()?.mark('WAIT_AUTH_ITERATION', 5_000);
          const current = await this.getSession();
          if (current.session.loggedIn || current.session.captcha) return current;
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
    );
  }

  async bringToFront(): Promise<void> {
    const { listPage } = await this.open();
    await listPage.bringToFront();
  }

  async pageForWork(): Promise<Page> {
    await this.open();
    if (!this.context) throw new Error('BROWSER_NOT_OPEN');
    if (!this.workPage || this.workPage.isClosed()) this.workPage = await this.context.newPage();
    return this.workPage;
  }

  async pageForDiagnostic(): Promise<Page> {
    await this.open();
    if (!this.context) throw new Error('BROWSER_NOT_OPEN');
    return await this.context.newPage();
  }

  async safeNavigate(page: Page, url: string, action: string, label: string): Promise<void> {
    assertAllowedClick(action, label);
    const target = new URL(url, page.url());
    const allowed = new URL(this.config.baseUrl);
    if (target.host !== allowed.host && target.host !== 'air.1688.com') throw new Error('NAVIGATION_HOST_BLOCKED');
    const orderListNavigation = this.isConfiguredOrderListRoute(target.toString()) || is1688BuyerOrderListUrl(target.toString());
    const names = orderListNavigation
      ? ['ORDER_LIST_NAVIGATION_START', 'ORDER_LIST_NAVIGATION_COMMIT', 'ORDER_LIST_NAVIGATION_FAILED'] as const
      : ['BROWSER_NAVIGATION_START', 'BROWSER_NAVIGATION_COMMIT', 'BROWSER_NAVIGATION_FAILED'] as const;
    const role = page === this.listPage ? 'LIST' : page === this.workPage ? 'WORK' : 'OTHER';
    this.diagnosticsForCurrentRun()?.setBrowserState({
      currentUrl: role === 'LIST' ? page.url() : undefined,
      pageClosed: false,
      pageRole: role
    });
    await this.diagnosticOperation(names[0], names[1], names[2], this.config.orderListTimeoutMs, async () => {
      await page.goto(target.toString(), {
        waitUntil: 'commit',
        timeout: this.config.orderListTimeoutMs
      });
    });
    if (role === 'LIST') {
      this.diagnosticsForCurrentRun()?.setBrowserState({ currentUrl: page.url(), pageClosed: false, pageRole: role });
    }
  }

  async readOrderListSnapshot(page: Page): Promise<OrderListSnapshot> {
    return this.diagnosticOperation(
      'ORDER_LIST_SNAPSHOT_START', 'ORDER_LIST_SNAPSHOT_END', 'ORDER_LIST_SNAPSHOT_FAILED',
      this.config.orderListTimeoutMs, () => this.readOrderListSnapshotImpl(page)
    );
  }

  private async readOrderListSnapshotImpl(page: Page): Promise<OrderListSnapshot> {
    const pagination = page.locator('q-pagination:visible').last();
    const hasPagination = await pagination.count() > 0;
    const pageNumber = hasPagination ? Number(await pagination.getAttribute('current') ?? '0') : 0;
    const pageSize = hasPagination ? Number(
      await pagination.getAttribute('pagesize') ??
      await pagination.locator('q-select').first().getAttribute('value') ??
      '0'
    ) : 0;
    const rawTotal = hasPagination ? await pagination.getAttribute('total') : null;
    const totalKnown = rawTotal != null && /^\d+$/.test(rawTotal);
    const total = totalKnown ? Number(rawTotal) : 0;
    const generation = hasPagination
      ? await pagination.getAttribute('data-list-generation') ?? ''
      : '';
    const cards = page.locator('[data-order-card], [data-testid="order-card"], order-item');
    const rawCards = await cards.evaluateAll((nodes) => nodes.map((node) => {
      const text = (node as HTMLElement).innerText ?? '';
      const tracker = node.getAttribute('data-tracker-args') ?? '';
      return node.getAttribute('data-order-number') ??
        tracker.match(/(?:^|&)orderId=(\d{8,30})(?:&|$)/)?.[1] ??
        text.match(/(?:订单号|交易订单号)\s*[:：]?\s*(\d{8,30})/)?.[1] ??
        '';
    }));
    const orderIds = rawCards.filter(Boolean);
    return {
      page: pageNumber,
      pageSize,
      total,
      totalKnown,
      orderCardCount: rawCards.length,
      orderIds,
      firstOrderId: orderIds[0] ?? null,
      lastOrderId: orderIds.at(-1) ?? null,
      generation,
      signature: `${pageNumber}|${pageSize}|${totalKnown ? total : 'unknown'}|${generation}|${orderIds.join(',')}`
    };
  }

  private async readOrderListSnapshotDuringNavigation(page: Page): Promise<OrderListSnapshot> {
    if (page.isClosed()) throw new Error('ORDER_LIST_PAGE_CLOSED');
    try {
      return await this.readOrderListSnapshot(page);
    } catch {
      // Clicking page-size/next performs a real navigation. A polling tick can
      // land between the old and new execution contexts; treat that tick as
      // "not ready" and let the bounded deadline continue.
      return {
        page: 0,
        pageSize: 0,
        total: 0,
        orderCardCount: 0,
        orderIds: [],
        firstOrderId: null,
        lastOrderId: null,
        generation: '',
        signature: 'navigation-in-progress'
      };
    }
  }

  private async guardedSession(): Promise<void> {
    await this.hooks.guard?.();
  }

  async waitForStableOrderList(
    page: Page,
    options: {
      expectedPage?: number;
      expectedPageSize?: number;
      previousOrderIds?: string[];
      previousGeneration?: string;
      allowUnchangedWhenComplete?: boolean;
      timeoutMs?: number;
      step: string;
      refreshed?: boolean;
      fallback?: boolean;
      signal?: AbortSignal;
    }
  ): Promise<OrderListSnapshot> {
    this.diagnosticsForCurrentRun()?.mark('ORDER_LIST_READINESS_LOOP_START');
    const timeoutMs = options.timeoutMs ?? this.config.orderListTimeoutMs;
    const previousSignature = options.previousOrderIds?.join(',');
    try {
      const result = await pollUntil<OrderPageReadinessResult>({
        timeoutMs,
        intervalMs: this.config.pollIntervalMs,
        guard: () => this.guardedSession(),
        signal: options.signal,
        inspect: async () => {
          const snapshot = await this.readOrderListSnapshotDuringNavigation(page);
          return this.detectOrderPageReady(page, snapshot);
        },
        ready: (current, previous) => {
          const { status } = current.evidence;
          if (status === 'WRONG_PAGE' || status === 'AUTH_REQUIRED' || status === 'BLOCKED_OR_CHALLENGE') return true;
          if (status === 'READY_EMPTY') {
            return previous?.evidence.status === 'READY_EMPTY' &&
              previous.snapshot.signature === current.snapshot.signature;
          }
          if (options.expectedPage != null && current.snapshot.page !== options.expectedPage) return false;
          if (options.expectedPageSize != null && current.snapshot.pageSize !== options.expectedPageSize) return false;
          if (status !== 'READY_WITH_ORDERS') return false;
          const value = current.snapshot;
          if (value.page <= 0 || value.pageSize <= 0 || value.orderCardCount <= 0) return false;
          if (value.orderCardCount > value.pageSize || new Set(value.orderIds).size !== value.orderCardCount) return false;
          if (previousSignature != null && value.orderIds.join(',') === previousSignature) {
            const completeKnownResult = options.allowUnchangedWhenComplete &&
              value.totalKnown === true &&
              value.total > 0 &&
              value.orderCardCount === Math.min(value.total, value.pageSize);
            const generationChanged = Boolean(value.generation) &&
              value.generation !== options.previousGeneration;
            if (!completeKnownResult && !generationChanged) return false;
          }
          return previous?.snapshot.signature === value.signature;
        },
        onProgress: ({ elapsedMs, timeoutMs: maximum, value }) => this.hooks.onProgress?.({
          step: options.step,
          elapsedMs,
          timeoutMs: maximum,
          page: value.snapshot.page,
          pageSize: value.snapshot.pageSize,
          orderCardCount: value.snapshot.orderCardCount,
          refreshed: Boolean(options.refreshed),
          fallback: Boolean(options.fallback)
        }),
        timeoutCode: 'ORDER_PAGE_TIMEOUT'
      });
      const { evidence, snapshot } = result.value;
      if (evidence.status === 'WRONG_PAGE') throw this.readinessError(evidence, 'ORDER_PAGE_WRONG_ROUTE');
      if (evidence.status === 'AUTH_REQUIRED') throw this.readinessError(evidence, 'LOGIN_EXPIRED');
      if (evidence.status === 'BLOCKED_OR_CHALLENGE') throw this.readinessError(evidence, 'CAPTCHA_REQUIRED');
      return { ...snapshot, readinessStatus: evidence.status };
    } catch (error) {
      if (error instanceof PollTimeoutError) {
        this.reportOrderPageTimeout(page, timeoutMs, 'ORDER_PAGE_TIMEOUT', 'READINESS_POLL');
        throw new Error('ORDER_PAGE_TIMEOUT');
      }
      throw error;
    }
  }

  private async selectPageSize(page: Page, target: 100 | 50, signal?: AbortSignal): Promise<void> {
    return this.diagnosticOperation(
      'PAGE_SIZE_SELECTION_START', 'PAGE_SIZE_SELECTION_END', 'PAGE_SIZE_SELECTION_FAILED',
      this.config.pageSizeTimeoutMs, () => this.selectPageSizeOperation(page, target, signal)
    );
  }

  private async selectPageSizeOperation(page: Page, target: 100 | 50, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new Error('POLL_ABORTED');
    const pagination = page.locator('q-pagination:visible').last();
    if (await pagination.count() === 0) throw new Error('PAGE_SIZE_CONTROL_MISSING');
    const select = pagination.locator('q-select').first();
    if (await select.count() === 0) throw new Error('PAGE_SIZE_CONTROL_MISSING');
    // The real q-select host lives inside q-pagination's Shadow DOM and has no
    // layout box of its own. Click its visible selector; the fallback keeps the
    // local Fake 1688 fixture and any non-shadow implementation compatible.
    const visibleSelector = select.locator('.q-select-selector').first();
    if (await visibleSelector.count() > 0) {
      await visibleSelector.click();
    } else {
      await select.click();
    }
    if (signal?.aborted) throw new Error('POLL_ABORTED');
    const option = pagination.locator(`q-select-option[value="${target}"]`).first();
    await option.waitFor({ state: 'visible', timeout: 5_000 });
    await option.click();
  }

  private hasConfirmedPartialTargetPage(page: Page, target: 100): boolean {
    const evidence = this.latestReadiness.get(page);
    const snapshot = this.latestOrderSnapshots.get(page);
    if (!evidence || !snapshot) return false;
    const expectedCardCount = snapshot.totalKnown
      ? Math.min(snapshot.pageSize, Math.max(0, snapshot.total - (snapshot.page - 1) * snapshot.pageSize))
      : snapshot.pageSize;
    const hasDistinctCards = snapshot.orderIds.length === snapshot.orderCardCount &&
      new Set(snapshot.orderIds).size === snapshot.orderCardCount;
    return evidence.status === 'NOT_READY' &&
      evidence.expectedPageState === 'BUYER_ORDER_LIST' &&
      evidence.pageTitle === '已买到的货品' &&
      evidence.routeMatches &&
      evidence.readyState !== 'loading' &&
      evidence.paginationDetected &&
      evidence.allOrdersStatusActive &&
      !evidence.authRequiredDetected &&
      !evidence.challengeDetected &&
      !evidence.emptyStateDetected &&
      evidence.page === 1 && evidence.pageSize === target &&
      evidence.orderCardCount === snapshot.orderCardCount &&
      evidence.orderIdCount === snapshot.orderIds.length &&
      snapshot.page === 1 && snapshot.pageSize === target &&
      snapshot.orderCardCount > 0 && snapshot.orderCardCount < expectedCardCount &&
      hasDistinctCards;
  }

  private async waitForPartialTargetPage(
    page: Page,
    previousOrderIds: string[],
    previousGeneration: string,
    deadline: number,
    signal?: AbortSignal
  ): Promise<OrderListSnapshot> {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0 || signal?.aborted) throw new Error('ORDER_PAGE_TIMEOUT');
    return await this.waitForStableOrderList(page, {
      expectedPage: 1,
      expectedPageSize: this.config.targetPageSize,
      previousOrderIds,
      previousGeneration,
      allowUnchangedWhenComplete: true,
      timeoutMs: remainingMs,
      step: '订单卡片仍未完整，继续等待每页100条列表稳定……',
      signal
    });
  }

  async ensurePreferredPageSize(page: Page, signal?: AbortSignal): Promise<PageSizeResult> {
    const deadline = Date.now() + this.config.pageSizeTimeoutMs;
    const stageTimeout = (remainingStages: number): number => {
      if (signal?.aborted) throw new Error('POLL_ABORTED');
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('ORDER_PAGE_TIMEOUT');
      return Math.max(1, Math.min(
        this.config.orderListTimeoutMs,
        Math.floor(remaining / (remainingStages + 1))
      ));
    };
    let refreshed = false;
    let current = await this.waitForStableOrderList(page, {
      step: '正在等待订单列表加载……',
      timeoutMs: stageTimeout(0),
      signal
    });
    if (current.readinessStatus === 'READY_EMPTY') {
      return { pageSize: current.pageSize === 50 ? 50 : 100, fallback: false, refreshed, snapshot: current };
    }
    if (current.pageSize === this.config.targetPageSize) {
      return { pageSize: 100, fallback: false, refreshed, snapshot: current };
    }
    const orderIdsBeforeSelection = [...current.orderIds];
    const signatureBeforeSelection = orderIdsBeforeSelection.join(',');
    const generationBeforeSelection = current.generation;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        if (signal?.aborted) throw new Error('POLL_ABORTED');
        await this.selectPageSize(page, this.config.targetPageSize, signal);
        current = await this.waitForStableOrderList(page, {
          expectedPage: 1,
          expectedPageSize: this.config.targetPageSize,
          previousOrderIds: orderIdsBeforeSelection,
          previousGeneration: generationBeforeSelection,
          allowUnchangedWhenComplete: true,
          timeoutMs: stageTimeout(1),
          step: '正在切换至每页100条……',
          refreshed,
          signal
        });
        return { pageSize: 100, fallback: false, refreshed, snapshot: current };
      } catch (error) {
        const code = error instanceof Error ? error.message : String(error);
        if (['LOGIN_EXPIRED', 'CAPTCHA_REQUIRED', 'POLL_ABORTED', 'ORDER_PAGE_WRONG_ROUTE'].includes(code)) throw error;
        if (signal?.aborted || Date.now() >= deadline) throw new Error('ORDER_PAGE_TIMEOUT');
        if (attempt === 1) {
          if (this.hasConfirmedPartialTargetPage(page, this.config.targetPageSize)) {
            current = await this.waitForPartialTargetPage(
              page,
              orderIdsBeforeSelection,
              generationBeforeSelection,
              deadline,
              signal
            );
            return { pageSize: 100, fallback: false, refreshed, snapshot: current };
          }
          refreshed = true;
          await page.reload({
            waitUntil: 'commit',
            timeout: stageTimeout(0)
          });
          current = await this.waitForStableOrderList(page, {
            step: '100条确认失败，正在刷新订单列表……',
            timeoutMs: stageTimeout(0),
            refreshed,
            signal
          });
          if (
            current.pageSize === this.config.targetPageSize &&
            (
              current.orderIds.join(',') !== signatureBeforeSelection ||
              (Boolean(current.generation) && current.generation !== generationBeforeSelection)
            )
          ) {
            return { pageSize: 100, fallback: false, refreshed, snapshot: current };
          }
        }
      }
    }
    try {
      if (signal?.aborted) throw new Error('POLL_ABORTED');
      await this.selectPageSize(page, this.config.fallbackPageSize, signal);
      current = await this.waitForStableOrderList(page, {
        expectedPage: 1,
        expectedPageSize: this.config.fallbackPageSize,
        previousOrderIds: current.orderIds,
        previousGeneration: current.generation,
        allowUnchangedWhenComplete: true,
        timeoutMs: stageTimeout(1),
        step: '100条加载失败，正在安全降级为50条……',
        refreshed,
        fallback: true,
        signal
      });
      return { pageSize: 50, fallback: true, refreshed, snapshot: current };
    } catch (error) {
      const code = error instanceof Error ? error.message : String(error);
      if (['LOGIN_EXPIRED', 'CAPTCHA_REQUIRED', 'POLL_ABORTED', 'ORDER_PAGE_WRONG_ROUTE'].includes(code)) throw error;
      if (signal?.aborted || Date.now() >= deadline) throw new Error('ORDER_PAGE_TIMEOUT');
      throw new Error('PAGE_SIZE_100_NOT_CONFIRMED');
    }
  }

  async goToNextOrderPage(
    page: Page,
    expectedPage: number,
    pageSize: 100 | 50,
    previousOrderIds: string[]
  ): Promise<OrderListSnapshot | null> {
    assertAllowedClick('NEXT_PAGE', '下一页');
    const realPagination = page.locator('q-pagination:visible').last();
    if (await realPagination.count() > 0) {
      const current = Number(await realPagination.getAttribute('current') ?? '0');
      const total = Number(await realPagination.getAttribute('total') ?? '0');
      if (total > 0 && current * pageSize >= total) return null;
      const next = realPagination.locator('button.ui-page-next:not([disabled])');
      if (await next.count() === 0) return null;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          await next.click();
          return await this.waitForStableOrderList(page, {
            expectedPage,
            expectedPageSize: pageSize,
            previousOrderIds,
            timeoutMs: this.config.pageNavigationTimeoutMs,
            step: `正在等待第${expectedPage}页订单稳定……`
          });
        } catch (error) {
          const code = error instanceof Error ? error.message : String(error);
          if (['LOGIN_EXPIRED', 'CAPTCHA_REQUIRED', 'POLL_ABORTED'].includes(code)) throw error;
          const actual = await this.readOrderListSnapshot(page);
          if (actual.page === expectedPage) {
            try {
              return await this.waitForStableOrderList(page, {
                expectedPage,
                expectedPageSize: pageSize,
                previousOrderIds,
                timeoutMs: this.config.pageNavigationTimeoutMs,
                step: `第${expectedPage}页页码已更新，继续等待订单内容……`
              });
            } catch (waitError) {
              const waitCode = waitError instanceof Error ? waitError.message : String(waitError);
              if (['LOGIN_EXPIRED', 'CAPTCHA_REQUIRED', 'POLL_ABORTED'].includes(waitCode)) throw waitError;
              throw new Error('NEXT_PAGE_NOT_CONFIRMED');
            }
          }
          if (attempt === 2) throw new Error('NEXT_PAGE_NOT_CONFIRMED');
        }
      }
      throw new Error('NEXT_PAGE_NOT_CONFIRMED');
    }
    const next = page.locator('[data-next-page], a:has-text("下一页")').first();
    if (await next.count() === 0) return null;
    await next.click();
    return await this.waitForStableOrderList(page, {
      expectedPage,
      expectedPageSize: pageSize,
      previousOrderIds,
      timeoutMs: this.config.pageNavigationTimeoutMs,
      step: `正在等待第${expectedPage}页订单稳定……`
    });
  }

  async closeWorkPage(): Promise<void> {
    if (this.workPage && !this.workPage.isClosed()) {
      assertAllowedClick('CLOSE_WORK_PAGE', '关闭工作页');
      await this.workPage.close();
    }
    this.workPage = null;
  }

  async close(): Promise<void> {
    await this.context?.close();
    this.context = null;
    this.listPage = null;
    this.workPage = null;
  }
}
