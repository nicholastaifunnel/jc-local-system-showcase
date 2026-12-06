import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { closeDb } from '@/lib/db';
import { HOTSNET_RUNS_ROOT } from '@/lib/hotsnet-uploader/paths';
import { prepareExportUpload } from '@/lib/hotsnet-uploader/prepare';
import { planLargeJob } from '@/lib/hotsnet-uploader/large-job-store';
import { getRun, startDryRun } from '@/lib/hotsnet-uploader/process-manager';
import { createHotsnetExportFixture } from '@/tests/helpers/hotsnet-export-fixture';
import { resetTestDatabase } from '@/tests/helpers/db-reset';

async function waitForCompleted(runId: string, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let run = getRun(runId);
  while (run.effectiveState !== 'COMPLETED' && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    run = getRun(runId);
  }
  expect(run.effectiveState).toBe('COMPLETED');
  return run;
}

function resultItems(run: Record<string, unknown>) {
  const results = run.results as { items?: Array<{ productCode: string; status: string }> } | undefined;
  return results?.items ?? [];
}

function codes(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}${String(index + 1).padStart(3, '0')}`);
}

describe('Hotsnet deferred missing-image policy', () => {
  beforeEach(() => {
    closeDb();
    resetTestDatabase();
    process.env.HOTSNET_FAKE_ITEM_DELAY_MS = '2';
  });

  it('100 件中 99 READY + 1 MISSING_IMAGE：Dry Run 和上传计划只含 99 件', async () => {
    const productCodes = codes('M99', 100);
    const missingCode = productCodes.at(-1)!;
    const fixture = await createHotsnetExportFixture({ codes: productCodes, missingCodes: [missingCode] });
    const prepared = await prepareExportUpload(fixture.exportRunId);

    expect(prepared.preflight).toMatchObject({
      totalItems: 100,
      readyItems: 99,
      missingImageItems: 1,
      blockedItems: 0,
    });
    expect(prepared.items.find((item) => item.productCode === missingCode)).toMatchObject({
      status: 'DEFERRED_MISSING_IMAGE',
      preflightStatus: 'MISSING_IMAGE',
    });

    const dry = startDryRun(prepared.prepareId);
    const completed = await waitForCompleted(dry.runId);
    expect(dry.selectedProductCodes).toEqual(productCodes.slice(0, 99));
    expect(resultItems(completed)).toHaveLength(99);
    expect(resultItems(completed).every((item) => item.status === 'MATCHED')).toBe(true);
    expect(resultItems(completed).some((item) => item.productCode === missingCode)).toBe(false);

    const plan = planLargeJob({
      prepareId: prepared.prepareId,
      dryRunId: dry.runId,
      productCodes: productCodes.slice(0, 99),
    });
    expect(plan.totalItems).toBe(99);
    expect(plan.batchPlan.map((batch) => batch.itemCount)).toEqual([10, 10, 10, 10, 10, 10, 10, 10, 10, 9]);
    expect(plan.batchPlan.flatMap((batch) => batch.productCodes)).not.toContain(missingCode);
    expect(plan.deferredMissingImages).toEqual([
      expect.objectContaining({ productCode: missingCode, productName: `Fixture ${missingCode}` }),
    ]);
    for (const batch of plan.batchPlan) {
      expect(fs.readFileSync(batch.manifestPath, 'utf8')).not.toContain(missingCode);
    }

    expect(() => planLargeJob({
      prepareId: prepared.prepareId,
      dryRunId: dry.runId,
      productCodes: [missingCode],
    })).toThrow('不是当前 prepareId 的 READY 商品');
  });

  it('100 件中 90 READY + 10 MISSING_IMAGE：建立 9 个 READY 子批次', async () => {
    const productCodes = codes('M90', 100);
    const missingCodes = productCodes.slice(90);
    const fixture = await createHotsnetExportFixture({ codes: productCodes, missingCodes });
    const prepared = await prepareExportUpload(fixture.exportRunId);
    expect(prepared.preflight).toMatchObject({ readyItems: 90, missingImageItems: 10, blockedItems: 0 });
    const dry = startDryRun(prepared.prepareId);
    await waitForCompleted(dry.runId);
    const plan = planLargeJob({
      prepareId: prepared.prepareId,
      dryRunId: dry.runId,
      productCodes: productCodes.slice(0, 90),
    });
    expect(plan.batchPlan).toHaveLength(9);
    expect(plan.batchPlan.every((batch) => batch.itemCount === 10)).toBe(true);
    expect(plan.batchPlan.flatMap((batch) => batch.productCodes).some((code) => missingCodes.includes(code))).toBe(false);
  });

  it('唯一商品缺图时显示为延后且服务端拒绝启动', async () => {
    const fixture = await createHotsnetExportFixture({ codes: ['ONLY-MISSING'], missingCodes: ['ONLY-MISSING'] });
    const prepared = await prepareExportUpload(fixture.exportRunId);
    expect(prepared.preflight).toMatchObject({ readyItems: 0, missingImageItems: 1, blockedItems: 0 });
    expect(() => startDryRun(prepared.prepareId)).toThrow('没有可处理商品');
  });

  it('99 READY + 1 重复编号仍整体阻断', async () => {
    const productCodes = codes('D99', 99);
    productCodes.push(productCodes[0]);
    const fixture = await createHotsnetExportFixture({ codes: productCodes });
    await expect(prepareExportUpload(fixture.exportRunId)).rejects.toThrow('重复商品编号');
  });

  it('99 READY + 1 多候选仍整体阻断', async () => {
    const productCodes = codes('A99', 100);
    const blockedCode = productCodes.at(-1)!;
    const fixture = await createHotsnetExportFixture({ codes: productCodes, multipleCodes: [blockedCode] });
    const prepared = await prepareExportUpload(fixture.exportRunId);
    expect(prepared.preflight).toMatchObject({ readyItems: 99, missingImageItems: 0, blockedItems: 1 });
    expect(() => startDryRun(prepared.prepareId)).toThrow('存在 BLOCKED');
  });

  it('后续新 Export 跨运行跳过旧 SUCCESS，只处理补图后变成 READY 的商品', async () => {
    const productCodes = codes('LATER', 100);
    const supplementedCode = productCodes.at(-1)!;
    const firstFixture = await createHotsnetExportFixture({ codes: productCodes, missingCodes: [supplementedCode] });
    const firstPrepared = await prepareExportUpload(firstFixture.exportRunId);
    const firstDry = startDryRun(firstPrepared.prepareId);
    await waitForCompleted(firstDry.runId);

    const priorRunId = `run-cross-success-${Date.now()}`;
    const priorDirectory = path.join(HOTSNET_RUNS_ROOT, priorRunId);
    fs.mkdirSync(priorDirectory, { recursive: true });
    fs.writeFileSync(path.join(priorDirectory, 'integration.json'), JSON.stringify({
      schemaVersion: 1,
      runId: priorRunId,
      prepareId: firstPrepared.prepareId,
      mode: 'upload',
      state: 'COMPLETED',
      selectedProductCodes: productCodes.slice(0, 99),
    }));
    fs.writeFileSync(path.join(priorDirectory, 'results.json'), JSON.stringify({
      state: 'COMPLETED',
      items: productCodes.slice(0, 99).map((productCode) => ({
        productCode,
        status: 'SUCCESS',
        saveAttempted: true,
      })),
    }));

    const secondFixture = await createHotsnetExportFixture({ codes: productCodes });
    const secondPrepared = await prepareExportUpload(secondFixture.exportRunId);
    expect(secondPrepared.preflight).toMatchObject({ readyItems: 100, missingImageItems: 0, blockedItems: 0 });
    const secondDry = startDryRun(secondPrepared.prepareId);
    expect(secondDry.selectedProductCodes).toEqual([supplementedCode]);
    const completed = await waitForCompleted(secondDry.runId);
    expect(resultItems(completed)).toEqual([
      expect.objectContaining({ productCode: supplementedCode, status: 'MATCHED' }),
    ]);
  });
});
