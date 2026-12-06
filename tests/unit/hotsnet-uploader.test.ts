import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { closeDb, getDb } from '@/lib/db';
import { resetTestDatabase } from '@/tests/helpers/db-reset';
import { assertExportRunId, assertSafeId } from '@/lib/hotsnet-uploader/ids';
import { HOTSNET_PREPARED_ROOT, isWithin, resolveWithin } from '@/lib/hotsnet-uploader/paths';
import { prepareExportUpload, readPrepare } from '@/lib/hotsnet-uploader/prepare';
import { createHotsnetExportFixture, fileSha256 } from '@/tests/helpers/hotsnet-export-fixture';

describe('Hotsnet uploader prepare', () => {
  beforeEach(() => {
    closeDb();
    resetTestDatabase();
  });

  it('从同一 Export snapshot、Excel 和 ZIP 建立精确 Manifest，且不修改 artifact', async () => {
    const fixture = await createHotsnetExportFixture({ codes: ['HX001', 'HX002'] });
    const before = { ...fixture.hashes };
    const beforeRunCount = Number((getDb().prepare('SELECT COUNT(*) AS count FROM export_runs').get() as { count: number }).count);
    const prepared = await prepareExportUpload(fixture.exportRunId);
    expect(prepared.state).toBe('READY');
    expect(prepared.preflight).toMatchObject({
      total: 2,
      uploadable: 2,
      missingImage: 0,
      totalItems: 2,
      readyItems: 2,
      missingImageItems: 0,
      blockedItems: 0,
      duplicateProductCode: 0,
      multipleImages: 0,
      invalidFormat: 0,
    });
    expect(prepared.items.map((item) => item.productCode)).toEqual(['HX001', 'HX002']);
    expect(prepared.items.every((item) => item.exportRunId === fixture.exportRunId)).toBe(true);
    expect(prepared.items.every((item) => item.sourceImageEntry.startsWith('images/'))).toBe(true);
    expect(isWithin(HOTSNET_PREPARED_ROOT, prepared.manifestPath)).toBe(true);
    expect(fileSha256(fixture.excelPath)).toBe(before.excel);
    expect(fileSha256(fixture.zipPath)).toBe(before.zip);
    expect(fileSha256(fixture.summaryPath)).toBe(before.summary);
    const afterRunCount = Number((getDb().prepare('SELECT COUNT(*) AS count FROM export_runs').get() as { count: number }).count);
    expect(afterRunCount).toBe(beforeRunCount);
  });

  it('识别缺图、多候选和不支持格式', async () => {
    const fixture = await createHotsnetExportFixture({
      codes: ['MISSING1', 'MULTI1', 'GIF001'],
      missingCodes: ['MISSING1'],
      multipleCodes: ['MULTI1'],
      unsupportedCodes: ['GIF001'],
    });
    const prepared = await prepareExportUpload(fixture.exportRunId);
    expect(prepared.preflight.total).toBe(3);
    expect(prepared.preflight.uploadable).toBe(0);
    expect(prepared.preflight.missingImage).toBe(1);
    expect(prepared.preflight.multipleImages).toBe(1);
    expect(prepared.preflight.invalidFormat).toBe(1);
    expect(prepared.preflight).toMatchObject({
      totalItems: 3,
      readyItems: 0,
      missingImageItems: 1,
      blockedItems: 2,
    });
    expect(prepared.items.find((item) => item.productCode === 'MISSING1')).toMatchObject({
      status: 'DEFERRED_MISSING_IMAGE',
      preflightStatus: 'MISSING_IMAGE',
      productName: 'Fixture MISSING1',
    });
    expect(prepared.items.filter((item) => item.preflightStatus === 'BLOCKED')).toHaveLength(2);
  });

  it('识别重复商品编号', async () => {
    const fixture = await createHotsnetExportFixture({ codes: ['DUP001', 'DUP001'] });
    await expect(prepareExportUpload(fixture.exportRunId)).rejects.toThrow('重复商品编号');
  });

  it('Excel 编号与 snapshot 不一致时停止', async () => {
    const fixture = await createHotsnetExportFixture({ codes: ['EX001'], excelCodes: ['OTHER001'] });
    await expect(prepareExportUpload(fixture.exportRunId)).rejects.toThrow('商品编号或顺序不一致');
  });

  it('拒绝 ZIP path traversal', async () => {
    const fixture = await createHotsnetExportFixture({ codes: ['ZIP001'], includeTraversal: true });
    await expect(prepareExportUpload(fixture.exportRunId)).rejects.toThrow('不安全路径');
    expect(fs.existsSync(path.join(HOTSNET_PREPARED_ROOT, 'escape.jpg'))).toBe(false);
  });

  it('拒绝非法 exportRunId、prepareId 和目录外读取', () => {
    expect(() => assertExportRunId('../1')).toThrow('exportRunId');
    expect(() => assertSafeId('../outside', 'runId')).toThrow('runId');
    expect(() => readPrepare('../outside')).toThrow('prepareId');
    expect(() => resolveWithin(HOTSNET_PREPARED_ROOT, '..', 'outside.txt')).toThrow('超出允许目录');
  });
});
