import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { pollUntil } from '../../src/polling.js';

describe('adaptive polling', () => {
  it('times out a stalled inspection and suppresses its late progress callback', async () => {
    let resolveInspection!: (value: boolean) => void;
    let progress = 0;
    await expect(pollUntil({
      timeoutMs: 20, intervalMs: 5,
      inspect: () => new Promise<boolean>(resolve => { resolveInspection = resolve; }),
      ready: Boolean,
      onProgress: () => { progress += 1; }, timeoutCode: 'STALLED_INSPECTION'
    })).rejects.toThrow('STALLED_INSPECTION');
    resolveInspection(true);
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(progress).toBe(0);
  });
  it('defaults to page size 100, one-second polling, and maximum timeouts', () => {
    const config = loadConfig({});
    expect(config.targetPageSize).toBe(100);
    expect(config.fallbackPageSize).toBe(50);
    expect(config.pollIntervalMs).toBe(1_000);
    expect(config.orderListTimeoutMs).toBe(30_000);
    expect(config.imageDownloadTimeoutMs).toBe(45_000);
  });

  it('returns immediately on the third successful check instead of waiting for the timeout', async () => {
    let now = 0;
    let checks = 0;
    const result = await pollUntil({
      timeoutMs: 30_000,
      intervalMs: 1_000,
      now: () => now,
      delay: async (milliseconds) => { now += milliseconds; },
      inspect: async () => ++checks,
      ready: (value) => value === 3
    });
    expect(result).toMatchObject({ value: 3, attempts: 3, elapsedMs: 2_000 });
    expect(checks).toBe(3);
  });

  it('requires two identical stable card snapshots', async () => {
    let now = 0;
    const snapshots = ['20', '55', '84', '100', '100'];
    const result = await pollUntil({
      timeoutMs: 30_000,
      intervalMs: 1_000,
      now: () => now,
      delay: async (milliseconds) => { now += milliseconds; },
      inspect: async () => snapshots.shift()!,
      ready: (value, previous) => value === previous
    });
    expect(result.value).toBe('100');
    expect(result.attempts).toBe(5);
  });

  it('accepts a stable final page with 37 rows', async () => {
    let now = 0;
    const snapshots = [37, 37];
    const result = await pollUntil({
      timeoutMs: 30_000,
      intervalMs: 1_000,
      now: () => now,
      delay: async (milliseconds) => { now += milliseconds; },
      inspect: async () => snapshots.shift()!,
      ready: (value, previous) => value === 37 && previous === 37
    });
    expect(result.attempts).toBe(2);
  });

  it('does not accept a new page number while the order IDs are still from the previous page', async () => {
    let now = 0;
    const snapshots = ['old-ids', 'old-ids', 'new-ids', 'new-ids'];
    const result = await pollUntil({
      timeoutMs: 30_000,
      intervalMs: 1_000,
      now: () => now,
      delay: async (milliseconds) => { now += milliseconds; },
      inspect: async () => snapshots.shift()!,
      ready: (value, previous) => value !== 'old-ids' && value === previous
    });
    expect(result).toMatchObject({ value: 'new-ids', attempts: 4 });
  });

  it('fails at the maximum timeout and does not retry forever', async () => {
    let now = 0;
    await expect(pollUntil({
      timeoutMs: 3_000,
      intervalMs: 1_000,
      now: () => now,
      delay: async (milliseconds) => { now += milliseconds; },
      inspect: async () => false,
      ready: Boolean,
      timeoutCode: 'TEST_TIMEOUT'
    })).rejects.toMatchObject({
      message: 'TEST_TIMEOUT',
      elapsedMs: 3_000
    });
  });

  it('supports AbortSignal and guard-based pause interruption', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(pollUntil({
      timeoutMs: 1_000,
      intervalMs: 10,
      signal: controller.signal,
      inspect: async () => false,
      ready: Boolean
    })).rejects.toThrow('POLL_ABORTED');
    await expect(pollUntil({
      timeoutMs: 1_000,
      intervalMs: 10,
      guard: async () => { throw new Error('USER_PAUSED'); },
      inspect: async () => false,
      ready: Boolean
    })).rejects.toThrow('USER_PAUSED');
  });
});
