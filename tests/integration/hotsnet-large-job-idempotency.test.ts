import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { closeDb } from '@/lib/db';
import { resetTestDatabase } from '@/tests/helpers/db-reset';
import { createHotsnetExportFixture } from '@/tests/helpers/hotsnet-export-fixture';
import { prepareExportUpload } from '@/lib/hotsnet-uploader/prepare';
import { startDryRun, getRun } from '@/lib/hotsnet-uploader/process-manager';
import {
  findBlockingLargeJob,
  findReusableLargeJob,
  largeJobIdempotencyKey,
  planLargeJob,
  updateLargeJob,
  readLargeJob,
} from '@/lib/hotsnet-uploader/large-job-store';
import { getLargeJob, startLargeJob, stopLargeJob } from '@/lib/hotsnet-uploader/large-job-process';
import { HOTSNET_LARGE_JOBS_ROOT, HOTSNET_LOCKS_ROOT } from '@/lib/hotsnet-uploader/paths';

async function waitForRun(runId: string, states: string[], timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let snapshot = getRun(runId);
  while (!states.includes(String(snapshot.effectiveState)) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    snapshot = getRun(runId);
  }
  expect(states).toContain(String(snapshot.effectiveState));
  return snapshot;
}

async function waitForLargeJob(largeJobId: string, states: string[], timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let snapshot = getLargeJob(largeJobId);
  while (!states.includes(String(snapshot.effectiveState)) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    snapshot = getLargeJob(largeJobId);
  }
  expect(states).toContain(String(snapshot.effectiveState));
  const lockPath = path.join(HOTSNET_LOCKS_ROOT, 'active.json');
  while (fs.existsSync(lockPath) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  expect(fs.existsSync(lockPath)).toBe(false);
}

describe('Hotsnet large job confirmation reliability', () => {
  beforeEach(() => {
    closeDb();
    resetTestDatabase();
    process.env.HOTSNET_FAKE_ITEM_DELAY_MS = '5';
  });

  afterEach(() => {
    closeDb();
  });

  it('idempotency key sorts product codes and includes policy', () => {
    expect(
      largeJobIdempotencyKey({
        prepareId: 'prepare-a',
        dryRunId: 'run-dry',
        exportRunId: 18,
        productCodes: ['A9100', 'A9094', 'A9095'],
        itemFailurePolicy: 'best-effort-continue',
      }),
    ).toBe(
      largeJobIdempotencyKey({
        prepareId: 'prepare-a',
        dryRunId: 'run-dry',
        exportRunId: 18,
        productCodes: ['A9094', 'A9095', 'A9100'],
        itemFailurePolicy: 'best-effort-continue',
      }),
    );
  });

  it('historical NEEDS_ATTENTION does not block a new 7-item start', async () => {
    const codes = ['A9094', 'A9095', 'A9096', 'A9097', 'A9098', 'A9099', 'A9100'];
    const fixture = await createHotsnetExportFixture({ codes });
    const prepared = await prepareExportUpload(fixture.exportRunId);
    const dry = startDryRun(prepared.prepareId);
    await waitForRun(dry.runId, ['COMPLETED']);

    const blocker = planLargeJob({
      prepareId: prepared.prepareId,
      dryRunId: dry.runId,
      productCodes: codes.slice(0, 3),
    });
    updateLargeJob(blocker.largeJobId, { state: 'NEEDS_ATTENTION', pauseReason: 'fixture A9093-like' }, 'TEST_NEEDS_ATTENTION');
    expect(findBlockingLargeJob()).toBeNull();

    const plan = planLargeJob({
      prepareId: prepared.prepareId,
      dryRunId: dry.runId,
      productCodes: codes,
    });
    expect(plan.selectedProductCodes).toEqual(codes);
    expect(plan.itemFailurePolicy).toBe('best-effort-continue');
    expect(plan.largeJobId).not.toBe(blocker.largeJobId);

    const started = startLargeJob({
      largeJobId: plan.largeJobId,
      confirmUpload: 'UPLOAD',
      importConfirmed: true,
    });
    expect(['RUNNING', 'WAITING_FOR_LOGIN']).toContain(started.state);
    expect(readLargeJob(blocker.largeJobId).state).toBe('NEEDS_ATTENTION');
    try {
      stopLargeJob(plan.largeJobId);
    } catch {
      // Fake coordinator may already exit in tiny batches.
    }
    await waitForLargeJob(plan.largeJobId, ['STOPPED', 'COMPLETED']);
  });

  it('repeated 200-item plan for the same selection reuses WAITING_CONFIRMATION job', async () => {
    const codes = Array.from({ length: 200 }, (_, index) => `ID200${String(index + 1).padStart(3, '0')}`);
    const fixture = await createHotsnetExportFixture({ codes });
    const prepared = await prepareExportUpload(fixture.exportRunId);
    const dry = startDryRun(prepared.prepareId);
    await waitForRun(dry.runId, ['COMPLETED']);

    const first = planLargeJob({
      prepareId: prepared.prepareId,
      dryRunId: dry.runId,
      productCodes: codes,
    });
    const second = planLargeJob({
      prepareId: prepared.prepareId,
      dryRunId: dry.runId,
      productCodes: [...codes].reverse(),
    });
    expect(second.largeJobId).toBe(first.largeJobId);
    expect(second.recoveredExisting).toBe(true);
    expect(second).toMatchObject({ totalItems: 200, childBatchCount: 20, maxItems: 200, maxChildBatches: 20 });
    expect(
      findReusableLargeJob({
        prepareId: prepared.prepareId,
        dryRunId: dry.runId,
        exportRunId: prepared.exportRunId,
        productCodes: codes,
      })?.largeJobId,
    ).toBe(first.largeJobId);
    const matching = fs
      .readdirSync(HOTSNET_LARGE_JOBS_ROOT)
      .filter((name) => name.startsWith('large-job-'))
      .filter((name) => {
        const raw = fs.readFileSync(path.join(HOTSNET_LARGE_JOBS_ROOT, name, 'large-job.json'), 'utf8');
        return raw.includes(first.largeJobId);
      });
    expect(matching.length).toBeGreaterThanOrEqual(1);
  });

  it('start while already RUNNING returns recoveredExisting without spawning another coordinator', async () => {
    const codes = ['IDEM01', 'IDEM02'];
    const fixture = await createHotsnetExportFixture({ codes });
    const prepared = await prepareExportUpload(fixture.exportRunId);
    const dry = startDryRun(prepared.prepareId);
    await waitForRun(dry.runId, ['COMPLETED']);
    const plan = planLargeJob({
      prepareId: prepared.prepareId,
      dryRunId: dry.runId,
      productCodes: codes,
    });
    const first = startLargeJob({
      largeJobId: plan.largeJobId,
      confirmUpload: 'UPLOAD',
      importConfirmed: true,
    });
    expect(first.pid).toBeTruthy();
    const second = startLargeJob({
      largeJobId: plan.largeJobId,
      confirmUpload: 'UPLOAD',
      importConfirmed: true,
    });
    expect(second.recoveredExisting).toBe(true);
    expect(second.largeJobId).toBe(first.largeJobId);
    expect(second.pid).toBe(first.pid);
    await waitForLargeJob(plan.largeJobId, ['COMPLETED']);
  });
});
