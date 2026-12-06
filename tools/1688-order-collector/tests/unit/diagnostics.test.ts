import { describe, expect, it } from 'vitest';
import {
  CollectorDiagnostics,
  diagnosticHttpError,
  normalizeDiagnosticError,
  persistedCollectorErrorCode,
  normalizedPageErrorType,
  sanitizeDiagnosticUrl
} from '../../src/diagnostics.js';

describe('Collector diagnostic evidence', () => {
  it('uses monotonic duration across UTC rollback, rate limits markers and cancels disposed timers', () => {
    let monotonic = 100;
    let utc = '2026-09-24T13:00:00.000Z';
    const timers = new Map<NodeJS.Timeout, () => void>();
    const diagnostics = new CollectorDiagnostics('clock', () => { throw new Error('sink unavailable'); }, {
      monotonicNow: () => monotonic,
      utcNow: () => utc,
      setTimer: (callback) => {
        const id = {} as NodeJS.Timeout;
        timers.set(id, callback);
        return id;
      },
      clearTimer: (id) => { timers.delete(id); }
    });
    diagnostics.setPhase('SCANNING_PAGE_SIZE');
    const operation = diagnostics.begin('SESSION_STATE_START', 30);
    for (let index = 0; index < 20; index += 1) {
      diagnostics.mark('WAIT_AUTH_ITERATION', 5000);
    }
    monotonic = 175;
    utc = '2026-09-24T12:00:00.000Z';
    expect(() => [...timers.values()][0]!()).not.toThrow();
    expect(diagnostics.evidence('PHASE_TIMEOUT')).toMatchObject({
      lastStartedCheckpoint: 'SESSION_STATE_START', currentOperationElapsedMs: 75,
      runElapsedMs: 75, phaseElapsedMs: 75
    });
    expect(diagnostics.evidence('RUN_FAILED').checkpointTimeline
      .filter((event) => event.checkpoint === 'WAIT_AUTH_ITERATION')).toHaveLength(1);
    operation.complete('SESSION_STATE_END');
    expect(diagnostics.successSummary().operationMetrics.SESSION_STATE!.totalMs).toBe(75);
    diagnostics.dispose();
    expect(timers.size).toBe(0);
    const count = diagnostics.successSummary().checkpointCount;
    diagnostics.mark('LATE_MARK');
    expect(diagnostics.successSummary().checkpointCount).toBe(count);
    const pendingDiagnostics = new CollectorDiagnostics('dispose', () => undefined, {
      monotonicNow: () => monotonic, utcNow: () => utc,
      setTimer: (callback) => { const id = {} as NodeJS.Timeout; timers.set(id, callback); return id; },
      clearTimer: (id) => { timers.delete(id); }
    });
    pendingDiagnostics.begin('PENDING_START', 30);
    expect(timers.size).toBe(1);
    pendingDiagnostics.dispose();
    expect(timers.size).toBe(0);
  });

  it('records the nested operation that stalls and leaves the observed promise untouched', async () => {
    const stalls: unknown[] = [];
    const diagnostics = new CollectorDiagnostics('nested-stall', (evidence) => stalls.push(evidence));
    let release!: (value: string) => void;
    let settled = false;
    const operation = diagnostics.operation({
      started: 'GET_SESSION_START', completed: 'GET_SESSION_END', failed: 'GET_SESSION_FAILED'
    }, async () => diagnostics.operation({
      started: 'SESSION_STATE_START', completed: 'SESSION_STATE_END', failed: 'SESSION_STATE_FAILED',
      budgetMs: 10
    }, () => new Promise<string>((resolve) => { release = resolve; })));
    void operation.then(() => { settled = true; });

    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(stalls).toHaveLength(1);
    expect(stalls[0]).toMatchObject({
      trigger: 'OPERATION_STALLED',
      lastStartedCheckpoint: 'SESSION_STATE_START',
      currentOperation: 'SESSION_STATE',
      stalledOperation: 'SESSION_STATE'
    });
    expect(settled).toBe(false);
    release('session');
    await expect(operation).resolves.toBe('session');
    expect(diagnostics.successSummary().operationMetrics).toHaveProperty('SESSION_STATE');
    diagnostics.dispose();
  });

  it('reports a later operation stall after an earlier stalled operation recovers', async () => {
    const stalls: Array<{ stalledOperation: string | null }> = [];
    const timers = new Map<NodeJS.Timeout, () => void>();
    let monotonic = 100;
    const diagnostics = new CollectorDiagnostics('sequential-stalls', (evidence) => stalls.push(evidence), {
      monotonicNow: () => monotonic,
      utcNow: () => '2026-09-24T13:00:00.000Z',
      setTimer: (callback) => {
        const id = {} as NodeJS.Timeout;
        timers.set(id, callback);
        return id;
      },
      clearTimer: (id) => { timers.delete(id); }
    });
    let releaseA!: (value: string) => void;
    const operationA = diagnostics.operation({
      started: 'OPERATION_A_START', completed: 'OPERATION_A_END', failed: 'OPERATION_A_FAILED', budgetMs: 10
    }, () => new Promise<string>((resolve) => { releaseA = resolve; }));
    const timerA = [...timers.values()][0]!;
    monotonic += 10;
    timerA();
    timerA();
    expect(stalls).toMatchObject([{ stalledOperation: 'OPERATION_A' }]);
    releaseA('A recovered');
    await expect(operationA).resolves.toBe('A recovered');

    let releaseB!: (value: string) => void;
    const operationB = diagnostics.operation({
      started: 'OPERATION_B_START', completed: 'OPERATION_B_END', failed: 'OPERATION_B_FAILED', budgetMs: 10
    }, () => new Promise<string>((resolve) => { releaseB = resolve; }));
    const timerB = [...timers.values()][0]!;
    monotonic += 10;
    timerB();
    timerB();
    expect(stalls).toMatchObject([
      { stalledOperation: 'OPERATION_A' },
      { stalledOperation: 'OPERATION_B' }
    ]);
    releaseB('B recovered');
    await expect(operationB).resolves.toBe('B recovered');
    diagnostics.dispose();
  });

  it('keeps successful and failed checkpoint state separate and bounds both histories', () => {
    const diagnostics = new CollectorDiagnostics('bounded', () => undefined);
    const success = diagnostics.begin('GOOD_START');
    success.complete('GOOD_END');
    diagnostics.mark('AUTH_CHECK_START');
    expect(diagnostics.evidence('RUN_FAILED').lastCompletedCheckpoint).toBe('GOOD_END');
    const failed = diagnostics.begin('BAD_START');
    failed.fail('BAD_END', 'UNKNOWN');
    expect(diagnostics.evidence('RUN_FAILED')).toMatchObject({
      lastCompletedCheckpoint: 'GOOD_END',
      lastFailedCheckpoint: 'BAD_END'
    });
    diagnostics.setBrowserState({
      currentUrl: 'https://www.1688.com/order/buyer_order_list.htm', pageRole: 'LIST'
    });
    diagnostics.recordLifecycle('PAGE_CLOSED', {
      url: 'https://www.1688.com/order/private-work-order', pageRole: 'WORK'
    });
    expect(diagnostics.evidence('RUN_FAILED').currentOriginPath)
      .toBe('https://www.1688.com/order/buyer_order_list.htm');
    diagnostics.recordLifecycle('MAIN_FRAME_REQUEST', {
      url: 'https://www.1688.com/login?token=PRIVATE', pageRole: 'LIST'
    });
    expect(diagnostics.evidence('RUN_FAILED').currentOriginPath)
      .toBe('https://www.1688.com/order/buyer_order_list.htm');
    for (let index = 0; index < 120; index += 1) {
      diagnostics.mark(`MARK_${index}`);
      diagnostics.recordLifecycle('MAIN_FRAME_NAVIGATED', {
        url: `https://www.1688.com/order/buyer_order_list.htm/item-${index}`,
        pageRole: index % 2 ? 'WORK' : 'LIST'
      });
    }

    const evidence = diagnostics.evidence('RUN_FAILED');
    expect(evidence.lastFailedCheckpoint).toBe('BAD_END');
    expect(evidence.checkpointTimeline).toHaveLength(100);
    expect(evidence.lifecycle).toHaveLength(50);
    expect(evidence.currentOriginPath).toBe('https://www.1688.com/order/buyer_order_list.htm/[redacted]');
    diagnostics.dispose();
  });

  it('persists only allowlisted error codes and route-safe URL evidence', () => {
    expect(persistedCollectorErrorCode(new Error('SCANNING_PAGE_SIZE_TIMEOUT:https://private/?token=PRIVATE')))
      .toBe('SCANNING_PAGE_SIZE_TIMEOUT');
    expect(persistedCollectorErrorCode(new Error('ACCOUNT_SWITCH_BLOCKED:PRIVATE'))).toBe('ACCOUNT_SWITCH_BLOCKED');
    expect(persistedCollectorErrorCode(new Error('PRINT_PRODUCT_MATCH_AMBIGUOUS:PRIVATE')))
      .toBe('PRINT_PRODUCT_MATCH_AMBIGUOUS');
    expect(persistedCollectorErrorCode(new Error('PRINT_PRODUCT_ORDINAL_INVALID:PRIVATE')))
      .toBe('PRINT_PRODUCT_ORDINAL_INVALID');
    expect(persistedCollectorErrorCode('REQUEST_FAILED')).toBe('REQUEST_FAILED');
    expect(persistedCollectorErrorCode('HTTP_4XX')).toBe('HTTP_4XX');
    expect(persistedCollectorErrorCode('UNKNOWN')).toBe('UNKNOWN');
    expect(persistedCollectorErrorCode(new Error('PRIVATE_CUSTOMER_TOKEN'))).toBe('UNKNOWN');
    expect(persistedCollectorErrorCode(new Error('page.goto: net::ERR_FAILED ?token=PRIVATE'))).toBe('REQUEST_FAILED');
    expect(normalizeDiagnosticError(new Error('secret buyer 500 ordered item ABC'))).toBe('UNKNOWN');
    expect(normalizeDiagnosticError(new Error('net::ERR_CONNECTION_RESET secret'))).toBe('REQUEST_FAILED');
    expect(normalizeDiagnosticError(new Error('HTTP_503 secret'))).toBe('HTTP_5XX');
    expect(diagnosticHttpError(404)).toBe('HTTP_4XX');
    expect(diagnosticHttpError(503)).toBe('HTTP_5XX');
    expect(normalizedPageErrorType(new Error('secret'))).toBe('Error');

    const safe = sanitizeDiagnosticUrl(
      'https://www.1688.com/app/ctf-page/trade-order-list/buyer-order-list.html/123456789?token=PRIVATE#SECRET'
    );
    expect(safe).toBe('https://www.1688.com/app/ctf-page/trade-order-list/buyer-order-list.html/[redacted]');
    expect(safe).not.toMatch(/PRIVATE|SECRET|123456789/);
    expect(sanitizeDiagnosticUrl('https://www.1688.com/order/SECRET%2Fcustomer?access_token=PRIVATE'))
      .toBe('https://www.1688.com/order/[redacted]');
  });
});
