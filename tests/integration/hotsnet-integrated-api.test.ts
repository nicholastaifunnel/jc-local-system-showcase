import { beforeEach, describe, expect, it } from 'vitest';
import { closeDb } from '@/lib/db';
import { resetTestDatabase } from '@/tests/helpers/db-reset';
import { createHotsnetExportFixture } from '@/tests/helpers/hotsnet-export-fixture';
import { getLargeJob } from '@/lib/hotsnet-uploader/large-job-process';
import { POST as postPrepare } from '@/app/api/hotsnet-uploader/prepare/route';
import { GET as getPrepare } from '@/app/api/hotsnet-uploader/prepares/[prepareId]/route';
import { POST as postIntegratedStart } from '@/app/api/hotsnet-uploader/large-jobs/review-upload/start/route';

function request(body: Record<string, unknown>) {
  return new Request('http://localhost/api/hotsnet-uploader/large-jobs/review-upload/start', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

async function waitForState(id: string, state: string) {
  const deadline = Date.now() + 15_000;
  let job = getLargeJob(id);
  while (job.state !== state && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    job = getLargeJob(id);
  }
  expect(job.state).toBe(state);
}

describe('integrated Hotsnet start API', () => {
  beforeEach(() => {
    closeDb();
    resetTestDatabase();
    process.env.HOTSNET_FAKE_ITEM_DELAY_MS = '10';
  });

  it('prepares safe selection hints and starts once without a Dry Run', async () => {
    const fixture = await createHotsnetExportFixture({ codes: ['API-INLINE-001', 'API-INLINE-002'] });
    const prepareResponse = await postPrepare(new Request('http://localhost/api/hotsnet-uploader/prepare', {
      method: 'POST', body: JSON.stringify({ exportRunId: fixture.exportRunId }),
    }));
    expect(prepareResponse.status).toBe(201);
    const prepared = await prepareResponse.json();
    expect(prepared.eligibleProductCodes).toEqual(['API-INLINE-001', 'API-INLINE-002']);
    const body = { prepareId: prepared.prepareId, productCodes: prepared.eligibleProductCodes,
      importConfirmed: true, confirmUpload: 'UPLOAD' };
    expect((await postIntegratedStart(request({ ...body, importConfirmed: false }))).status).toBe(400);
    expect((await postIntegratedStart(request({ ...body, confirmUpload: '' }))).status).toBe(400);
    const first = await postIntegratedStart(request(body));
    expect(first.status).toBe(202);
    const firstJob = await first.json();
    expect(firstJob).toMatchObject({ schemaVersion: 3, validationMode: 'inline-exact-match',
      prepareId: prepared.prepareId, recoveredExisting: false });
    expect(firstJob.dryRunId).toBeUndefined();
    const second = await postIntegratedStart(request(body));
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ largeJobId: firstJob.largeJobId, recoveredExisting: true });
    await waitForState(firstJob.largeJobId, 'COMPLETED');
    expect(getLargeJob(firstJob.largeJobId).successCount).toBe(2);
    const restored = await getPrepare(new Request('http://localhost'), { params: Promise.resolve({ prepareId: prepared.prepareId }) });
    expect(restored.status).toBe(200);
    expect((await restored.json()).successfulProductCodesForPrepare).toEqual(['API-INLINE-001', 'API-INLINE-002']);
  });

  it('excludes saved-unverified history from Prepare selection hints', async () => {
    const fixture = await createHotsnetExportFixture({ codes: ['API-UNVERIFIED', 'API-SAFE'] });
    const prepareResponse = await postPrepare(new Request('http://localhost', {
      method: 'POST', body: JSON.stringify({ exportRunId: fixture.exportRunId }),
    }));
    const prepared = await prepareResponse.json();
    const started = await postIntegratedStart(request({ prepareId: prepared.prepareId,
      productCodes: ['API-UNVERIFIED'], importConfirmed: true, confirmUpload: 'UPLOAD' }));
    const job = await started.json();
    await waitForState(job.largeJobId, 'COMPLETED_WITH_ATTENTION');
    const response = await getPrepare(new Request('http://localhost'), { params: Promise.resolve({ prepareId: prepared.prepareId }) });
    const selection = await response.json();
    expect(selection.blockedProductCodesForPrepare).toContain('API-UNVERIFIED');
    expect(selection.eligibleProductCodes).toEqual(['API-SAFE']);
    expect((await postIntegratedStart(request({ prepareId: prepared.prepareId,
      productCodes: ['API-UNVERIFIED', 'API-SAFE'], importConfirmed: true, confirmUpload: 'UPLOAD' }))).status).toBe(409);
    expect((await postIntegratedStart(request({ prepareId: prepared.prepareId,
      productCodes: ['API-UNVERIFIED'], importConfirmed: true, confirmUpload: 'UPLOAD' }))).status).toBe(200);
  });
});
