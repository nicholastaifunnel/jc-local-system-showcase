import fs from 'fs';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';
import {
  CHILD_BATCH_MAX_ITEMS,
  LARGE_JOB_MAX_ITEMS,
  LARGE_JOB_MAX_CHILD_BATCHES,
  largeJobPath,
  largeJobSummaryPath,
  splitIntoChildBatches,
  validateLargeJobCandidates,
  writeLargeJob,
  type SelectionCandidate,
} from '@/lib/hotsnet-uploader/large-job-store';
import type { LargeJobDocument } from '@/lib/hotsnet-uploader/types';

function candidates(count: number, patch: Partial<SelectionCandidate> = {}): SelectionCandidate[] {
  return Array.from({ length: count }, (_, index) => ({
    productCode: `LARGE${String(index + 1).padStart(3, '0')}`,
    prepareId: 'prepare-test-001',
    exportRunId: 101,
    dryRunStatus: 'MATCHED',
    ...patch,
  }));
}

function largeJobDocument(largeJobId: string, state: LargeJobDocument['state'] = 'PREPARED'): LargeJobDocument {
  const now = new Date().toISOString();
  return {
    schemaVersion: 2,
    largeJobId,
    prepareId: 'prepare-test-001',
    dryRunId: 'dry-run-test-001',
    exportRunId: 101,
    createdAt: now,
    updatedAt: now,
    pid: null,
    totalItems: 1,
    childBatchCount: 1,
    currentChildBatch: 0,
    currentProductCode: '',
    completedCount: 0,
    successCount: 0,
    failedCount: 0,
    savedUnverifiedCount: 0,
    skippedCount: 0,
    stopRequested: false,
    state,
    pauseReason: '',
    childRunIds: [],
    sourceArtifactHashes: {
      excelSha256: '',
      zipSha256: '',
      summarySha256: '',
      snapshotSha256: '',
    },
    selectedProductCodes: [],
    batchPlan: [],
  };
}

function injectedFsError(code: 'EACCES' | 'EPERM' | 'EIO'): NodeJS.ErrnoException {
  const error = new Error(`injected ${code}`) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}

describe('Hotsnet large upload job planning', () => {
  for (const [count, expectedBatchSizes] of [
    [1, [1]],
    [10, [10]],
    [11, [10, 1]],
    [20, [10, 10]],
    [21, [10, 10, 1]],
    [50, [10, 10, 10, 10, 10]],
    [99, [10, 10, 10, 10, 10, 10, 10, 10, 10, 9]],
    [100, [10, 10, 10, 10, 10, 10, 10, 10, 10, 10]],
    [101, [10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 1]],
    [152, [10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 2]],
    [199, [10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 9]],
    [200, [10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10]],
  ] as const) {
    it(`${count} 件按原顺序拆成 ${expectedBatchSizes.length} 批`, () => {
      const input = candidates(count);
      validateLargeJobCandidates(input);
      const batches = splitIntoChildBatches(input.map((item) => item.productCode));
      expect(batches.map((batch) => batch.length)).toEqual(expectedBatchSizes);
      expect(batches.flat()).toEqual(input.map((item) => item.productCode));
      expect(batches.every((batch) => batch.length <= CHILD_BATCH_MAX_ITEMS)).toBe(true);
    });
  }

  it('父任务上限为 200 件 / 20 批，子批次上限仍为 10 件', () => {
    expect(LARGE_JOB_MAX_ITEMS).toBe(200);
    expect(LARGE_JOB_MAX_CHILD_BATCHES).toBe(20);
    expect(CHILD_BATCH_MAX_ITEMS).toBe(10);
  });

  it('0 件和 201 件由服务层拒绝', () => {
    expect(() => validateLargeJobCandidates(candidates(0))).toThrow('1-200');
    expect(() => validateLargeJobCandidates(candidates(201))).toThrow('1-200');
  });

  it('拒绝重复商品编号', () => {
    const input = candidates(200);
    input[199].productCode = input[0].productCode;
    expect(() => validateLargeJobCandidates(input)).toThrow('重复');
  });

  it('拒绝不同 prepareId 和不同 exportRunId', () => {
    const differentPrepare = candidates(2);
    differentPrepare[1].prepareId = 'prepare-test-002';
    expect(() => validateLargeJobCandidates(differentPrepare)).toThrow('prepareId');
    const differentExport = candidates(2);
    differentExport[1].exportRunId = 102;
    expect(() => validateLargeJobCandidates(differentExport)).toThrow('exportRunId');
  });

  it('拒绝 SUCCESS、SAVED_UNVERIFIED 和 saveAttempted=true', () => {
    expect(() => validateLargeJobCandidates(candidates(1, { priorStatus: 'SUCCESS' }))).toThrow('SUCCESS');
    expect(() => validateLargeJobCandidates(candidates(1, { priorStatus: 'SAVED_UNVERIFIED' }))).toThrow('SAVED_UNVERIFIED');
    expect(() => validateLargeJobCandidates(candidates(1, { saveAttempted: true }))).toThrow('已执行保存');
  });

  it('拒绝未 MATCHED 商品', () => {
    expect(() => validateLargeJobCandidates(candidates(1, { dryRunStatus: 'SKIPPED' }))).toThrow('MATCHED');
  });
});

describe('Hotsnet large job atomic persistence', () => {
  it('creates the main record and replaces it normally', () => {
    const initial = largeJobDocument('atomic-create-replace');

    writeLargeJob(initial);

    const mainPath = largeJobPath(initial.largeJobId);
    expect(fs.readFileSync(mainPath, 'utf8')).toBe(`${JSON.stringify(initial, null, 2)}\n`);
    expect(JSON.parse(fs.readFileSync(largeJobSummaryPath(initial.largeJobId), 'utf8')).state).toBe('PREPARED');

    initial.state = 'RUNNING';
    writeLargeJob(initial);

    expect(JSON.parse(fs.readFileSync(mainPath, 'utf8')).state).toBe('RUNNING');
    expect(JSON.parse(fs.readFileSync(largeJobSummaryPath(initial.largeJobId), 'utf8')).state).toBe('RUNNING');
  });

  it('keeps the previous main record when writing its replacement fails', () => {
    const initial = largeJobDocument('atomic-write-failure');
    writeLargeJob(initial);
    const mainPath = largeJobPath(initial.largeJobId);
    const oldMainBytes = fs.readFileSync(mainPath, 'utf8');
    const originalWriteFileSync = fs.writeFileSync.bind(fs);
    const writeSpy = vi.spyOn(fs, 'writeFileSync').mockImplementation((filePath, data, options) => {
      if (String(filePath).startsWith(`${mainPath}.`)) throw injectedFsError('EIO');
      return originalWriteFileSync(filePath, data, options);
    });

    try {
      initial.state = 'RUNNING';
      expect(() => writeLargeJob(initial)).toThrow('injected EIO');
      expect(fs.readFileSync(mainPath, 'utf8')).toBe(oldMainBytes);
    } finally {
      writeSpy.mockRestore();
    }
  });

  it('recovers from a transient replace-rename failure without deleting the old target', () => {
    const initial = largeJobDocument('atomic-transient-rename');
    writeLargeJob(initial);
    const mainPath = largeJobPath(initial.largeJobId);
    const oldMainBytes = fs.readFileSync(mainPath, 'utf8');
    const originalRenameSync = fs.renameSync.bind(fs);
    const originalUnlinkSync = fs.unlinkSync.bind(fs);
    let mainRenameCalls = 0;
    const unlinkMainSpy = vi.spyOn(fs, 'unlinkSync').mockImplementation((filePath) => {
      if (String(filePath) === mainPath) throw new Error('the authoritative target must not be unlinked');
      return originalUnlinkSync(filePath);
    });
    const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation((source, destination) => {
      if (String(destination) === mainPath) {
        mainRenameCalls += 1;
        if (mainRenameCalls === 1) throw injectedFsError('EACCES');
        expect(fs.readFileSync(mainPath, 'utf8')).toBe(oldMainBytes);
      }
      return originalRenameSync(source, destination);
    });

    try {
      initial.state = 'RUNNING';
      writeLargeJob(initial);
      expect(mainRenameCalls).toBe(2);
      expect(JSON.parse(fs.readFileSync(mainPath, 'utf8')).state).toBe('RUNNING');
      expect(unlinkMainSpy).not.toHaveBeenCalledWith(mainPath);
    } finally {
      renameSpy.mockRestore();
      unlinkMainSpy.mockRestore();
    }
  });

  it('ignores temp cleanup failures while preserving the prior main record', () => {
    const initial = largeJobDocument('atomic-temp-cleanup-failure');
    writeLargeJob(initial);
    const mainPath = largeJobPath(initial.largeJobId);
    const oldMainBytes = fs.readFileSync(mainPath, 'utf8');
    const originalWriteFileSync = fs.writeFileSync.bind(fs);
    const originalUnlinkSync = fs.unlinkSync.bind(fs);
    const writeSpy = vi.spyOn(fs, 'writeFileSync').mockImplementation((filePath, data, options) => {
      if (String(filePath).startsWith(`${mainPath}.`)) {
        originalWriteFileSync(filePath, data, options);
        throw injectedFsError('EIO');
      }
      return originalWriteFileSync(filePath, data, options);
    });
    const unlinkSpy = vi.spyOn(fs, 'unlinkSync').mockImplementation((filePath) => {
      if (String(filePath).startsWith(`${mainPath}.`)) throw injectedFsError('EPERM');
      return originalUnlinkSync(filePath);
    });

    try {
      initial.state = 'RUNNING';
      expect(() => writeLargeJob(initial)).toThrow('injected EIO');
      expect(unlinkSpy).toHaveBeenCalledTimes(8);
      expect(fs.readFileSync(mainPath, 'utf8')).toBe(oldMainBytes);
    } finally {
      unlinkSpy.mockRestore();
      writeSpy.mockRestore();
      for (const name of fs.readdirSync(path.dirname(mainPath))) {
        if (name.startsWith(`${path.basename(mainPath)}.`) && name.endsWith('.tmp')) {
          fs.unlinkSync(path.join(path.dirname(mainPath), name));
        }
      }
    }
  });

  it.each(['EACCES', 'EPERM'] as const)(
    'preserves the authoritative main record when rename persistently fails with %s',
    (code) => {
      const initial = largeJobDocument(`atomic-rename-${code.toLowerCase()}`);
      writeLargeJob(initial);
      const mainPath = largeJobPath(initial.largeJobId);
      const summaryPath = largeJobSummaryPath(initial.largeJobId);
      const oldMainBytes = fs.readFileSync(mainPath, 'utf8');
      const oldSummaryBytes = fs.readFileSync(summaryPath, 'utf8');
      const originalRenameSync = fs.renameSync.bind(fs);
      const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation((source, destination) => {
        if (String(destination) === mainPath) throw injectedFsError(code);
        return originalRenameSync(source, destination);
      });

      try {
        initial.state = 'RUNNING';
        expect(() => writeLargeJob(initial)).toThrow(`injected ${code}`);
        expect(fs.readFileSync(mainPath, 'utf8')).toBe(oldMainBytes);
        expect(fs.readFileSync(summaryPath, 'utf8')).toBe(oldSummaryBytes);
        expect(fs.readdirSync(path.dirname(mainPath)).some((name) => name.endsWith('.tmp'))).toBe(false);
      } finally {
        renameSpy.mockRestore();
      }
    },
  );
});
