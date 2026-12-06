import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { closeDb } from '@/lib/db';
import { resetTestDatabase } from '@/tests/helpers/db-reset';
import { createHotsnetExportFixture, fileSha256 } from '@/tests/helpers/hotsnet-export-fixture';
import { prepareExportUpload } from '@/lib/hotsnet-uploader/prepare';
import {
  getRun,
  readVerification,
  resumeRun,
  retryFailedRun,
  startDryRun,
  startUpload,
  stopRun,
  verifyExistingRun,
} from '@/lib/hotsnet-uploader/process-manager';

async function waitForRun(runId: string, states: string[], timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let snapshot = getRun(runId);
  while (!states.includes(String(snapshot.effectiveState)) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 40));
    snapshot = getRun(runId);
  }
  expect(states).toContain(String(snapshot.effectiveState));
  return snapshot;
}

async function waitForVerification(verificationId: string, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      return readVerification(verificationId);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
  }
  throw new Error(`只读验证超时：${verificationId}`);
}

function resultItems(snapshot: Record<string, unknown>) {
  return ((snapshot.results as { items?: Array<Record<string, unknown>> } | null)?.items ?? []);
}

describe('Hotsnet uploader process manager', () => {
  beforeEach(() => {
    closeDb();
    resetTestDatabase();
  });

  it('同一 prepare 复用 Dry Run，并支持安全停止和同 runId 恢复', async () => {
    const fixture = await createHotsnetExportFixture({ codes: ['FLOW001', 'FLOW002', 'FLOW003', 'FLOW004'] });
    const prepared = await prepareExportUpload(fixture.exportRunId);
    const first = startDryRun(prepared.prepareId);
    const duplicate = startDryRun(prepared.prepareId);
    expect(duplicate.runId).toBe(first.runId);

    stopRun(first.runId);
    await waitForRun(first.runId, ['STOPPED_SAFELY']);
    const resumed = resumeRun(first.runId);
    expect(resumed.runId).toBe(first.runId);
    const completed = await waitForRun(first.runId, ['COMPLETED']);
    expect(resultItems(completed).map((item) => item.status)).toEqual([
      'MATCHED', 'MATCHED', 'MATCHED', 'MATCHED',
    ]);
  });

  it('执行授权、10 件限制、成功去重、FAILED 重试、未验证锁批和只读复核均生效', async () => {
    const fixture = await createHotsnetExportFixture({
      codes: ['SAFE001', 'SAFE-PREFAIL', 'SAFE-UNVERIFIED', 'SAFE004'],
    });
    const artifactHashes = { ...fixture.hashes };
    const prepared = await prepareExportUpload(fixture.exportRunId);
    const dry = startDryRun(prepared.prepareId);
    const dryResult = await waitForRun(dry.runId, ['COMPLETED']);

    const dryResultsPath = `${String(dryResult.recordPath)}\\results.json`;
    const unmatchedDocument = JSON.parse(fs.readFileSync(dryResultsPath, 'utf8')) as {
      items: Array<{ productCode: string; status: string }>;
    };
    unmatchedDocument.items.find((item) => item.productCode === 'SAFE004')!.status = 'SKIPPED';
    fs.writeFileSync(dryResultsPath, `${JSON.stringify(unmatchedDocument, null, 2)}\n`, 'utf8');
    expect(() => startUpload({
      prepareId: prepared.prepareId,
      dryRunId: dry.runId,
      productCodes: ['SAFE004'],
      confirmUpload: 'UPLOAD',
      importConfirmed: true,
    })).toThrow('未通过 Dry Run MATCHED');
    unmatchedDocument.items.find((item) => item.productCode === 'SAFE004')!.status = 'MATCHED';
    fs.writeFileSync(dryResultsPath, `${JSON.stringify(unmatchedDocument, null, 2)}\n`, 'utf8');

    expect(() => startUpload({
      prepareId: prepared.prepareId,
      dryRunId: dry.runId,
      productCodes: ['SAFE001'],
      confirmUpload: '',
      importConfirmed: true,
    })).toThrow('UPLOAD');
    expect(() => startUpload({
      prepareId: prepared.prepareId,
      dryRunId: dry.runId,
      productCodes: ['SAFE001'],
      confirmUpload: 'UPLOAD',
      importConfirmed: false,
    })).toThrow('同一份 Live_Import.xlsx');
    expect(() => startUpload({
      prepareId: prepared.prepareId,
      dryRunId: dry.runId,
      productCodes: Array.from({ length: 11 }, (_, index) => `LIMIT${index}`),
      confirmUpload: 'UPLOAD',
      importConfirmed: true,
    })).toThrow('1-10');

    const success = startUpload({
      prepareId: prepared.prepareId,
      dryRunId: dry.runId,
      productCodes: ['SAFE001'],
      confirmUpload: 'UPLOAD',
      importConfirmed: true,
    });
    const successResult = await waitForRun(success.runId, ['COMPLETED']);
    expect(resultItems(successResult)[0]).toMatchObject({
      productCode: 'SAFE001', status: 'SUCCESS', saveAttempted: true, saveAttemptCount: 1,
    });
    expect(() => startUpload({
      prepareId: prepared.prepareId,
      dryRunId: dry.runId,
      productCodes: ['SAFE001'],
      confirmUpload: 'UPLOAD',
      importConfirmed: true,
    })).toThrow('禁止再次上传');

    const failed = startUpload({
      prepareId: prepared.prepareId,
      dryRunId: dry.runId,
      productCodes: ['SAFE-PREFAIL'],
      confirmUpload: 'UPLOAD',
      importConfirmed: true,
    });
    const failedResult = await waitForRun(failed.runId, ['COMPLETED_WITH_ATTENTION']);
    expect(resultItems(failedResult)[0]).toMatchObject({
      status: 'FAILED_MANUAL',
      saveAttempted: false,
      attempts: 1,
    });
    expect(() => retryFailedRun(failed.runId)).toThrow(/没有可安全重试|FAILED/);

    const uncertain = startUpload({
      prepareId: prepared.prepareId,
      dryRunId: dry.runId,
      productCodes: ['SAFE-UNVERIFIED', 'SAFE004'],
      confirmUpload: 'UPLOAD',
      importConfirmed: true,
    });
    const uncertainResult = await waitForRun(uncertain.runId, ['COMPLETED_WITH_ATTENTION']);
    expect(resultItems(uncertainResult)).toMatchObject([
      { productCode: 'SAFE-UNVERIFIED', status: 'SAVED_UNVERIFIED', saveAttempted: true, saveAttemptCount: 1 },
      { productCode: 'SAFE004', status: 'SUCCESS', saveAttempted: true },
    ]);
    expect(() => resumeRun(uncertain.runId)).toThrow('SAVED_UNVERIFIED');
    expect(() => retryFailedRun(uncertain.runId)).toThrow('SAVED_UNVERIFIED');
    expect(() => startUpload({
      prepareId: prepared.prepareId,
      dryRunId: dry.runId,
      productCodes: ['SAFE004'],
      confirmUpload: 'UPLOAD',
      importConfirmed: true,
    })).toThrow(/禁止再次上传|人工核对/);

    const verification = verifyExistingRun(success.runId);
    const verificationResult = await waitForVerification(verification.verificationId);
    expect(verificationResult).toMatchObject({
      state: 'COMPLETED',
      safety: { enteredEditPage: false, setInputFilesCalled: false, saveClicked: false, productionWrite: false },
    });
    expect(fs.existsSync(String(successResult.recordPath))).toBe(true);
    expect(fileSha256(fixture.excelPath)).toBe(artifactHashes.excel);
    expect(fileSha256(fixture.zipPath)).toBe(artifactHashes.zip);
    expect(fileSha256(fixture.summaryPath)).toBe(artifactHashes.summary);
  });

  it('全局运行锁拒绝第二个进程，子进程中断后保守显示 INTERRUPTED 并恢复原 runId', async () => {
    const firstFixture = await createHotsnetExportFixture({
      codes: Array.from({ length: 18 }, (_, index) => `LONG${String(index + 1).padStart(2, '0')}`),
    });
    const secondFixture = await createHotsnetExportFixture({ codes: ['LOCK002'] });
    const firstPrepared = await prepareExportUpload(firstFixture.exportRunId);
    const secondPrepared = await prepareExportUpload(secondFixture.exportRunId);
    const first = startDryRun(firstPrepared.prepareId);
    expect(() => startDryRun(secondPrepared.prepareId)).toThrow('已有活动的 Hotsnet 进程');

    const running = await waitForRun(first.runId, ['RUNNING', 'COMPLETED']);
    expect(running.processAlive || running.effectiveState === 'COMPLETED').toBe(true);
    const resultsFile = path.join(String(running.recordPath), 'results.json');
    const deadline = Date.now() + 5_000;
    while (!fs.existsSync(resultsFile) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(fs.existsSync(resultsFile)).toBe(true);
    if (running.processAlive && running.pid) {
      process.kill(Number(running.pid), 'SIGTERM');
      const interrupted = await waitForRun(first.runId, ['INTERRUPTED', 'COMPLETED']);
      expect(interrupted.runId).toBe(first.runId);
      if (interrupted.effectiveState === 'COMPLETED') {
        expect(resultItems(interrupted).every((item) => item.status === 'MATCHED')).toBe(true);
        return;
      }
    }
    const resumed = resumeRun(first.runId);
    expect(resumed.runId).toBe(first.runId);
    const completed = await waitForRun(first.runId, ['COMPLETED']);
    expect(resultItems(completed).every((item) => item.status === 'MATCHED')).toBe(true);
  });
});
