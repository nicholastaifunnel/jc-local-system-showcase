import { stat } from 'node:fs/promises';
import path from 'node:path';
import { MIME_BY_EXTENSION, STATUSES, TERMINAL_NON_RETRY_STATUSES } from './constants.mjs';
import {
  AuthenticationPauseError,
  SavedUnverifiedError,
  SkipItemError,
} from './errors.mjs';
import { backupImage } from './image-backup.mjs';

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function searchFailureMessage(result) {
  const messages = {
    SEARCH_RESULT_ZERO: '搜索结果为 0，已跳过',
    SEARCH_RESULT_AMBIGUOUS: `搜索出现 ${result.rowCount} 个可能结果，已跳过`,
    SEARCH_RESULT_NOT_EXACT: '唯一搜索结果不是商品编号精确匹配，已跳过',
  };
  return messages[result.reason] ?? `搜索结果不可用：${result.reason}`;
}

async function verifyBoundFile(item, binding) {
  if (binding.files.length !== 1) {
    throw new Error(`文件绑定数量异常：${binding.files.length}`);
  }
  const expected = await stat(item.imagePath);
  const actual = binding.files[0];
  const expectedName = path.basename(item.imagePath);
  const expectedMime = MIME_BY_EXTENSION[path.extname(item.imagePath).toLowerCase()];
  if (actual.name !== expectedName) {
    throw new Error(`绑定文件名不一致：预期 ${expectedName}，实际 ${actual.name}`);
  }
  if (actual.size !== expected.size) {
    throw new Error(`绑定文件大小不一致：预期 ${expected.size}，实际 ${actual.size}`);
  }
  if (expectedMime && actual.type !== expectedMime) {
    throw new Error(`绑定 MIME 不一致：预期 ${expectedMime}，实际 ${actual.type}`);
  }
  return actual;
}

export function selectResumeItems(items, options = {}) {
  const retryFailed = Boolean(options.retryFailed);
  return items.filter((item) => {
    if (item.saveAttempted === true) return false;
    if (TERMINAL_NON_RETRY_STATUSES.has(item.status)) return false;
    if (retryFailed) {
      // Only legacy FAILED (pre FAILED_MANUAL) may be safely retried when saveAttempted=false.
      return item.status === STATUSES.FAILED;
    }
    return item.status === STATUSES.PENDING || item.status === STATUSES.MATCHED;
  });
}

export async function markInterruptedUploads(store) {
  for (const item of store.document.items) {
    if (item.status === STATUSES.UPLOADING) {
      await store.updateItem(item.index, {
        status: item.saveAttempted
          ? STATUSES.SAVED_UNVERIFIED
          : STATUSES.FAILED,
        errorMessage: item.saveAttempted
          ? '上次运行在点击保存后中断，状态为 SAVED_UNVERIFIED；禁止自动重试，请人工核对。'
          : '上次运行在点击保存前中断，可按 FAILED 项目安全重试。',
      });
    }
  }
}

async function processDryRunItem(adapter, store, item) {
  const result = await adapter.searchProduct(item.productCode);
  if (!result.matched) throw new SkipItemError(searchFailureMessage(result), result.reason);
  await adapter.openMatchedProduct(result);
  const editProductCodeVerified = await adapter.assertEditProductCode(item.productCode);
  await adapter.assertMainImageInput();
  await store.updateItem(item.index, {
    status: STATUSES.MATCHED,
    errorMessage: '',
    attempts: (item.attempts ?? 0) + 1,
    matchedAt: new Date().toISOString(),
    editProductCodeVerified,
  });
}

async function processUploadItem(adapter, store, item) {
  const result = await adapter.searchProduct(item.productCode);
  if (!result.matched) throw new SkipItemError(searchFailureMessage(result), result.reason);
  await adapter.openMatchedProduct(result);
  const editProductCodeVerified = await adapter.assertEditProductCode(item.productCode);
  await adapter.assertMainImageInput();
  await store.updateItem(item.index, {
    status: STATUSES.MATCHED,
    errorMessage: '',
    attempts: (item.attempts ?? 0) + 1,
    matchedAt: new Date().toISOString(),
    editProductCodeVerified,
  });

  const beforeImageUrl = await adapter.getCurrentEditImageUrl();
  const backup = await backupImage(
    beforeImageUrl,
    store.backupDirectory,
    item.productCode,
  );
  await store.updateItem(item.index, {
    status: STATUSES.UPLOADING,
    beforeImageUrl,
    backupPath: backup.backupPath,
    backupWarning: backup.warning,
    uploadStartedAt: new Date().toISOString(),
  });

  const binding = await adapter.bindMainImage(item.imagePath);
  const boundFile = await verifyBoundFile(item, binding);
  const preSaveProductCodeVerified = await adapter.assertEditProductCode(item.productCode);
  await store.updateItem(item.index, {
    boundFile,
    boundFileName: boundFile.name,
    boundFileSize: boundFile.size,
    boundFileMime: boundFile.type,
    preSaveProductCodeVerified,
    saveAttempted: true,
    saveAttemptCount: (item.saveAttemptCount ?? 0) + 1,
    saveAttemptedAt: new Date().toISOString(),
  });

  let saveEvidence = null;
  let verification = null;
  try {
    saveEvidence = await adapter.saveOnce();
    verification = await adapter.verifySavedImage(
      item.productCode,
      beforeImageUrl,
      item.imagePath,
      saveEvidence,
    );
    if (!verification?.verified) {
      throw new SavedUnverifiedError(
        `保存已执行，但证据链不足：${verification?.missingEvidence?.join('；') || '未知原因'}`,
        { saveEvidence, verification },
      );
    }
  } catch (error) {
    if (error instanceof SavedUnverifiedError) throw error;
    throw new SavedUnverifiedError(`保存已执行，但自动验证未完成：${error.message}`, {
      saveEvidence,
      verification,
      verificationError: error.message,
    });
  }
  await store.updateItem(item.index, {
    status: STATUSES.SUCCESS,
    errorMessage: '',
    afterImageUrl: verification.imageUrl,
    cdnVerificationAttempts: verification.verificationAttempts,
    successTextObserved: saveEvidence.successTextObserved,
    saveDialogAccepted: saveEvidence.accepted,
    saveDialogMessage: saveEvidence.message,
    returnedToProductList: saveEvidence.returnedToProductList,
    imageComplete: verification.imageComplete,
    naturalWidth: verification.naturalWidth,
    naturalHeight: verification.naturalHeight,
    visualSimilarity: verification.visualSimilarity,
    visualSimilarityThreshold: verification.visualSimilarityThreshold,
    hashSimilarity: verification.hashSimilarity,
    normalizedLumaSimilarity: verification.normalizedLumaSimilarity,
    localPerceptualHash: verification.localPerceptualHash,
    remotePerceptualHash: verification.remotePerceptualHash,
    remoteFetched: verification.remoteFetched,
    responseStatus: verification.responseStatus,
    responseContentType: verification.responseContentType,
    remoteBytes: verification.remoteBytes,
    verificationScreenshotPath: verification.verificationScreenshotPath,
    urlChanged: verification.urlChanged,
    completedAt: new Date().toISOString(),
  });
}

function savedUnverifiedPatch(error) {
  const saveEvidence = error.evidence?.saveEvidence ?? {};
  const verification = error.evidence?.verification ?? {};
  return {
    successTextObserved: saveEvidence.successTextObserved,
    saveDialogAccepted: saveEvidence.accepted,
    saveDialogMessage: saveEvidence.message,
    returnedToProductList: saveEvidence.returnedToProductList,
    afterImageUrl: verification.imageUrl ?? '',
    cdnVerificationAttempts: verification.verificationAttempts,
    imageComplete: verification.imageComplete,
    naturalWidth: verification.naturalWidth,
    naturalHeight: verification.naturalHeight,
    visualSimilarity: verification.visualSimilarity,
    visualSimilarityThreshold: verification.visualSimilarityThreshold,
    hashSimilarity: verification.hashSimilarity,
    normalizedLumaSimilarity: verification.normalizedLumaSimilarity,
    localPerceptualHash: verification.localPerceptualHash,
    remotePerceptualHash: verification.remotePerceptualHash,
    remoteFetched: verification.remoteFetched,
    responseStatus: verification.responseStatus,
    responseContentType: verification.responseContentType,
    remoteBytes: verification.remoteBytes,
    verificationScreenshotPath: verification.verificationScreenshotPath,
    urlChanged: verification.urlChanged,
    missingEvidence: verification.missingEvidence,
    verificationError: error.evidence?.verificationError,
    savedUnverifiedAt: new Date().toISOString(),
  };
}

async function honorControl(store, stopState) {
  let paused = false;
  while (true) {
    if (stopState.requested) return 'stop';
    const control = await store.readControl();
    if (control.action === 'stop') return 'stop';
    if (control.action !== 'pause') {
      if (paused) await store.updateRun({ state: 'RUNNING', pauseReason: '' });
      return 'run';
    }
    if (!paused) {
      paused = true;
      await store.updateRun({ state: 'PAUSED_BY_CONTROL' });
    }
    await sleep(1_000);
  }
}

export async function runBatch({ adapter, store, mode, items, hooks = {} }) {
  const stopState = { requested: false };
  const onSignal = () => {
    stopState.requested = true;
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  await store.updateRun({ state: 'RUNNING', startedAt: new Date().toISOString() });

  let consecutiveFailures = store.document.consecutiveFailures ?? 0;
  let finalState = 'COMPLETED';
  try {
    for (const item of items) {
      const control = await honorControl(store, stopState);
      if (control === 'stop') {
        finalState = 'STOPPED_SAFELY';
        break;
      }

      await hooks.onItemStart?.(item, store.document);

      try {
        if (mode === 'dry-run') {
          await processDryRunItem(adapter, store, item);
        } else {
          await processUploadItem(adapter, store, item);
        }
        consecutiveFailures = 0;
        await store.updateRun({ consecutiveFailures });
        await hooks.onItemUpdated?.(item, store.document);
      } catch (error) {
        if (error instanceof AuthenticationPauseError) {
          finalState = 'PAUSED_AUTHENTICATION';
          await store.updateRun({ state: finalState, pauseReason: error.message });
          await hooks.onItemUpdated?.(item, store.document);
          break;
        }

        const status =
          error instanceof SavedUnverifiedError
            ? STATUSES.SAVED_UNVERIFIED
            : error instanceof SkipItemError
              ? STATUSES.SKIPPED
              : mode === 'upload'
                ? STATUSES.FAILED_MANUAL
                : STATUSES.FAILED;
        const screenshotPath = await adapter
          .screenshot(item.productCode, status.toLowerCase())
          .catch(() => '');
        await store.updateItem(item.index, {
          status,
          errorMessage: error.message,
          screenshotPath,
          retryAllowed: false,
          manualActionRequired:
            status === STATUSES.SAVED_UNVERIFIED || status === STATUSES.FAILED_MANUAL,
          ...(status === STATUSES.SAVED_UNVERIFIED ? savedUnverifiedPatch(error) : {}),
          failedAt:
            status === STATUSES.FAILED || status === STATUSES.FAILED_MANUAL
              ? new Date().toISOString()
              : undefined,
        });
        await hooks.onItemUpdated?.(item, store.document);
        consecutiveFailures =
          status === STATUSES.FAILED || status === STATUSES.FAILED_MANUAL
            ? consecutiveFailures + 1
            : 0;
        await store.updateRun({ consecutiveFailures });
        if (mode === 'upload') {
          // Best-effort: record item failure/unverified and continue the rest of the batch.
          // Do not pause the whole upload run for single-item SAVED_UNVERIFIED / FAILED_MANUAL.
          continue;
        }
        if (consecutiveFailures >= 3) {
          finalState = 'PAUSED_FAILURE_LIMIT';
          await store.updateRun({
            state: finalState,
            pauseReason: '连续失败达到 3 件，已自动暂停。',
          });
          break;
        }
      }
    }
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }

  if (mode === 'upload' && finalState === 'COMPLETED') {
    const attention = store.document.items.some(
      (item) =>
        item.status === STATUSES.SAVED_UNVERIFIED || item.status === STATUSES.FAILED_MANUAL,
    );
    if (attention) finalState = 'COMPLETED_WITH_ATTENTION';
  }

  await store.updateRun({ state: finalState, finishedAt: new Date().toISOString() });
  await hooks.onBatchState?.(finalState, store.document);
  return store.document;
}
