import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { closeDb } from '@/lib/db';
import { resetTestDatabase } from '@/tests/helpers/db-reset';
import { createHotsnetExportFixture } from '@/tests/helpers/hotsnet-export-fixture';
import { prepareExportUpload } from '@/lib/hotsnet-uploader/prepare';
import { getRun, startDryRun } from '@/lib/hotsnet-uploader/process-manager';
import {
  assertFrozenBatchPlan,
  planLargeJob,
  readLargeJob,
  updateLargeJob,
} from '@/lib/hotsnet-uploader/large-job-store';
import {
  getLargeJob,
  resumeLargeUploadJob,
  startLargeJob,
  stopLargeJob,
} from '@/lib/hotsnet-uploader/large-job-process';

const createdLargeJobs: string[] = [];

async function waitForRun(runId: string, states: string[], timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let snapshot = getRun(runId);
  while (!states.includes(String(snapshot.effectiveState)) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    snapshot = getRun(runId);
  }
  expect(states).toContain(String(snapshot.effectiveState));
  return snapshot;
}

async function waitForLargeJob(
  largeJobId: string,
  states: string[],
  predicate: (snapshot: Record<string, unknown>) => boolean = () => true,
  timeoutMs = 20_000,
) {
  const deadline = Date.now() + timeoutMs;
  let snapshot = getLargeJob(largeJobId);
  while (
    (!states.includes(String(snapshot.effectiveState)) || !predicate(snapshot)) &&
    Date.now() < deadline
  ) {
    await new Promise((resolve) => setTimeout(resolve, 30));
    snapshot = getLargeJob(largeJobId);
  }
  expect(states).toContain(String(snapshot.effectiveState));
  expect(predicate(snapshot)).toBe(true);
  return snapshot;
}

function items(snapshot: Record<string, unknown>) {
  return (snapshot.items as Array<Record<string, unknown>> | undefined) ?? [];
}

async function prepareMatched(codes: string[]) {
  const fixture = await createHotsnetExportFixture({ codes });
  const prepared = await prepareExportUpload(fixture.exportRunId);
  const dry = startDryRun(prepared.prepareId);
  await waitForRun(dry.runId, ['COMPLETED']);
  return { fixture, prepared, dry };
}

function createPlan(prepareId: string, dryRunId: string, productCodes: string[]) {
  const plan = planLargeJob({ prepareId, dryRunId, productCodes });
  createdLargeJobs.push(plan.largeJobId);
  return plan;
}

function authorize(largeJobId: string) {
  return startLargeJob({ largeJobId, confirmUpload: 'UPLOAD', importConfirmed: true });
}

describe('Hotsnet checkpointed large upload coordinator', () => {
  beforeEach(() => {
    closeDb();
    resetTestDatabase();
    process.env.HOTSNET_FAKE_ITEM_DELAY_MS = '15';
  });

  afterEach(async () => {
    for (const largeJobId of createdLargeJobs.splice(0)) {
      const snapshot = getLargeJob(largeJobId);
      if (snapshot.processAlive) {
        try {
          stopLargeJob(largeJobId);
          await waitForLargeJob(
            largeJobId,
            ['STOPPED', 'COMPLETED', 'COMPLETED_WITH_ATTENTION', 'NEEDS_ATTENTION', 'PAUSED', 'INTERRUPTED'],
            () => true,
            5_000,
          );
        } catch {
          // The isolated fake process may already have exited.
        }
      }
      const latest = getLargeJob(largeJobId);
      if (!['COMPLETED', 'FAILED_BEFORE_WRITE'].includes(String(latest.effectiveState))) {
        updateLargeJob(largeJobId, { state: 'FAILED_BEFORE_WRITE', pid: null }, 'TEST_FIXTURE_CLOSED');
      }
    }
  });

  it('30 件一次启动、3 个子批次串行 checkpoint 后 30/30 SUCCESS', async () => {
    const codes = Array.from({ length: 30 }, (_, index) => `BIG${String(index + 1).padStart(3, '0')}`);
    const { prepared, dry } = await prepareMatched(codes);
    const plan = createPlan(prepared.prepareId, dry.runId, codes);
    expect(plan.batchPlan.map((batch) => batch.itemCount)).toEqual([10, 10, 10]);
    expect(() => startLargeJob({ largeJobId: plan.largeJobId, confirmUpload: '', importConfirmed: true })).toThrow('UPLOAD');
    expect(() => startLargeJob({ largeJobId: plan.largeJobId, confirmUpload: 'UPLOAD', importConfirmed: false })).toThrow('同一份');
    authorize(plan.largeJobId);
    const completed = await waitForLargeJob(plan.largeJobId, ['COMPLETED']);
    expect(completed.successCount).toBe(30);
    expect(completed.completedCount).toBe(30);
    expect((completed.batches as Array<{ state: string; successCount: number }>).map((batch) => batch.state)).toEqual(['COMPLETED', 'COMPLETED', 'COMPLETED']);
    expect((completed.batches as Array<{ successCount: number }>).map((batch) => batch.successCount)).toEqual([10, 10, 10]);
    expect(items(completed).every((item) => item.saveAttemptCount === 1)).toBe(true);
  });

  it('历史 100 / 10 / 10 父任务 snapshot 可读、可验证并可恢复，不重写冻结限制', async () => {
    const codes = Array.from({ length: 30 }, (_, index) => `LEG${String(index + 1).padStart(3, '0')}`);
    const { prepared, dry } = await prepareMatched(codes);
    const plan = createPlan(prepared.prepareId, dry.runId, codes);
    const recordPath = path.dirname(String(plan.batchPlanPath));
    const largeJobPath = path.join(recordPath, 'large-job.json');
    const batchPlanPath = path.join(recordPath, 'batch-plan.json');
    const frozenPlan = JSON.parse(fs.readFileSync(batchPlanPath, 'utf8'));
    frozenPlan.maxItems = 100;
    frozenPlan.childBatchSize = 10;
    frozenPlan.maxChildBatches = 10;
    fs.writeFileSync(batchPlanPath, `${JSON.stringify(frozenPlan, null, 2)}\n`, 'utf8');
    const legacy = JSON.parse(fs.readFileSync(largeJobPath, 'utf8'));
    legacy.maxItems = 100;
    legacy.childBatchSize = 10;
    legacy.maxChildBatches = 10;
    legacy.batchPlanSha256 = crypto.createHash('sha256').update(fs.readFileSync(batchPlanPath)).digest('hex');
    legacy.state = 'STOPPED';
    legacy.pid = null;
    fs.writeFileSync(largeJobPath, `${JSON.stringify(legacy, null, 2)}\n`, 'utf8');
    const parentBeforeRead = fs.readFileSync(largeJobPath, 'utf8');
    const batchPlanBeforeResume = fs.readFileSync(batchPlanPath, 'utf8');
    assertFrozenBatchPlan(readLargeJob(plan.largeJobId));
    const view = getLargeJob(plan.largeJobId);
    expect(view).toMatchObject({ frozenMaxItems: 100, frozenMaxChildBatches: 10, frozenChildBatchSize: 10, childBatchCount: 3 });
    expect((view.batches as unknown[])).toHaveLength(3);
    expect(fs.readFileSync(largeJobPath, 'utf8')).toBe(parentBeforeRead);
    resumeLargeUploadJob(plan.largeJobId);
    const completed = await waitForLargeJob(plan.largeJobId, ['COMPLETED']);
    expect(completed).toMatchObject({ frozenMaxItems: 100, frozenMaxChildBatches: 10, frozenChildBatchSize: 10 });
    expect(fs.readFileSync(batchPlanPath, 'utf8')).toBe(batchPlanBeforeResume);
  });

  it('忽略客户端伪造 batch plan，由服务端按 10 件重新生成', async () => {
    const codes = Array.from({ length: 31 }, (_, index) => `SRV${String(index + 1).padStart(3, '0')}`);
    const { prepared, dry } = await prepareMatched(codes);
    const plan = planLargeJob({
      prepareId: prepared.prepareId,
      dryRunId: dry.runId,
      productCodes: codes,
      batchPlan: [{ productCodes: codes }],
    } as Parameters<typeof planLargeJob>[0] & { batchPlan: unknown });
    createdLargeJobs.push(plan.largeJobId);
    expect(plan.batchPlan.map((batch) => batch.itemCount)).toEqual([10, 10, 10, 1]);
  });

  it('152 件建立 16 个冻结子批次，最后一批 2 件且保持选择顺序', async () => {
    const codes = Array.from({ length: 152 }, (_, index) => `H152${String(index + 1).padStart(3, '0')}`);
    const { prepared, dry } = await prepareMatched(codes);
    const plan = createPlan(prepared.prepareId, dry.runId, codes);
    expect(plan.batchPlan.map((batch) => batch.itemCount)).toEqual([...Array(15).fill(10), 2]);
    expect(plan.batchPlan.flatMap((batch) => batch.productCodes)).toEqual(codes);
    expect(plan).toMatchObject({ totalItems: 152, childBatchCount: 16, maxItems: 200, childBatchSize: 10, maxChildBatches: 20 });
  });

  it('200 件建立冻结的 20 批计划，以一个 mock browser session 严格串行完成', async () => {
    const codes = Array.from({ length: 200 }, (_, index) => `H200${String(index + 1).padStart(3, '0')}`);
    const { prepared, dry } = await prepareMatched(codes);
    const planStartedAt = performance.now();
    const plan = createPlan(prepared.prepareId, dry.runId, codes);
    const planMs = performance.now() - planStartedAt;
    expect(planMs).toBeLessThan(5_000);
    expect(plan.batchPlan.map((batch) => batch.itemCount)).toEqual(Array(20).fill(10));
    expect(plan.batchPlan).toHaveLength(20);
    expect(plan).toMatchObject({ totalItems: 200, childBatchCount: 20, maxItems: 200, childBatchSize: 10, maxChildBatches: 20 });
    expect(plan.batchPlanPath && fs.existsSync(plan.batchPlanPath)).toBe(true);
    expect(plan.batchPlanSha256).toMatch(/^[a-f0-9]{64}$/);
    authorize(plan.largeJobId);
    const completed = await waitForLargeJob(plan.largeJobId, ['COMPLETED'], () => true, 60_000);
    expect(completed.successCount).toBe(200);
    expect(completed.completedCount).toBe(200);
    expect(items(completed).every((item) => item.saveAttemptCount === 1)).toBe(true);
    expect((completed.batches as Array<{ state: string }>).map((batch) => batch.state)).toEqual(Array(20).fill('COMPLETED'));
    expect((completed.browserCheckpoints as Array<{ pageCount: number }>)).toHaveLength(20);
    expect((completed.browserCheckpoints as Array<{ pageCount: number }>).every((checkpoint) => checkpoint.pageCount === 1)).toBe(true);
    expect(completed.fakeSession).toMatchObject({ sessionCount: 1, maxConcurrentItems: 1, maxActivePages: 1 });
    expect((completed.metrics as { runtimeBytes: number }).runtimeBytes).toBeGreaterThan(0);
    for (const batch of plan.batchPlan) {
      expect(fs.existsSync(path.join(String(batch.recordPath), 'results.json'))).toBe(true);
    }
    const readStartedAt = performance.now();
    const reread = getLargeJob(plan.largeJobId);
    expect(performance.now() - readStartedAt).toBeLessThan(2_000);
    expect(reread.successCount).toBe(200);
    const summaryStartedAt = performance.now();
    JSON.parse(fs.readFileSync(path.join(String(reread.recordPath), 'summary.json'), 'utf8'));
    expect(performance.now() - summaryStartedAt).toBeLessThan(500);
  });

  it('200 件冻结 batch-plan.json 被篡改后拒绝启动', async () => {
    const codes = Array.from({ length: 200 }, (_, index) => `T200${String(index + 1).padStart(3, '0')}`);
    const { prepared, dry } = await prepareMatched(codes);
    const plan = createPlan(prepared.prepareId, dry.runId, codes);
    fs.appendFileSync(String(plan.batchPlanPath), ' ');
    expect(() => authorize(plan.largeJobId)).toThrow('batch-plan.json 已改变');
  });

  it('100 件混合：96 SUCCESS + 2 FAILED_MANUAL + 2 SAVED_UNVERIFIED → COMPLETED_WITH_ATTENTION', async () => {
    const codes = Array.from({ length: 100 }, (_, index) => {
      if (index === 19) return 'MIX-PREFAIL-020';
      if (index === 44) return 'MIX-UNVERIFIED-045';
      if (index === 69) return 'MIX-PREFAIL-070';
      if (index === 89) return 'MIX-UNVERIFIED-090';
      return `MIX${String(index + 1).padStart(3, '0')}`;
    });
    const { prepared, dry } = await prepareMatched(codes);
    const plan = createPlan(prepared.prepareId, dry.runId, codes);
    authorize(plan.largeJobId);
    const finished = await waitForLargeJob(plan.largeJobId, ['COMPLETED_WITH_ATTENTION'], () => true, 60_000);
    expect(finished.completedCount).toBe(100);
    expect(finished.successCount).toBe(96);
    expect(finished.failedCount).toBe(2);
    expect(finished.savedUnverifiedCount).toBe(2);
    expect(finished.manualAttentionCount).toBe(4);
    expect(items(finished)[20]).toMatchObject({ status: 'SUCCESS' });
    expect(items(finished)[45]).toMatchObject({ status: 'SUCCESS' });
    expect(items(finished)[70]).toMatchObject({ status: 'SUCCESS' });
    expect(items(finished)[90]).toMatchObject({ status: 'SUCCESS' });
    const attentionJson = JSON.parse(fs.readFileSync(String(finished.manualAttentionJsonPath), 'utf8')) as {
      items: Array<{ productCode: string; status: string; recommendedManualAction: string }>;
    };
    expect(attentionJson.items).toHaveLength(4);
    expect(attentionJson.items.every((item) => item.status !== 'SUCCESS')).toBe(true);
    expect(
      attentionJson.items
        .filter((item) => item.status === 'FAILED_MANUAL')
        .every((item) => item.recommendedManualAction.includes('手动上传')),
    ).toBe(true);
    expect(
      attentionJson.items
        .filter((item) => item.status === 'SAVED_UNVERIFIED')
        .every((item) => item.recommendedManualAction.includes('检查 Hotsnet')),
    ).toBe(true);
  });

  it('第 12 件 SAVED_UNVERIFIED 后继续后续商品，最终 COMPLETED_WITH_ATTENTION', async () => {
    const codes = Array.from({ length: 100 }, (_, index) => index === 11 ? 'BIG-UNVERIFIED-012' : `UNC${String(index + 1).padStart(3, '0')}`);
    const { prepared, dry } = await prepareMatched(codes);
    const plan = createPlan(prepared.prepareId, dry.runId, codes);
    expect(plan.itemFailurePolicy).toBe('best-effort-continue');
    authorize(plan.largeJobId);
    const finished = await waitForLargeJob(plan.largeJobId, ['COMPLETED_WITH_ATTENTION'], () => true, 45_000);
    expect(finished.completedCount).toBe(100);
    expect(items(finished)[11]).toMatchObject({ status: 'SAVED_UNVERIFIED', saveAttempted: true, saveAttemptCount: 1 });
    expect(items(finished)[12]).toMatchObject({ status: 'SUCCESS' });
    expect(finished.successCount).toBe(99);
    expect(finished.savedUnverifiedCount).toBe(1);
    expect(finished.manualAttentionCount).toBe(1);
    expect(fs.existsSync(String(finished.manualAttentionCsvPath))).toBe(true);
  });

  it('第 8 件登录失效暂停，重新登录动作从安全 checkpoint 继续', async () => {
    const codes = Array.from({ length: 21 }, (_, index) => index === 7 ? 'BIG-AUTH-008' : `LGN${String(index + 1).padStart(3, '0')}`);
    const { prepared, dry } = await prepareMatched(codes);
    const plan = createPlan(prepared.prepareId, dry.runId, codes);
    authorize(plan.largeJobId);
    const waiting = await waitForLargeJob(plan.largeJobId, ['WAITING_FOR_LOGIN'], (snapshot) => snapshot.processAlive === false);
    expect(items(waiting).slice(0, 7).every((item) => item.status === 'SUCCESS')).toBe(true);
    expect(items(waiting)[7]).toMatchObject({ status: 'PENDING', saveAttempted: false });
    resumeLargeUploadJob(plan.largeJobId);
    const completed = await waitForLargeJob(plan.largeJobId, ['COMPLETED']);
    expect(completed.successCount).toBe(21);
    expect(items(completed)[7]).toMatchObject({ status: 'SUCCESS', saveAttemptCount: 1 });
  });

  it('第 5 件保存后进程崩溃后可继续其余商品，崩溃件转为 SAVED_UNVERIFIED 且不重试', async () => {
    const codes = Array.from({ length: 12 }, (_, index) => index === 4 ? 'BIG-CRASH-SAVED-005' : `CRS${String(index + 1).padStart(3, '0')}`);
    const { prepared, dry } = await prepareMatched(codes);
    const plan = createPlan(prepared.prepareId, dry.runId, codes);
    authorize(plan.largeJobId);
    const interrupted = await waitForLargeJob(plan.largeJobId, ['INTERRUPTED', 'NEEDS_ATTENTION'], () => true, 20_000);
    expect(items(interrupted)[4].saveAttempted).toBe(true);
    expect(items(interrupted)[5]).toMatchObject({ status: 'PENDING', saveAttempted: false });
    resumeLargeUploadJob(plan.largeJobId);
    const finished = await waitForLargeJob(plan.largeJobId, ['COMPLETED_WITH_ATTENTION'], () => true, 30_000);
    expect(finished.completedCount).toBe(12);
    expect(['SAVED_UNVERIFIED', 'UPLOADING']).toContain(items(finished)[4].status);
    expect(items(finished)[5]).toMatchObject({ status: 'SUCCESS' });
  });

  it('保存前 FAILED_MANUAL 后继续后续商品，最终 COMPLETED_WITH_ATTENTION', async () => {
    const codes = Array.from({ length: 12 }, (_, index) => index === 4 ? 'BIG-PREFAIL-005' : `PFL${String(index + 1).padStart(3, '0')}`);
    const { prepared, dry } = await prepareMatched(codes);
    const plan = createPlan(prepared.prepareId, dry.runId, codes);
    authorize(plan.largeJobId);
    const finished = await waitForLargeJob(plan.largeJobId, ['COMPLETED_WITH_ATTENTION'], () => true, 30_000);
    expect(items(finished)[4]).toMatchObject({ status: 'FAILED_MANUAL', saveAttempted: false });
    expect(items(finished)[5]).toMatchObject({ status: 'SUCCESS' });
    expect(finished.successCount).toBe(11);
    expect(finished.failedCount).toBe(1);
  });

  it('落盘状态仍为 RUNNING 但 PID 已消失时标记 INTERRUPTED', async () => {
    const { prepared, dry } = await prepareMatched(['STALE-PID-001']);
    const plan = createPlan(prepared.prepareId, dry.runId, ['STALE-PID-001']);
    updateLargeJob(plan.largeJobId, { state: 'RUNNING', pid: 2_147_483_647 }, 'TEST_STALE_PID');
    const interrupted = getLargeJob(plan.largeJobId);
    expect(interrupted).toMatchObject({ effectiveState: 'INTERRUPTED', processAlive: false });
    expect(items(interrupted)[0]).toMatchObject({ status: 'PENDING', saveAttempted: false });
  });

  it('第 17 件附近请求安全停止，保留证据并可继续未完成项目', async () => {
    process.env.HOTSNET_FAKE_ITEM_DELAY_MS = '35';
    const codes = Array.from({ length: 30 }, (_, index) => `STP${String(index + 1).padStart(3, '0')}`);
    const { prepared, dry } = await prepareMatched(codes);
    const plan = createPlan(prepared.prepareId, dry.runId, codes);
    authorize(plan.largeJobId);
    await waitForLargeJob(plan.largeJobId, ['RUNNING'], (snapshot) => Number(snapshot.completedCount) >= 16);
    stopLargeJob(plan.largeJobId);
    const stopped = await waitForLargeJob(plan.largeJobId, ['STOPPED']);
    expect(Number(stopped.successCount)).toBeGreaterThanOrEqual(16);
    expect(items(stopped).filter((item) => item.status === 'SUCCESS').every((item) => item.saveAttemptCount === 1)).toBe(true);
    resumeLargeUploadJob(plan.largeJobId);
    const completed = await waitForLargeJob(plan.largeJobId, ['COMPLETED']);
    expect(completed.successCount).toBe(30);
    expect(items(completed).every((item) => item.saveAttemptCount === 1)).toBe(true);
  });

  it('活动父任务锁拒绝启动第二个父任务', async () => {
    process.env.HOTSNET_FAKE_ITEM_DELAY_MS = '120';
    const first = await prepareMatched(Array.from({ length: 11 }, (_, index) => `LK1${String(index + 1).padStart(3, '0')}`));
    const second = await prepareMatched(['LOCK-SECOND']);
    const firstPlan = createPlan(first.prepared.prepareId, first.dry.runId, first.prepared.items.map((item) => item.productCode));
    const secondPlan = createPlan(second.prepared.prepareId, second.dry.runId, ['LOCK-SECOND']);
    authorize(firstPlan.largeJobId);
    await waitForLargeJob(firstPlan.largeJobId, ['RUNNING']);
    expect(() => authorize(secondPlan.largeJobId)).toThrow(/已有未结束|已有活动/);
  });

  it('100 件在第 38 件登录失效，Batch 4 等待登录并安全恢复', async () => {
    const codes = Array.from({ length: 100 }, (_, index) => index === 37 ? 'H100-AUTH-038' : `A38${String(index + 1).padStart(3, '0')}`);
    const { prepared, dry } = await prepareMatched(codes);
    const plan = createPlan(prepared.prepareId, dry.runId, codes);
    authorize(plan.largeJobId);
    const waiting = await waitForLargeJob(plan.largeJobId, ['WAITING_FOR_LOGIN'], (snapshot) => snapshot.processAlive === false, 30_000);
    expect(waiting.currentChildBatch).toBe(4);
    expect(items(waiting)[37]).toMatchObject({ status: 'PENDING', saveAttempted: false });
    expect(items(waiting).slice(38).every((item) => item.status === 'PENDING')).toBe(true);
    resumeLargeUploadJob(plan.largeJobId);
    const completed = await waitForLargeJob(plan.largeJobId, ['COMPLETED'], () => true, 45_000);
    expect(completed.successCount).toBe(100);
    expect((completed.metrics as { loginWaitCount: number }).loginWaitCount).toBeGreaterThanOrEqual(1);
  });

  it('100 件在第 55 件保存后崩溃，恢复后跳过该件并完成其余', async () => {
    const codes = Array.from({ length: 100 }, (_, index) => index === 54 ? 'H100-CRASH-SAVED-055' : `C55${String(index + 1).padStart(3, '0')}`);
    const { prepared, dry } = await prepareMatched(codes);
    const plan = createPlan(prepared.prepareId, dry.runId, codes);
    authorize(plan.largeJobId);
    const interrupted = await waitForLargeJob(plan.largeJobId, ['INTERRUPTED', 'NEEDS_ATTENTION'], () => true, 30_000);
    expect(items(interrupted)[54].saveAttempted).toBe(true);
    resumeLargeUploadJob(plan.largeJobId);
    const finished = await waitForLargeJob(plan.largeJobId, ['COMPLETED_WITH_ATTENTION'], () => true, 60_000);
    expect(finished.completedCount).toBe(100);
    expect(finished.successCount).toBe(99);
  });

  it('100 件在第 67 件附近安全停止，恢复后每件仍只保存一次', async () => {
    process.env.HOTSNET_FAKE_ITEM_DELAY_MS = '25';
    const codes = Array.from({ length: 100 }, (_, index) => `S67${String(index + 1).padStart(3, '0')}`);
    const { prepared, dry } = await prepareMatched(codes);
    const plan = createPlan(prepared.prepareId, dry.runId, codes);
    authorize(plan.largeJobId);
    await waitForLargeJob(plan.largeJobId, ['RUNNING'], (snapshot) => Number(snapshot.completedCount) >= 66, 30_000);
    stopLargeJob(plan.largeJobId);
    const stopped = await waitForLargeJob(plan.largeJobId, ['STOPPED'], () => true, 15_000);
    expect(Number(stopped.successCount)).toBeGreaterThanOrEqual(66);
    resumeLargeUploadJob(plan.largeJobId);
    const completed = await waitForLargeJob(plan.largeJobId, ['COMPLETED'], () => true, 45_000);
    expect(completed.successCount).toBe(100);
    expect(items(completed).every((item) => item.saveAttemptCount === 1)).toBe(true);
  });

  it('第 81 件 CDN 延迟有限重试后继续，且不重复保存', async () => {
    const codes = Array.from({ length: 100 }, (_, index) => index === 80 ? 'H100-CDN-DELAY-081' : `D81${String(index + 1).padStart(3, '0')}`);
    const { prepared, dry } = await prepareMatched(codes);
    const plan = createPlan(prepared.prepareId, dry.runId, codes);
    authorize(plan.largeJobId);
    const completed = await waitForLargeJob(plan.largeJobId, ['COMPLETED'], () => true, 45_000);
    expect(items(completed)[80]).toMatchObject({ status: 'SUCCESS', saveAttemptCount: 1, cdnVerificationAttempts: 3 });
    expect((completed.metrics as { totalCdnRetries: number }).totalCdnRetries).toBeGreaterThanOrEqual(2);
  });

  it('第 92 件搜索不唯一后继续后续商品，最终 COMPLETED', async () => {
    const codes = Array.from({ length: 100 }, (_, index) => index === 91 ? 'H100-AMBIGUOUS-092' : `M92${String(index + 1).padStart(3, '0')}`);
    const { prepared, dry } = await prepareMatched(codes);
    const plan = createPlan(prepared.prepareId, dry.runId, codes);
    authorize(plan.largeJobId);
    const finished = await waitForLargeJob(plan.largeJobId, ['COMPLETED'], () => true, 60_000);
    expect(finished.completedCount).toBe(100);
    expect(items(finished)[91]).toMatchObject({ status: 'SKIPPED', saveAttempted: false });
    expect(items(finished)[92]).toMatchObject({ status: 'SUCCESS' });
    expect(finished.successCount).toBe(99);
    expect(finished.skippedCount).toBe(1);
  });
});
