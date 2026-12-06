import fs from 'node:fs';
import path from 'node:path';
import { parseCsv } from '../../tools/hotsnet-image-uploader/src/manifest.mjs';

function parseArguments(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (!value.startsWith('--')) continue;
    const key = value.slice(2);
    const next = argv[index + 1];
    if (!next || next.startsWith('--')) options[key] = true;
    else {
      options[key] = next;
      index += 1;
    }
  }
  return options;
}

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function atomicWrite(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.renameSync(temporaryPath, filePath);
      return;
    } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 20) throw error;
      await wait(25);
    }
  }
}

function csvEscape(value) {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function writeResultsCsv(runDirectory, items) {
  const headers = ['productCode', 'status', 'saveAttempted', 'saveAttemptCount', 'visualSimilarity', 'afterImageUrl', 'errorMessage'];
  const lines = [headers.join(','), ...items.map((item) => headers.map((header) => csvEscape(item[header])).join(','))];
  fs.writeFileSync(path.join(runDirectory, 'results.csv'), `${lines.join('\n')}\n`, 'utf8');
}

function directorySizeBytes(directory) {
  if (!fs.existsSync(directory)) return 0;
  return fs.readdirSync(directory, { withFileTypes: true }).reduce((total, entry) => {
    const target = path.join(directory, entry.name);
    return total + (entry.isDirectory() ? directorySizeBytes(target) : entry.isFile() ? fs.statSync(target).size : 0);
  }, 0);
}

function manifestItems(manifestPath) {
  return parseCsv(fs.readFileSync(manifestPath, 'utf8')).map((row, index) => ({
    index,
    productCode: String(row.productCode ?? '').trim(),
    imagePath: path.resolve(String(row.imagePath ?? '')),
    status: 'PENDING',
    errorMessage: '',
    attempts: 0,
    saveAttempted: false,
    saveAttemptCount: 0,
  }));
}

function isTerminal(status) {
  return ['SUCCESS', 'FAILED', 'FAILED_MANUAL', 'SKIPPED', 'SAVED_UNVERIFIED', 'SKIPPED_EXISTING_SUCCESS'].includes(status);
}

function writeManualAttention(parentPath, parent, items) {
  const attention = items
    .filter((item) => item.status === 'SAVED_UNVERIFIED' || item.status === 'FAILED_MANUAL')
    .map((item) => ({
      productCode: item.productCode,
      productName: item.productName ?? item.productCode,
      localImagePath: item.imagePath ?? '',
      exportImageFilename: item.imagePath ? path.basename(item.imagePath) : '',
      status: item.status,
      saveAttempted: Boolean(item.saveAttempted),
      failureStage: item.status === 'SAVED_UNVERIFIED' ? 'post_save_verification' : 'pre_save_or_upload',
      failureReason: item.errorMessage ?? '',
      remoteUrl: item.afterImageUrl ?? '',
      similarity: item.visualSimilarity ?? null,
      childBatchNumber: parent.batchPlan.find((batch) => batch.productCodes.includes(item.productCode))?.batchNumber ?? null,
      processedAt: new Date().toISOString(),
      recommendedManualAction:
        item.status === 'SAVED_UNVERIFIED'
          ? '请先检查 Hotsnet 当前主图；如图片正确，无需再次上传；如不正确，再手动上传。'
          : '请在 Hotsnet 手动上传该商品图片。',
      retryAllowed: false,
      manualActionRequired: true,
    }));
  const directory = path.dirname(parentPath);
  fs.writeFileSync(path.join(directory, 'manual-attention-items.json'), `${JSON.stringify({ items: attention }, null, 2)}\n`, 'utf8');
  const headers = ['productCode', 'status', 'saveAttempted', 'failureReason', 'recommendedManualAction'];
  const lines = [headers.join(',')];
  for (const item of attention) {
    lines.push(headers.map((header) => csvEscape(item[header])).join(','));
  }
  fs.writeFileSync(path.join(directory, 'manual-attention-items.csv'), `${lines.join('\n')}\n`, 'utf8');
  return attention;
}

function aggregate(parent, runtimeRoot) {
  const byCode = new Map();
  for (const batch of parent.batchPlan) {
    const resultsPath = path.join(runtimeRoot, 'runs', batch.runId, 'results.json');
    const results = fs.existsSync(resultsPath) ? JSON.parse(fs.readFileSync(resultsPath, 'utf8')) : null;
    const items = results?.items ?? [];
    for (const item of items) byCode.set(item.productCode, item);
    batch.state = results?.state ?? batch.state;
    batch.completedCount = items.filter((item) => isTerminal(item.status)).length;
    batch.successCount = items.filter((item) => item.status === 'SUCCESS').length;
    batch.failedCount = items.filter((item) => item.status === 'FAILED' || item.status === 'FAILED_MANUAL').length;
    batch.savedUnverifiedCount = items.filter((item) => item.status === 'SAVED_UNVERIFIED').length;
    batch.skippedCount = items.filter((item) => item.status === 'SKIPPED').length;
  }
  const items = parent.selectedProductCodes.map((productCode) => byCode.get(productCode) ?? { productCode, status: 'PENDING', saveAttempted: false });
  parent.completedCount = items.filter((item) => isTerminal(item.status)).length;
  parent.successCount = items.filter((item) => item.status === 'SUCCESS').length;
  parent.failedCount = items.filter((item) => item.status === 'FAILED' || item.status === 'FAILED_MANUAL').length;
  parent.savedUnverifiedCount = items.filter((item) => item.status === 'SAVED_UNVERIFIED').length;
  parent.skippedCount = items.filter((item) => item.status === 'SKIPPED').length;
  parent.manualAttentionCount = items.filter((item) => item.status === 'SAVED_UNVERIFIED' || item.status === 'FAILED_MANUAL').length;
  return items;
}

async function saveParent(parentPath, runtimeRoot, parent, patch = {}, event = '') {
  const onDisk = fs.existsSync(parentPath) ? JSON.parse(fs.readFileSync(parentPath, 'utf8')) : null;
  if (onDisk?.stopRequested === true && patch.stopRequested !== false) {
    parent.stopRequested = true;
    if (patch.state === undefined) parent.state = 'STOP_REQUESTED';
  }
  Object.assign(parent, patch);
  aggregate(parent, runtimeRoot);
  const elapsedMs = Math.max(0, Date.now() - Date.parse(parent.startedAt ?? parent.createdAt));
  const completedBatches = parent.batchPlan.filter((batch) => Number.isFinite(batch.durationMs));
  parent.metrics = {
    elapsedMs,
    averageItemMs: parent.completedCount ? Math.round(elapsedMs / parent.completedCount) : 0,
    averageBatchMs: completedBatches.length
      ? Math.round(completedBatches.reduce((sum, batch) => sum + batch.durationMs, 0) / completedBatches.length)
      : 0,
    estimatedRemainingMs: parent.completedCount
      ? Math.round((elapsedMs / parent.completedCount) * Math.max(0, parent.totalItems - parent.completedCount))
      : 0,
    totalNavigationTimeouts: 0,
    totalCdnRetries: parent.metrics?.totalCdnRetries ?? 0,
    loginWaitCount: parent.metrics?.loginWaitCount ?? 0,
    runtimeBytes: parent.metrics?.runtimeBytes ?? 0,
    maxObservedPageCount: 1,
  };
  parent.updatedAt = new Date().toISOString();
  await atomicWrite(parentPath, parent);
  await atomicWrite(path.join(path.dirname(parentPath), 'summary.json'), {
    largeJobId: parent.largeJobId,
    state: parent.state,
    totalItems: parent.totalItems,
    completedCount: parent.completedCount,
    successCount: parent.successCount,
    failedCount: parent.failedCount,
    savedUnverifiedCount: parent.savedUnverifiedCount,
    skippedCount: parent.skippedCount,
    currentChildBatch: parent.currentChildBatch,
    currentProductCode: parent.currentProductCode,
    pauseReason: parent.pauseReason,
    metrics: parent.metrics,
    updatedAt: parent.updatedAt,
  });
  if (event) {
    fs.appendFileSync(
      path.join(path.dirname(parentPath), 'large-job-events.jsonl'),
      `${JSON.stringify({ at: new Date().toISOString(), event })}\n`,
      'utf8',
    );
  }
}

async function saveChild(parentPath, runtimeRoot, parent, batch, results) {
  const runDirectory = path.join(runtimeRoot, 'runs', batch.runId);
  fs.mkdirSync(path.join(runDirectory, 'screenshots'), { recursive: true });
  fs.mkdirSync(path.join(runDirectory, 'backups'), { recursive: true });
  results.updatedAt = new Date().toISOString();
  await atomicWrite(path.join(runDirectory, 'results.json'), results);
  writeResultsCsv(runDirectory, results.items);
  await atomicWrite(path.join(runDirectory, 'integration.json'), {
    schemaVersion: 1,
    runId: batch.runId,
    prepareId: parent.prepareId,
    mode: 'upload',
    state: results.state,
    pid: process.pid,
    createdAt: results.createdAt,
    updatedAt: results.updatedAt,
    sourceManifest: batch.manifestPath,
    selectedProductCodes: batch.productCodes,
    dryRunId: parent.dryRunId,
    largeJobId: parent.largeJobId,
    childBatch: batch.batchNumber,
  });
  const childPath = path.join(path.dirname(parentPath), 'children', batch.batchId, 'child.json');
  await atomicWrite(childPath, { ...batch, state: results.state, recordPath: runDirectory });
  aggregate(parent, runtimeRoot);
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options['confirm-upload'] !== 'UPLOAD') throw new Error('fake large job 缺少上传授权。');
  const parentPath = path.resolve(String(options['large-job']));
  const runtimeRoot = path.resolve(String(options['runtime-root']));
  const action = String(options.action ?? 'start');
  const delayMs = Number(process.env.HOTSNET_FAKE_ITEM_DELAY_MS ?? 30);
  let parent = JSON.parse(fs.readFileSync(parentPath, 'utf8'));
  if (parent.schemaVersion === 3) {
    const deadline = Date.now() + 10_000;
    while (parent.pid !== process.pid || parent.state !== 'RUNNING') {
      if (Date.now() >= deadline) throw new Error('Integrated 启动未完成 PID 持久化；fake 不执行商品。');
      await wait(25);
      parent = JSON.parse(fs.readFileSync(parentPath, 'utf8'));
    }
  }
  parent.browserCheckpoints ||= [];
  parent.fakeSession = { sessionCount: 1, maxConcurrentItems: 1, maxActivePages: 1 };
  await saveParent(parentPath, runtimeRoot, parent, { state: 'RUNNING', pid: process.pid, pauseReason: '' }, 'FAKE_SESSION_READY');

  for (const batch of parent.batchPlan) {
    let results;
    const runDirectory = path.join(runtimeRoot, 'runs', batch.runId);
    const resultsPath = path.join(runDirectory, 'results.json');
    if (fs.existsSync(resultsPath)) results = JSON.parse(fs.readFileSync(resultsPath, 'utf8'));
    else {
      results = {
        schemaVersion: 1,
        runId: batch.runId,
        mode: 'upload',
        state: 'CREATED',
        sourceManifest: batch.manifestPath,
        createdAt: new Date().toISOString(),
        items: manifestItems(batch.manifestPath),
      };
    }
    if (
      ['COMPLETED', 'COMPLETED_WITH_ATTENTION'].includes(results.state) &&
      results.items.every((item) => isTerminal(item.status))
    ) {
      continue;
    }
    for (const item of results.items) {
      if (item.status === 'UPLOADING') {
        item.status = item.saveAttempted ? 'SAVED_UNVERIFIED' : 'FAILED_MANUAL';
        item.retryAllowed = false;
        item.manualActionRequired = true;
        item.errorMessage = item.saveAttempted
          ? '上次运行在点击保存后中断，状态为 SAVED_UNVERIFIED；禁止自动重试，请人工核对。'
          : '上次运行在点击保存前中断。';
      }
    }
    batch.state = 'RUNNING';
    parent.currentChildBatch = batch.batchNumber;
    results.state = 'RUNNING';
    await atomicWrite(path.join(runDirectory, 'control.json'), { action: 'run', updatedAt: new Date().toISOString() });
    await saveChild(parentPath, runtimeRoot, parent, batch, results);
    await saveParent(parentPath, runtimeRoot, parent, { state: 'RUNNING' }, 'CHILD_BATCH_STARTED');

    for (const item of results.items) {
      const latestParent = JSON.parse(fs.readFileSync(parentPath, 'utf8'));
      const controlPath = path.join(runDirectory, 'control.json');
      const control = fs.existsSync(controlPath) ? JSON.parse(fs.readFileSync(controlPath, 'utf8')) : { action: 'run' };
      if (latestParent.stopRequested || control.action === 'stop') {
        results.state = 'STOPPED_SAFELY';
        await saveChild(parentPath, runtimeRoot, parent, batch, results);
        await saveParent(parentPath, runtimeRoot, parent, { state: 'STOPPED', currentProductCode: '', pauseReason: '用户已请求安全停止。' }, 'LARGE_JOB_STOPPED');
        return;
      }
      if (item.status === 'SUCCESS' || item.saveAttempted === true) continue;
      if (action === 'retry-safe-failed' && item.status !== 'FAILED') continue;
      parent.currentProductCode = item.productCode;
      await saveParent(parentPath, runtimeRoot, parent, {}, 'ITEM_STARTED');
      await wait(delayMs);
      item.attempts = Number(item.attempts ?? 0) + 1;

      if (item.productCode.includes('AUTH') && !fs.existsSync(path.join(path.dirname(parentPath), 'fake-auth-seen.json'))) {
        await atomicWrite(path.join(path.dirname(parentPath), 'fake-auth-seen.json'), { productCode: item.productCode });
        results.state = 'PAUSED_AUTHENTICATION';
        parent.metrics.loginWaitCount += 1;
        await saveChild(parentPath, runtimeRoot, parent, batch, results);
        await saveParent(parentPath, runtimeRoot, parent, { state: 'WAITING_FOR_LOGIN', pauseReason: '本地 fake：登录已失效。' }, 'LOGIN_REQUIRED');
        return;
      }
      if (item.productCode.includes('CRASH-SAVED')) {
        item.status = 'UPLOADING';
        item.saveAttempted = true;
        item.saveAttemptCount = 1;
        results.state = 'RUNNING';
        await saveChild(parentPath, runtimeRoot, parent, batch, results);
        process.exit(27);
      }
      if (item.productCode.includes('UNVERIFIED')) {
        item.status = 'SAVED_UNVERIFIED';
        item.saveAttempted = true;
        item.saveAttemptCount = 1;
        item.retryAllowed = false;
        item.manualActionRequired = true;
        item.errorMessage = '本地 fake：保存后证据不足';
        await saveChild(parentPath, runtimeRoot, parent, batch, results);
        await saveParent(parentPath, runtimeRoot, parent, {}, 'ITEM_MANUAL_ATTENTION');
        continue;
      }
      if (item.productCode.includes('AMBIGUOUS')) {
        item.status = 'SKIPPED';
        item.saveAttempted = false;
        item.saveAttemptCount = 0;
        item.errorMessage = '本地 fake：搜索结果不唯一';
        await saveChild(parentPath, runtimeRoot, parent, batch, results);
        await saveParent(parentPath, runtimeRoot, parent, {}, 'ITEM_SKIPPED');
        continue;
      }
      if (item.productCode.includes('PREFAIL')) {
        item.status = 'FAILED_MANUAL';
        item.saveAttempted = false;
        item.saveAttemptCount = 0;
        item.retryAllowed = false;
        item.manualActionRequired = true;
        item.errorMessage = '本地 fake：保存前失败';
        await saveChild(parentPath, runtimeRoot, parent, batch, results);
        await saveParent(parentPath, runtimeRoot, parent, {}, 'ITEM_MANUAL_ATTENTION');
        continue;
      }
      item.status = 'SUCCESS';
      item.saveAttempted = true;
      item.saveAttemptCount = 1;
      item.editProductCodeVerified = item.productCode;
      item.preSaveProductCodeVerified = item.productCode;
      item.visualSimilarity = 1;
      item.visualSimilarityThreshold = 0.8;
      item.hashSimilarity = 1;
      item.normalizedLumaSimilarity = 1;
      item.afterImageUrl = `https://fake.invalid/${encodeURIComponent(item.productCode)}.jpg`;
      item.imageComplete = true;
      item.naturalWidth = 800;
      item.naturalHeight = 800;
      item.remoteFetched = true;
      item.responseStatus = 200;
      item.cdnVerificationAttempts = item.productCode.includes('CDN-DELAY') ? 3 : 1;
      if (item.productCode.includes('CDN-DELAY')) parent.metrics.totalCdnRetries += 2;
      await saveChild(parentPath, runtimeRoot, parent, batch, results);
      await saveParent(parentPath, runtimeRoot, parent, {}, 'ITEM_CHECKPOINT');
    }
    if (results.items.every((item) => isTerminal(item.status))) {
      results.state = results.items.some((item) => item.status === 'SAVED_UNVERIFIED' || item.status === 'FAILED_MANUAL')
        ? 'COMPLETED_WITH_ATTENTION'
        : 'COMPLETED';
      batch.state = 'COMPLETED';
      batch.checkpointAt = new Date().toISOString();
      batch.durationMs = Math.max(0, Date.parse(batch.checkpointAt) - Date.parse(batch.startedAt ?? results.createdAt));
      parent.browserCheckpoints.push({
        batchNumber: batch.batchNumber,
        recordedAt: new Date().toISOString(),
        browserConnected: true,
        contextUsable: true,
        pageCount: 1,
        currentUrl: 'https://fake.invalid/backend/Product/productList',
        loginStatus: 'AUTHENTICATED',
      });
      parent.metrics.runtimeBytes = directorySizeBytes(path.dirname(parentPath)) + parent.batchPlan.reduce(
        (total, childBatch) => total + directorySizeBytes(childBatch.recordPath),
        0,
      );
      await saveChild(parentPath, runtimeRoot, parent, batch, results);
      await saveParent(parentPath, runtimeRoot, parent, { currentProductCode: '' }, 'CHILD_BATCH_CHECKPOINT');
      if (JSON.parse(fs.readFileSync(parentPath, 'utf8')).stopRequested) {
        await saveParent(parentPath, runtimeRoot, parent, { state: 'STOPPED', currentProductCode: '', pauseReason: '用户已请求安全停止。' }, 'LARGE_JOB_STOPPED');
        return;
      }
    }
  }
  if (JSON.parse(fs.readFileSync(parentPath, 'utf8')).stopRequested) {
    await saveParent(parentPath, runtimeRoot, parent, { state: 'STOPPED', currentProductCode: '', pauseReason: '用户已请求安全停止。' }, 'LARGE_JOB_STOPPED');
    return;
  }
  const allItems = aggregate(parent, runtimeRoot);
  const attention = writeManualAttention(parentPath, parent, allItems);
  await saveParent(parentPath, runtimeRoot, parent, {
    state: attention.length > 0 ? 'COMPLETED_WITH_ATTENTION' : 'COMPLETED',
    currentChildBatch: parent.childBatchCount,
    currentProductCode: '',
    pauseReason: '',
    finishedAt: new Date().toISOString(),
    manualAttentionCount: attention.length,
    manualAttentionJsonPath: path.join(path.dirname(parentPath), 'manual-attention-items.json'),
    manualAttentionCsvPath: path.join(path.dirname(parentPath), 'manual-attention-items.csv'),
  }, attention.length > 0 ? 'LARGE_JOB_COMPLETED_WITH_ATTENTION' : 'LARGE_JOB_COMPLETED');
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
