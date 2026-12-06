import { describe, expect, it, vi } from 'vitest';
import {
  phaseElapsedSeconds,
  type PhaseTimer,
  type RuntimePhase,
  withPhaseTimeout
} from '../../src/phase.js';

describe('collector phase watchdog', () => {
  it('freezes the timer at a failed phase finish time', () => {
    const phase: RuntimePhase = {
      name: 'SCANNING_PAGE_SIZE', startedAt: '2026-09-24T00:00:00Z',
      lastProgressAt: '2026-09-24T00:00:30Z', finishedAt: '2026-09-24T00:00:30Z',
      timeoutSeconds: 30, outcome: 'TIMEOUT', orderSuffix: null, ordinal: null, attempt: 1, detail: 'timeout'
    };
    expect(phaseElapsedSeconds(phase, Date.parse('2026-09-24T00:10:00Z'))).toBe(30);
  });
  it('reports deterministic elapsed seconds', () => {
    const phase: RuntimePhase = {
      name: 'OPENING_ORDER_DETAIL',
      startedAt: '2026-07-24T00:00:00.000Z',
      lastProgressAt: '2026-07-24T00:00:03.000Z',
      timeoutSeconds: 30,
      orderSuffix: '123456',
      ordinal: null,
      attempt: 1,
      detail: 'opening'
    };
    expect(phaseElapsedSeconds(phase, Date.parse('2026-07-24T00:00:12.900Z'))).toBe(12);
  });

  it('ends a phase with its explicit watchdog code without a real wait', async () => {
    let fire: () => void = () => undefined;
    const timer: PhaseTimer = {
      set: (next) => {
        fire = next;
        return 1;
      },
      clear: vi.fn()
    };
    const timedOut = vi.fn();
    const pending = withPhaseTimeout(
      () => new Promise<string>(() => undefined),
      30_000,
      'GENERATING_PDF_TIMEOUT',
      timedOut,
      timer
    );
    fire();
    await expect(pending).rejects.toThrow('GENERATING_PDF_TIMEOUT');
    expect(timedOut).toHaveBeenCalledOnce();
    expect(timer.clear).toHaveBeenCalledOnce();
  });
});
