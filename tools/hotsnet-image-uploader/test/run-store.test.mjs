import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { acquireRunLock, RunStore } from '../src/run-store.mjs';
import { markInterruptedUploads, runBatch, selectResumeItems } from '../src/runner.mjs';
import { STATUSES } from '../src/constants.mjs';
import { createReconciliation } from '../src/reconciliation-store.mjs';

async function withStore(callback) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hotsnet-store-'));
  try {
    const store = await RunStore.create({
      runtimeRoot: directory,
      mode: 'upload',
      sourceManifest: 'manifest.csv',
      preflight: { total: 4, uploadable: 4 },
      limit: 4,
    });
    store.setItems([
      { index: 0, productCode: 'A1', status: STATUSES.SUCCESS, saveAttempted: true },
      { index: 1, productCode: 'A2', status: STATUSES.PENDING, saveAttempted: false },
      { index: 2, productCode: 'A3', status: STATUSES.FAILED, saveAttempted: false },
      { index: 3, productCode: 'A4', status: STATUSES.UPLOADING, saveAttempted: false },
      { index: 4, productCode: 'A5', status: STATUSES.SAVED_UNVERIFIED, saveAttempted: true },
      { index: 5, productCode: 'A6', status: STATUSES.UPLOADING, saveAttempted: true },
      { index: 6, productCode: 'A7', status: STATUSES.MATCHED, saveAttempted: true },
    ]);
    await store.save();
    await callback(store, directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test('恢复默认跳过 SUCCESS，retry-failed 只选择未点击保存的 FAILED', async () => {
  await withStore(async (store) => {
    assert.deepEqual(
      selectResumeItems(store.document.items).map((item) => item.productCode),
      ['A2'],
    );
    assert.deepEqual(
      selectResumeItems(store.document.items, { retryFailed: true }).map(
        (item) => item.productCode,
      ),
      ['A3'],
    );
  });
});

test('UPLOADING 中断按 saveAttempted 区分 FAILED 与 SAVED_UNVERIFIED', async () => {
  await withStore(async (store) => {
    await markInterruptedUploads(store);
    const interrupted = store.document.items.find((item) => item.productCode === 'A4');
    assert.equal(interrupted.status, STATUSES.FAILED);
    assert.equal(interrupted.saveAttempted, false);
    assert.equal(selectResumeItems(store.document.items, { retryFailed: true }).includes(interrupted), true);
    const savedUnverified = store.document.items.find((item) => item.productCode === 'A5');
    assert.equal(
      selectResumeItems(store.document.items, { retryFailed: true }).includes(savedUnverified),
      false,
    );
    const interruptedAfterSave = store.document.items.find((item) => item.productCode === 'A6');
    assert.equal(interruptedAfterSave.status, STATUSES.SAVED_UNVERIFIED);
    assert.equal(interruptedAfterSave.saveAttempted, true);
    assert.equal(
      selectResumeItems(store.document.items, { retryFailed: true }).includes(interruptedAfterSave),
      false,
    );
  });
});

test('每次更新同时写入 JSON 与 CSV，并可重新加载', async () => {
  await withStore(async (store, directory) => {
    await store.updateItem(1, { status: STATUSES.MATCHED, errorMessage: '' });
    const loaded = await RunStore.load(directory, store.document.runId);
    assert.equal(loaded.document.items[1].status, STATUSES.MATCHED);
  });
});

test('同一 runId 禁止两个活动进程同时取得运行锁', async () => {
  await withStore(async (store) => {
    const release = await acquireRunLock(store.runDirectory);
    try {
      await assert.rejects(() => acquireRunLock(store.runDirectory), /禁止并发恢复/);
    } finally {
      await release();
    }
    const releaseAgain = await acquireRunLock(store.runDirectory);
    await releaseAgain();
  });
});

test('集成层可指定稳定 runId，且已有记录禁止覆盖', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hotsnet-fixed-run-'));
  try {
    const options = {
      runtimeRoot: directory,
      mode: 'dry-run',
      sourceManifest: 'manifest.csv',
      preflight: { total: 1, uploadable: 1 },
      limit: 1,
      runId: 'run-fixed-001',
    };
    const store = await RunStore.create(options);
    assert.equal(store.document.runId, 'run-fixed-001');
    await assert.rejects(() => RunStore.create(options), /禁止覆盖/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('真实上传遇到 SKIPPED 后继续处理下一件', async () => {
  const seen = [];
  const document = { state: 'CREATED', consecutiveFailures: 0, items: [] };
  const store = {
    document,
    async readControl() {
      return { action: 'run' };
    },
    async updateRun(patch) {
      Object.assign(document, patch);
    },
    async updateItem(index, patch) {
      document.items[index] = { ...(document.items[index] ?? {}), ...patch };
    },
  };
  const adapter = {
    async searchProduct(productCode) {
      seen.push(productCode);
      return { matched: false, reason: 'SEARCH_RESULT_ZERO', rowCount: 0 };
    },
    async screenshot() {
      return '';
    },
  };
  await runBatch({
    adapter,
    store,
    mode: 'upload',
    items: [
      { index: 0, productCode: 'A1', attempts: 0 },
      { index: 1, productCode: 'A2', attempts: 0 },
    ],
  });
  assert.deepEqual(seen, ['A1', 'A2']);
  assert.equal(document.items[0].status, STATUSES.SKIPPED);
  assert.equal(document.items[1].status, STATUSES.SKIPPED);
  assert.equal(document.state, 'COMPLETED');
});

test('saveAttempted=true 后验证异常会标记 SAVED_UNVERIFIED 并继续下一件', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hotsnet-unverified-'));
  try {
    const imagePath = path.join(directory, 'A1.jpg');
    await writeFile(imagePath, 'jpg');
    const imagePath2 = path.join(directory, 'A2.jpg');
    await writeFile(imagePath2, 'jpg');
    const store = await RunStore.create({
      runtimeRoot: directory,
      mode: 'upload',
      sourceManifest: 'manifest.csv',
      preflight: { total: 2, uploadable: 2 },
      limit: 2,
    });
    store.setItems([
      { index: 0, productCode: 'A1', imagePath, status: STATUSES.PENDING, attempts: 0, saveAttempted: false },
      { index: 1, productCode: 'A2', imagePath: imagePath2, status: STATUSES.PENDING, attempts: 0, saveAttempted: false },
    ]);
    await store.save();
    const seen = [];
    let saveCalls = 0;
    const adapter = {
      async searchProduct(productCode) {
        seen.push(productCode);
        return { matched: true, row: {} };
      },
      async openMatchedProduct() {},
      async assertEditProductCode(productCode) { return productCode; },
      async assertMainImageInput() {},
      async getCurrentEditImageUrl() { return ''; },
      async bindMainImage(imagePathArg) {
        return { files: [{ name: path.basename(imagePathArg), size: 3, type: 'image/jpeg' }] };
      },
      async saveOnce() {
        saveCalls += 1;
        if (saveCalls === 1) throw new Error('保存后页面证据不足');
        return {
          accepted: true,
          message: '确定编辑',
          successTextObserved: true,
          returnedToProductList: true,
        };
      },
      async verifySavedImage() {
        return {
          verified: true,
          imageUrl: 'https://cdn.example.test/A2.jpg',
          verificationAttempts: 1,
          imageComplete: true,
          naturalWidth: 800,
          naturalHeight: 800,
          visualSimilarity: 1,
          visualSimilarityThreshold: 0.8,
          hashSimilarity: 1,
          normalizedLumaSimilarity: 1,
          remoteFetched: true,
          responseStatus: 200,
          responseContentType: 'image/jpeg',
          remoteBytes: 3,
        };
      },
      async screenshot() { return ''; },
    };
    const result = await runBatch({ adapter, store, mode: 'upload', items: store.document.items });
    assert.deepEqual(seen, ['A1', 'A2']);
    assert.equal(result.items[0].status, STATUSES.SAVED_UNVERIFIED);
    assert.equal(result.items[0].saveAttempted, true);
    assert.equal(result.items[0].retryAllowed, false);
    assert.equal(result.items[1].status, STATUSES.SUCCESS);
    assert.equal(result.state, 'COMPLETED_WITH_ATTENTION');
    assert.equal(selectResumeItems(result.items, { retryFailed: true }).length, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('成功上传记录保存次数、编号核对、确认框和 CDN 证据', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'hotsnet-success-evidence-'));
  try {
    const imagePath = path.join(directory, 'A1.jpg');
    await writeFile(imagePath, 'jpg');
    const store = await RunStore.create({
      runtimeRoot: directory,
      mode: 'upload',
      sourceManifest: 'manifest.csv',
      preflight: { total: 1, uploadable: 1 },
      limit: 1,
    });
    store.setItems([
      { index: 0, productCode: 'A1', imagePath, status: STATUSES.PENDING, attempts: 0, saveAttempted: false },
    ]);
    await store.save();
    const adapter = {
      async searchProduct() { return { matched: true, row: {} }; },
      async openMatchedProduct() {},
      async assertEditProductCode(productCode) { return productCode; },
      async assertMainImageInput() {},
      async getCurrentEditImageUrl() { return ''; },
      async bindMainImage() {
        return { files: [{ name: 'A1.jpg', size: 3, type: 'image/jpeg' }] };
      },
      async saveOnce() {
        return {
          accepted: true,
          message: '确定编辑',
          successTextObserved: false,
          returnedToProductList: true,
        };
      },
      async verifySavedImage() {
        return {
          verified: true,
          imageUrl: 'https://cdn.example.test/A1.jpg',
          verificationAttempts: 1,
          imageComplete: true,
          naturalWidth: 800,
          naturalHeight: 800,
          visualSimilarity: 1,
          visualSimilarityThreshold: 0.8,
          hashSimilarity: 1,
          normalizedLumaSimilarity: 1,
          remoteFetched: true,
          responseStatus: 200,
          responseContentType: 'image/jpeg',
          remoteBytes: 3,
        };
      },
      async screenshot() { return ''; },
    };
    const result = await runBatch({ adapter, store, mode: 'upload', items: store.document.items });
    const item = result.items[0];
    assert.equal(item.status, STATUSES.SUCCESS);
    assert.equal(item.editProductCodeVerified, 'A1');
    assert.equal(item.preSaveProductCodeVerified, 'A1');
    assert.equal(item.saveAttemptCount, 1);
    assert.equal(item.saveDialogAccepted, true);
    assert.equal(item.responseStatus, 200);
    assert.equal(item.remoteFetched, true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('人工 reconciliation 独立保存且不修改原始 results', async () => {
  await withStore(async (store) => {
    await store.updateItem(2, {
      status: STATUSES.FAILED,
      saveAttempted: true,
      attempts: 1,
    });
    const beforeJson = await import('node:fs/promises').then(({ readFile }) =>
      readFile(store.resultsJsonPath, 'utf8'),
    );
    const beforeCsv = await import('node:fs/promises').then(({ readFile }) =>
      readFile(store.resultsCsvPath, 'utf8'),
    );
    const output = await createReconciliation(store.runDirectory, [
      {
        productCode: 'A3',
        manualVerificationStatus: 'CONFIRMED',
        finalDisposition: 'SUCCESS',
        verificationMethod: 'MANUAL',
        manualNote: '人工确认主图正确；不得再次上传。',
        verifiedAt: '2026-07-18T16:43:53+08:00',
      },
    ]);
    const afterJson = await import('node:fs/promises').then(({ readFile }) =>
      readFile(store.resultsJsonPath, 'utf8'),
    );
    const afterCsv = await import('node:fs/promises').then(({ readFile }) =>
      readFile(store.resultsCsvPath, 'utf8'),
    );
    assert.equal(afterJson, beforeJson);
    assert.equal(afterCsv, beforeCsv);
    assert.equal(output.reconciliation.entries[0].originalAutomationStatus, STATUSES.FAILED);
    assert.equal(
      output.reconciliation.entries[0].effectiveStatus,
      STATUSES.MANUALLY_CONFIRMED_SUCCESS,
    );
  });
});
