import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDb } from '@/lib/db';
import { resetTestDatabase } from '@/tests/helpers/db-reset';
import { createHotsnetExportFixture } from '@/tests/helpers/hotsnet-export-fixture';
import { prepareExportUpload } from '@/lib/hotsnet-uploader/prepare';
import { createIntegratedLargeJob, readLargeJob, writeLargeJob } from '@/lib/hotsnet-uploader/large-job-store';
import { getLargeJob, startIntegratedLargeJob } from '@/lib/hotsnet-uploader/large-job-process';
import { startDryRun } from '@/lib/hotsnet-uploader/process-manager';
import { HOTSNET_LARGE_JOBS_ROOT, HOTSNET_LOCKS_ROOT, HOTSNET_RUNTIME_ROOT } from '@/lib/hotsnet-uploader/paths';

async function prepare(codes: string[]) {
  const fixture = await createHotsnetExportFixture({ codes });
  return prepareExportUpload(fixture.exportRunId);
}

const execFileAsync = promisify(execFile);

async function waitForState(largeJobId: string, states: string[], timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let job = getLargeJob(largeJobId);
  while (!states.includes(String(job.state)) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    job = getLargeJob(largeJobId);
  }
  expect(states).toContain(job.state);
  return job;
}

describe('Hotsnet inline review + upload parent', () => {
  beforeEach(() => {
    closeDb();
    resetTestDatabase();
    process.env.HOTSNET_FAKE_ITEM_DELAY_MS = '10';
  });

  it('creates a v3 parent without Dry Run and starts the same prepared parent', async () => {
    const prepared = await prepare(['INLINE-001', 'INLINE-002']);
    const first = createIntegratedLargeJob({ prepareId: prepared.prepareId, productCodes: ['INLINE-001', 'INLINE-002'] });
    expect(first).toMatchObject({ schemaVersion: 3, validationMode: 'inline-exact-match', state: 'PREPARED' });
    expect(first.dryRunId).toBeUndefined();
    expect(first.batchPlan).toHaveLength(1);
    expect(() => startIntegratedLargeJob({ prepareId: prepared.prepareId, productCodes: first.selectedProductCodes,
      importConfirmed: false, confirmUpload: 'UPLOAD' })).toThrow('Live_Import.xlsx');
    expect(() => startIntegratedLargeJob({ prepareId: prepared.prepareId, productCodes: first.selectedProductCodes,
      importConfirmed: true, confirmUpload: '' })).toThrow('UPLOAD');
    const started = startIntegratedLargeJob({ prepareId: prepared.prepareId, productCodes: first.selectedProductCodes,
      importConfirmed: true, confirmUpload: 'UPLOAD' });
    expect(started.largeJobId).toBe(first.largeJobId);
    expect(started.recoveredExisting).toBe(true);
    const finished = await waitForState(first.largeJobId, ['COMPLETED']);
    expect(finished.successCount).toBe(2);
    expect(finished.items).toMatchObject([
      { productCode: 'INLINE-001', status: 'SUCCESS', saveAttemptCount: 1 },
      { productCode: 'INLINE-002', status: 'SUCCESS', saveAttemptCount: 1 },
    ]);
    const retry = startIntegratedLargeJob({ prepareId: prepared.prepareId,
      productCodes: [...first.selectedProductCodes].reverse(), importConfirmed: true, confirmUpload: 'UPLOAD' });
    expect(retry).toMatchObject({ largeJobId: first.largeJobId, recoveredExisting: true });
  });

  it('20 concurrent equivalent starts reserve one parent and spawn one coordinator', async () => {
    const prepared = await prepare(['CONCURRENT-001']);
    process.env.HOTSNET_FAKE_ITEM_DELAY_MS = '120';
    const requests = await Promise.all(Array.from({ length: 20 }, () => Promise.resolve().then(() =>
      startIntegratedLargeJob({ prepareId: prepared.prepareId, productCodes: ['CONCURRENT-001'],
        importConfirmed: true, confirmUpload: 'UPLOAD' }))));
    expect(new Set(requests.map((job) => job.largeJobId)).size).toBe(1);
    expect(requests.filter((job) => !job.recoveredExisting)).toHaveLength(1);
    const id = requests[0].largeJobId;
    const parentDirectories = fs.readdirSync(HOTSNET_LARGE_JOBS_ROOT)
      .filter((name) => name === id);
    expect(parentDirectories).toHaveLength(1);
    const events = fs.readFileSync(path.join(HOTSNET_LARGE_JOBS_ROOT, id, 'large-job-events.jsonl'), 'utf8');
    expect(events.match(/COORDINATOR_STARTED/g)).toHaveLength(1);
    await waitForState(id, ['COMPLETED']);
    expect(getLargeJob(id).items).toMatchObject([{ saveAttemptCount: 1 }]);
  });

  it('cross-process simultaneous starts share one durable parent and coordinator', async () => {
    const prepared = await prepare(['CONCURRENT-PROCESS-001']);
    process.env.HOTSNET_FAKE_ITEM_DELAY_MS = '120';
    const worker = path.join(process.cwd(), 'tests', 'fixtures', 'integrated-start-worker.mjs');
    const responses = await Promise.all(Array.from({ length: 8 }, () => execFileAsync(
      process.execPath,
      ['--import', 'tsx', worker, prepared.prepareId, 'CONCURRENT-PROCESS-001'],
      { cwd: process.cwd(), env: process.env, timeout: 20_000 },
    )));
    const ids = responses.map(({ stdout }) => JSON.parse(stdout).largeJobId as string);
    expect(new Set(ids).size).toBe(1);
    expect(ids[0]).toMatch(/^large-job-v3-/);
    await waitForState(ids[0], ['COMPLETED']);
    const events = fs.readFileSync(path.join(HOTSNET_LARGE_JOBS_ROOT, ids[0], 'large-job-events.jsonl'), 'utf8');
    expect(events.match(/COORDINATOR_STARTED/g)).toHaveLength(1);
    expect(getLargeJob(ids[0]).items).toMatchObject([{ saveAttemptCount: 1 }]);
  }, 30_000);

  it('freezes 200 items into 20 serial batches and rejects 201', async () => {
    const codes = Array.from({ length: 201 }, (_, index) => `INLINE200-${String(index + 1).padStart(3, '0')}`);
    const prepared = await prepare(codes);
    const job = createIntegratedLargeJob({ prepareId: prepared.prepareId, productCodes: codes.slice(0, 200) });
    expect(job.batchPlan).toHaveLength(20);
    expect(job.batchPlan.every((batch) => batch.itemCount === 10)).toBe(true);
    expect(() => createIntegratedLargeJob({ prepareId: prepared.prepareId, productCodes: codes })).toThrow('1-200');
  });

  it('blocks startup when prepared manifest changes after planning', async () => {
    const prepared = await prepare(['INLINE-HASH-001']);
    const job = createIntegratedLargeJob({ prepareId: prepared.prepareId, productCodes: ['INLINE-HASH-001'] });
    fs.appendFileSync(prepared.manifestPath, '\n');
    expect(() => startIntegratedLargeJob({ prepareId: prepared.prepareId, productCodes: job.selectedProductCodes,
      importConfirmed: true, confirmUpload: 'UPLOAD' })).toThrow('hash 已改变');
    expect(readLargeJob(job.largeJobId).state).toBe('PREPARED');
  });

  it('keeps a saved-unverified item out of a second integrated job', async () => {
    const prepared = await prepare(['INLINE-UNVERIFIED', 'INLINE-AFTER']);
    const started = startIntegratedLargeJob({ prepareId: prepared.prepareId,
      productCodes: ['INLINE-UNVERIFIED', 'INLINE-AFTER'], importConfirmed: true, confirmUpload: 'UPLOAD' });
    const finished = await waitForState(started.largeJobId, ['COMPLETED_WITH_ATTENTION']);
    expect(finished.items).toMatchObject([
      { status: 'SAVED_UNVERIFIED', saveAttempted: true, saveAttemptCount: 1 },
      { status: 'SUCCESS', saveAttempted: true, saveAttemptCount: 1 },
    ]);
    expect(() => createIntegratedLargeJob({ prepareId: prepared.prepareId,
      productCodes: ['INLINE-UNVERIFIED'] })).toThrow('保存');
    const reservationDir = path.join(HOTSNET_RUNTIME_ROOT, 'large-job-idempotency');
    expect(fs.readdirSync(reservationDir).length).toBeGreaterThan(0);
  });

  it('does not let a legacy Dry Run steal an integrated STARTING lock', async () => {
    const prepared = await prepare(['INLINE-LOCK-001']);
    const job = createIntegratedLargeJob({ prepareId: prepared.prepareId, productCodes: ['INLINE-LOCK-001'] });
    job.state = 'STARTING';
    writeLargeJob(job);
    const lockPath = path.join(HOTSNET_LOCKS_ROOT, 'active.json');
    const lock = { runId: job.largeJobId, mode: 'large-upload', pid: null, ownerPid: process.pid };
    fs.writeFileSync(lockPath, JSON.stringify(lock));
    expect(() => startDryRun(prepared.prepareId)).toThrow('已有活动的 Hotsnet 进程');
    expect(JSON.parse(fs.readFileSync(lockPath, 'utf8'))).toMatchObject(lock);
    expect(getLargeJob(job.largeJobId).state).toBe('STARTING');
    job.state = 'FAILED_BEFORE_WRITE';
    writeLargeJob(job);
    fs.unlinkSync(lockPath);
  });

  it('does not let integrated startup steal a legacy pre-spawn lock', async () => {
    const prepared = await prepare(['INLINE-LEGACY-LOCK']);
    fs.mkdirSync(HOTSNET_LOCKS_ROOT, { recursive: true });
    const lockPath = path.join(HOTSNET_LOCKS_ROOT, 'active.json');
    const lock = { runId: 'run-legacy-starting', mode: 'dry-run', pid: null, ownerPid: process.pid };
    fs.writeFileSync(lockPath, JSON.stringify(lock));
    expect(() => startIntegratedLargeJob({ prepareId: prepared.prepareId,
      productCodes: ['INLINE-LEGACY-LOCK'], importConfirmed: true, confirmUpload: 'UPLOAD' })).toThrow('已有活动');
    expect(JSON.parse(fs.readFileSync(lockPath, 'utf8'))).toMatchObject(lock);
    fs.unlinkSync(lockPath);
  });

  it('keeps STARTING and the global lock when startup fails before a durable PID', async () => {
    const prepared = await prepare(['INLINE-START-UNCERTAIN']);
    const planned = createIntegratedLargeJob({ prepareId: prepared.prepareId, productCodes: ['INLINE-START-UNCERTAIN'] });
    const originalCwd = process.cwd();
    try {
      process.chdir(HOTSNET_RUNTIME_ROOT);
      expect(() => startIntegratedLargeJob({ prepareId: prepared.prepareId,
        productCodes: ['INLINE-START-UNCERTAIN'], importConfirmed: true, confirmUpload: 'UPLOAD' }))
        .toThrow('找不到本地 fake large job uploader');
    } finally {
      process.chdir(originalCwd);
    }
    const job = getLargeJob(planned.largeJobId);
    expect(job.state).toBe('STARTING');
    expect(job.pid).toBeNull();
    const lock = JSON.parse(fs.readFileSync(path.join(HOTSNET_LOCKS_ROOT, 'active.json'), 'utf8'));
    expect(lock.runId).toBe(job.largeJobId);
    expect(() => startDryRun(prepared.prepareId)).toThrow('已有活动的 Hotsnet 进程');
    const reconciled = readLargeJob(planned.largeJobId);
    reconciled.state = 'FAILED_BEFORE_WRITE';
    writeLargeJob(reconciled);
    fs.unlinkSync(path.join(HOTSNET_LOCKS_ROOT, 'active.json'));
  });

  it('dead startup owner cannot clear a v3 STARTING lock or start another parent', async () => {
    const first = await prepare(['INLINE-DEAD-OWNER-001']);
    const job = createIntegratedLargeJob({ prepareId: first.prepareId, productCodes: ['INLINE-DEAD-OWNER-001'] });
    job.state = 'STARTING';
    writeLargeJob(job);
    const lockPath = path.join(HOTSNET_LOCKS_ROOT, 'active.json');
    fs.writeFileSync(lockPath, JSON.stringify({
      runId: job.largeJobId, mode: 'large-upload', pid: null, ownerPid: 99999999,
    }));
    expect(() => startDryRun(first.prepareId)).toThrow('已有活动的 Hotsnet 进程');
    const second = await prepare(['INLINE-DEAD-OWNER-002']);
    expect(() => startIntegratedLargeJob({ prepareId: second.prepareId,
      productCodes: ['INLINE-DEAD-OWNER-002'], importConfirmed: true, confirmUpload: 'UPLOAD' }))
      .toThrow('已有活动中的大批量任务');
    expect(JSON.parse(fs.readFileSync(lockPath, 'utf8')).runId).toBe(job.largeJobId);
    job.state = 'FAILED_BEFORE_WRITE';
    writeLargeJob(job);
    fs.unlinkSync(lockPath);
  });

  it('retains ownership when PID persistence fails after spawn', async () => {
    const prepared = await prepare(['INLINE-POST-SPAWN']);
    const planned = createIntegratedLargeJob({ prepareId: prepared.prepareId, productCodes: ['INLINE-POST-SPAWN'] });
    const realWrite = fs.writeFileSync.bind(fs);
    const writeSpy = vi.spyOn(fs, 'writeFileSync').mockImplementation((file, data, options) => {
      if (String(file).includes(planned.largeJobId) && String(file).endsWith('.tmp') &&
          typeof data === 'string' && data.includes('"state": "RUNNING"') && data.includes('"pid":')) {
        throw new Error('injected post-spawn parent write failure');
      }
      return realWrite(file, data, options);
    });
    try {
      expect(() => startIntegratedLargeJob({ prepareId: prepared.prepareId,
        productCodes: ['INLINE-POST-SPAWN'], importConfirmed: true, confirmUpload: 'UPLOAD' }))
        .toThrow('injected post-spawn parent write failure');
    } finally {
      writeSpy.mockRestore();
    }
    expect(getLargeJob(planned.largeJobId)).toMatchObject({ state: 'STARTING', pid: null });
    expect(JSON.parse(fs.readFileSync(path.join(HOTSNET_LOCKS_ROOT, 'active.json'), 'utf8')))
      .toMatchObject({ runId: planned.largeJobId, pid: null });
    expect(startIntegratedLargeJob({ prepareId: prepared.prepareId,
      productCodes: ['INLINE-POST-SPAWN'], importConfirmed: true, confirmUpload: 'UPLOAD' }))
      .toMatchObject({ largeJobId: planned.largeJobId, state: 'STARTING', recoveredExisting: true });
    // The injected failure intentionally leaves a fail-closed lock. The fake
    // coordinator exits after its 10-second PID handshake; then retire only
    // this test fixture so later integration files can start their own jobs.
    await new Promise((resolve) => setTimeout(resolve, 11_000));
    const interrupted = readLargeJob(planned.largeJobId);
    expect(interrupted.state).toBe('STARTING');
    expect(getLargeJob(planned.largeJobId).items).toMatchObject([{ saveAttempted: false }]);
    interrupted.state = 'FAILED_BEFORE_WRITE';
    writeLargeJob(interrupted);
    fs.unlinkSync(path.join(HOTSNET_LOCKS_ROOT, 'active.json'));
  });
});
