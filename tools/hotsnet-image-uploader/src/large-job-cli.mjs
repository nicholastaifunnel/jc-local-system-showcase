#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { chromium } from 'playwright';
import {
  DEFAULT_PRODUCT_LIST_URL,
  MANUAL_ATTENTION_STATUSES,
  MAX_UPLOAD_ITEMS,
  STATUSES,
  TERMINAL_NON_RETRY_STATUSES,
} from './constants.mjs';
import { AuthenticationPauseError } from './errors.mjs';
import { validateManifest } from './manifest.mjs';
import { HotsnetAdapter } from './adapters/hotsnet-adapter.mjs';
import { RunStore, writeRunControl } from './run-store.mjs';
import { markInterruptedUploads, runBatch, selectResumeItems } from './runner.mjs';

const MAX_LARGE_JOB_ITEMS = 200;
const MAX_CHILD_BATCHES = 20;

function parseArguments(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument.startsWith('--')) continue;
    const key = argument.slice(2);
    const next = argv[index + 1];
    if (!next || next.startsWith('--')) options[key] = true;
    else {
      options[key] = next;
      index += 1;
    }
  }
  return options;
}

function numericOption(value, fallback) {
  if (value === undefined) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`无效数字参数：${value}`);
  return parsed;
}

function isWithin(parent, target) {
  const relative = path.relative(path.resolve(parent), path.resolve(target));
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

async function atomicWrite(filePath, value) {
  const temporaryPath = `${filePath}.tmp`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.renameSync(temporaryPath, filePath);
      return;
    } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 20) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

function appendEvent(parentPath, event, details = {}) {
  const eventPath = path.join(path.dirname(parentPath), 'large-job-events.jsonl');
  fs.appendFileSync(eventPath, `${JSON.stringify({ at: new Date().toISOString(), event, ...details })}\n`, 'utf8');
}

function loadParent(parentPath) {
  return JSON.parse(fs.readFileSync(parentPath, 'utf8'));
}

function loadResults(runtimeRoot, runId) {
  const filePath = path.join(runtimeRoot, 'runs', runId, 'results.json');
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function directorySizeBytes(directory) {
  if (!fs.existsSync(directory)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) total += directorySizeBytes(target);
    else if (entry.isFile()) total += fs.statSync(target).size;
  }
  return total;
}

function frozenPlan(parent) {
  if (parent.schemaVersion === 3) {
    return {
      schemaVersion: 2,
      largeJobId: parent.largeJobId,
      prepareId: parent.prepareId,
      validationMode: parent.validationMode,
      exportRunId: parent.exportRunId,
      maxItems: parent.maxItems,
      childBatchSize: parent.childBatchSize,
      maxChildBatches: parent.maxChildBatches,
      sourceArtifactHashes: parent.sourceArtifactHashes,
      preparedSourceHashes: parent.preparedSourceHashes,
      selectedProductCodes: parent.selectedProductCodes,
      batches: parent.batchPlan.map((batch) => ({
        batchId: batch.batchId,
        batchNumber: batch.batchNumber,
        productCodes: batch.productCodes,
        itemCount: batch.itemCount,
        runId: batch.runId,
        manifestPath: batch.manifestPath,
        recordPath: batch.recordPath,
      })),
    };
  }
  return {
    schemaVersion: 1,
    largeJobId: parent.largeJobId,
    prepareId: parent.prepareId,
    dryRunId: parent.dryRunId,
    exportRunId: parent.exportRunId,
    maxItems: parent.maxItems,
    childBatchSize: parent.childBatchSize,
    maxChildBatches: parent.maxChildBatches,
    sourceArtifactHashes: parent.sourceArtifactHashes,
    selectedProductCodes: parent.selectedProductCodes,
    batches: parent.batchPlan.map((batch) => ({
      batchId: batch.batchId,
      batchNumber: batch.batchNumber,
      productCodes: batch.productCodes,
      itemCount: batch.itemCount,
      runId: batch.runId,
      manifestPath: batch.manifestPath,
      recordPath: batch.recordPath,
    })),
  };
}

function isTerminalItemStatus(status) {
  return (
    TERMINAL_NON_RETRY_STATUSES.has(status) ||
    status === STATUSES.SKIPPED ||
    status === STATUSES.FAILED
  );
}

function writeManualAttentionArtifacts(parentPath, parent, items) {
  const batchByCode = new Map();
  for (const batch of parent.batchPlan) {
    for (const code of batch.productCodes) batchByCode.set(code, batch);
  }
  const attention = items
    .filter((item) => MANUAL_ATTENTION_STATUSES.has(item.status))
    .map((item) => {
      const batch = batchByCode.get(item.productCode);
      const recommendedManualAction =
        item.status === STATUSES.SAVED_UNVERIFIED
          ? '请先检查 Hotsnet 当前主图；如图片正确，无需再次上传；如不正确，再手动上传。'
          : '请在 Hotsnet 手动上传该商品图片。';
      return {
        productCode: item.productCode,
        productName: item.productName ?? item.productCode,
        localImagePath: item.imagePath ?? '',
        exportImageFilename: item.imagePath ? path.basename(item.imagePath) : '',
        status: item.status,
        saveAttempted: Boolean(item.saveAttempted),
        failureStage: item.status === STATUSES.SAVED_UNVERIFIED ? 'post_save_verification' : 'pre_save_or_upload',
        failureReason: item.errorMessage ?? '',
        remoteUrl: item.afterImageUrl ?? '',
        similarity: item.visualSimilarity ?? null,
        childBatchNumber: batch?.batchNumber ?? null,
        processedAt: item.failedAt ?? item.updatedAt ?? new Date().toISOString(),
        recommendedManualAction,
        retryAllowed: false,
        manualActionRequired: true,
      };
    });
  const directory = path.dirname(parentPath);
  const jsonPath = path.join(directory, 'manual-attention-items.json');
  const csvPath = path.join(directory, 'manual-attention-items.csv');
  fs.writeFileSync(`${jsonPath}.tmp`, `${JSON.stringify({ generatedAt: new Date().toISOString(), items: attention }, null, 2)}\n`, 'utf8');
  fs.renameSync(`${jsonPath}.tmp`, jsonPath);
  const headers = [
    'productCode',
    'productName',
    'localImagePath',
    'exportImageFilename',
    'status',
    'saveAttempted',
    'failureStage',
    'failureReason',
    'remoteUrl',
    'similarity',
    'childBatchNumber',
    'processedAt',
    'recommendedManualAction',
  ];
  const escape = (value) => {
    const text = String(value ?? '');
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const lines = [headers.join(',')];
  for (const item of attention) {
    lines.push(headers.map((header) => escape(item[header])).join(','));
  }
  fs.writeFileSync(`${csvPath}.tmp`, `${lines.join('\n')}\n`, 'utf8');
  fs.renameSync(`${csvPath}.tmp`, csvPath);
  return attention;
}

function aggregate(parent, runtimeRoot) {
  const itemsByCode = new Map();
  for (const batch of parent.batchPlan) {
    const results = loadResults(runtimeRoot, batch.runId);
    const items = results?.items ?? [];
    for (const item of items) itemsByCode.set(item.productCode, item);
    const terminal = items.filter((item) => isTerminalItemStatus(item.status));
    batch.state = results?.state ?? batch.state;
    batch.completedCount = terminal.length;
    batch.successCount = items.filter((item) => ['SUCCESS', 'MANUALLY_CONFIRMED_SUCCESS'].includes(item.status)).length;
    batch.failedCount = items.filter((item) => item.status === 'FAILED' || item.status === 'FAILED_MANUAL').length;
    batch.savedUnverifiedCount = items.filter((item) => item.status === 'SAVED_UNVERIFIED').length;
    batch.skippedCount = items.filter((item) => item.status === 'SKIPPED' || item.status === 'SKIPPED_EXISTING_SUCCESS').length;
  }
  const items = parent.selectedProductCodes.map((productCode) => itemsByCode.get(productCode) ?? {
    productCode,
    status: 'PENDING',
    saveAttempted: false,
  });
  parent.completedCount = items.filter((item) => isTerminalItemStatus(item.status)).length;
  parent.successCount = items.filter((item) => ['SUCCESS', 'MANUALLY_CONFIRMED_SUCCESS'].includes(item.status)).length;
  parent.failedCount = items.filter((item) => item.status === 'FAILED' || item.status === 'FAILED_MANUAL').length;
  parent.savedUnverifiedCount = items.filter((item) => item.status === 'SAVED_UNVERIFIED').length;
  parent.skippedCount = items.filter((item) => item.status === 'SKIPPED' || item.status === 'SKIPPED_EXISTING_SUCCESS').length;
  parent.manualAttentionCount = items.filter((item) => MANUAL_ATTENTION_STATUSES.has(item.status)).length;
  return items;
}

async function saveParent(parentPath, runtimeRoot, parent, patch = {}, event, details = {}) {
  const onDisk = fs.existsSync(parentPath) ? loadParent(parentPath) : null;
  if (onDisk?.stopRequested === true && patch.stopRequested !== false) {
    parent.stopRequested = true;
    if (patch.state === undefined) parent.state = 'STOP_REQUESTED';
  }
  Object.assign(parent, patch);
  const items = aggregate(parent, runtimeRoot);
  const elapsedMs = Math.max(0, Date.now() - Date.parse(parent.startedAt ?? parent.createdAt));
  const completedBatches = parent.batchPlan.filter((batch) => Number.isFinite(batch.durationMs) && batch.durationMs >= 0);
  parent.metrics = {
    elapsedMs,
    averageItemMs: parent.completedCount > 0 ? Math.round(elapsedMs / parent.completedCount) : 0,
    averageBatchMs: completedBatches.length > 0
      ? Math.round(completedBatches.reduce((sum, batch) => sum + batch.durationMs, 0) / completedBatches.length)
      : 0,
    estimatedRemainingMs: parent.completedCount > 0
      ? Math.round((elapsedMs / parent.completedCount) * Math.max(0, parent.totalItems - parent.completedCount))
      : 0,
    totalNavigationTimeouts: parent.metrics?.totalNavigationTimeouts ?? 0,
    totalCdnRetries: items.reduce((sum, item) => sum + Math.max(0, Number(item.cdnVerificationAttempts ?? 1) - 1), 0),
    loginWaitCount: parent.metrics?.loginWaitCount ?? 0,
    runtimeBytes: parent.metrics?.runtimeBytes ?? 0,
    maxObservedPageCount: parent.metrics?.maxObservedPageCount ?? 0,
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
  if (event) appendEvent(parentPath, event, details);
}

function validateParentPlan(parentPath, runtimeRoot, parent) {
  if (parent.schemaVersion === 3) {
    if (parent.validationMode !== 'inline-exact-match' || parent.dryRunId !== undefined) {
      throw new Error('Integrated 父任务 validationMode 不合法。');
    }
  } else if (![1, 2].includes(parent.schemaVersion) || !parent.dryRunId) {
    throw new Error('历史父任务 dryRunId 或 schemaVersion 不合法。');
  }
  const largeJobsRoot = path.join(runtimeRoot, 'large-jobs');
  if (!isWithin(largeJobsRoot, parentPath)) throw new Error('父任务路径超出 runtime large-jobs。');
  if (!Array.isArray(parent.selectedProductCodes) || parent.selectedProductCodes.length < 1 || parent.selectedProductCodes.length > MAX_LARGE_JOB_ITEMS) {
    throw new Error(`父任务商品数量必须为 1-${MAX_LARGE_JOB_ITEMS}。`);
  }
  if (new Set(parent.selectedProductCodes).size !== parent.selectedProductCodes.length) throw new Error('父任务存在重复商品编号。');
  if (!Array.isArray(parent.batchPlan) || parent.batchPlan.length < 1 || parent.batchPlan.length > MAX_CHILD_BATCHES) {
    throw new Error('父任务子批次数量不合法。');
  }
  const flattened = [];
  for (const batch of parent.batchPlan) {
    if (!Array.isArray(batch.productCodes) || batch.productCodes.length < 1 || batch.productCodes.length > MAX_UPLOAD_ITEMS) {
      throw new Error(`子批次 ${batch.batchId} 必须为 1-${MAX_UPLOAD_ITEMS} 件。`);
    }
    if (!isWithin(path.join(runtimeRoot, 'prepared'), batch.manifestPath)) throw new Error('子批次 manifest 路径不合法。');
    if (!isWithin(path.join(runtimeRoot, 'runs'), batch.recordPath)) throw new Error('子批次 evidence 路径不合法。');
    flattened.push(...batch.productCodes);
  }
  if (JSON.stringify(flattened) !== JSON.stringify(parent.selectedProductCodes)) {
    throw new Error('子批次计划与父任务商品顺序不一致。');
  }
  if (parent.childBatchCount !== parent.batchPlan.length || parent.batchPlan.length > MAX_CHILD_BATCHES) {
    throw new Error('父任务子批次数量与冻结计划不一致。');
  }
  if (parent.batchPlanPath || parent.batchPlanSha256) {
    const expected = path.join(path.dirname(parentPath), 'batch-plan.json');
    if (path.resolve(parent.batchPlanPath ?? '') !== path.resolve(expected) || !isWithin(largeJobsRoot, expected)) {
      throw new Error('父任务 batch-plan.json 路径不合法。');
    }
    if (!fs.existsSync(expected) || sha256File(expected) !== parent.batchPlanSha256) {
      throw new Error('父任务 batch-plan.json 缺失或已改变。');
    }
    if (JSON.stringify(JSON.parse(fs.readFileSync(expected, 'utf8'))) !== JSON.stringify(frozenPlan(parent))) {
      throw new Error('父任务运行计划与 batch-plan.json 不一致。');
    }
  }
}

async function createOrLoadChild(runtimeRoot, parent, batch, action) {
  const resultsPath = path.join(runtimeRoot, 'runs', batch.runId, 'results.json');
  let store;
  let items;
  if (fs.existsSync(resultsPath)) {
    store = await RunStore.load(runtimeRoot, batch.runId);
    await markInterruptedUploads(store);
    // Best-effort jobs skip SAVED_UNVERIFIED / FAILED_MANUAL / SUCCESS via selectResumeItems.
    // Historical pause-on-unverified jobs still refuse auto-resume when unsafe items remain pending after them.
    const policy = parent.itemFailurePolicy ?? 'pause-on-unverified';
    if (policy !== 'best-effort-continue') {
      const unsafe = store.document.items.some(
        (item) => item.saveAttempted === true && !['SUCCESS', 'MANUALLY_CONFIRMED_SUCCESS'].includes(item.status),
      );
      if (unsafe) throw new Error(`子批次 ${batch.batchId} 存在 saveAttempted=true 未确认项目，禁止自动恢复。`);
    }
    items = selectResumeItems(store.document.items, { retryFailed: action === 'retry-safe-failed' });
  } else {
    const preflight = await validateManifest(batch.manifestPath);
    const uploadable = preflight.items.filter((item) => !item.preflightCategory);
    if (preflight.summary.total !== batch.productCodes.length || uploadable.length !== batch.productCodes.length) {
      throw new Error(`子批次 ${batch.batchId} Preflight 未完整通过。`);
    }
    if (JSON.stringify(uploadable.map((item) => item.productCode)) !== JSON.stringify(batch.productCodes)) {
      throw new Error(`子批次 ${batch.batchId} manifest 商品顺序不一致。`);
    }
    store = await RunStore.create({
      runtimeRoot,
      mode: 'upload',
      sourceManifest: preflight.manifestPath,
      preflight: preflight.summary,
      limit: batch.productCodes.length,
      runId: batch.runId,
    });
    store.setItems(preflight.items);
    await store.save();
    items = uploadable;
  }
  await writeRunControl(runtimeRoot, batch.runId, 'run');
  const integrationPath = path.join(runtimeRoot, 'runs', batch.runId, 'integration.json');
  const existing = fs.existsSync(integrationPath) ? JSON.parse(fs.readFileSync(integrationPath, 'utf8')) : {};
  await atomicWrite(integrationPath, {
    schemaVersion: 1,
    ...existing,
    runId: batch.runId,
    prepareId: parent.prepareId,
    mode: 'upload',
    state: store.document.state,
    pid: process.pid,
    createdAt: existing.createdAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    sourceManifest: batch.manifestPath,
    selectedProductCodes: batch.productCodes,
    ...(parent.dryRunId ? { dryRunId: parent.dryRunId } : {}),
    ...(parent.schemaVersion === 3 ? {
      validationMode: parent.validationMode,
      largeJobSchemaVersion: parent.schemaVersion,
    } : {}),
    largeJobId: parent.largeJobId,
    childBatch: batch.batchNumber,
  });
  return { store, items };
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options['confirm-upload'] !== 'UPLOAD') throw new Error('父任务真实上传缺少 UPLOAD 明确授权。');
  const action = String(options.action ?? 'start');
  if (!['start', 'resume', 'retry-safe-failed'].includes(action)) throw new Error('父任务 action 不合法。');
  const runtimeRoot = path.resolve(String(options['runtime-root'] ?? ''));
  const parentPath = path.resolve(String(options['large-job'] ?? ''));
  let parent = loadParent(parentPath);
  if (parent.schemaVersion === 3) {
    // Do not open a production browser until the API has durably recorded this
    // coordinator PID. A crash after spawn but before that write stays safe.
    const deadline = Date.now() + 10_000;
    while (parent.pid !== process.pid || parent.state !== 'RUNNING') {
      if (Date.now() >= deadline) throw new Error('Integrated 启动未完成 PID 持久化；禁止进入浏览器。');
      await new Promise((resolve) => setTimeout(resolve, 25));
      parent = loadParent(parentPath);
    }
  }
  validateParentPlan(parentPath, runtimeRoot, parent);

  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();
  const adapter = new HotsnetAdapter(page, {
    productListUrl: options.url ?? DEFAULT_PRODUCT_LIST_URL,
    screenshotDirectory: path.join(path.dirname(parentPath), 'screenshots'),
    timeoutMs: numericOption(options.timeout, 30) * 1_000,
    cdnRetryCount: numericOption(options['cdn-retries'], 4),
    cdnRetryDelayMs: numericOption(options['cdn-retry-delay'], 2) * 1_000,
  });
  const itemDelayMs = numericOption(options['item-delay-ms'], 250);

  async function assertPageHealth() {
    if (!browser.isConnected() || page.isClosed()) throw new Error('上传浏览器或主要操作页面已关闭。');
    const pages = context.pages();
    parent.metrics ||= {};
    parent.metrics.maxObservedPageCount = Math.max(parent.metrics.maxObservedPageCount ?? 0, pages.length);
    for (const extraPage of pages) {
      if (extraPage !== page) await extraPage.close().catch(() => {});
    }
    if (context.pages().length !== 1) throw new Error('检测到无法关闭的额外浏览器页面，父任务已暂停。');
  }

  async function recordBrowserCheckpoint(batchNumber, loginStatus = 'AUTHENTICATED') {
    await assertPageHealth();
    const currentUrl = new URL(page.url());
    parent.browserCheckpoints ||= [];
    parent.browserCheckpoints.push({
      batchNumber,
      recordedAt: new Date().toISOString(),
      browserConnected: browser.isConnected(),
      contextUsable: !page.isClosed(),
      pageCount: context.pages().length,
      currentUrl: `${currentUrl.origin}${currentUrl.pathname}`,
      loginStatus,
    });
    parent.metrics.totalNavigationTimeouts = adapter.diagnostics?.navigationTimeouts ?? 0;
    parent.metrics.runtimeBytes = directorySizeBytes(path.dirname(parentPath)) + parent.batchPlan.reduce(
      (total, batch) => total + directorySizeBytes(batch.recordPath),
      0,
    );
  }

  try {
    await saveParent(parentPath, runtimeRoot, parent, { state: 'WAITING_FOR_LOGIN', pid: process.pid }, 'BROWSER_SESSION_OPENED');
    await adapter.open();
    const security = await adapter.waitForInitialPageState();
    if (security.isLoginPage) {
      console.log('浏览器已打开，请手动登录。父任务不会读取或保存登录凭据。');
      parent.metrics.loginWaitCount += 1;
      await adapter.waitForManualLogin(numericOption(options['login-timeout'], 600) * 1_000);
    } else if (security.hasCaptcha) {
      throw new AuthenticationPauseError('检测到非登录流程验证码，父任务已暂停。');
    }
    await saveParent(parentPath, runtimeRoot, parent, { state: 'RUNNING', pauseReason: '' }, 'LOGIN_READY');

    for (const batch of parent.batchPlan) {
      const latest = loadParent(parentPath);
      if (latest.stopRequested) {
        await saveParent(parentPath, runtimeRoot, parent, { state: 'STOPPED', pauseReason: '用户已请求安全停止。' }, 'LARGE_JOB_STOPPED');
        return;
      }
      const existing = loadResults(runtimeRoot, batch.runId);
      const batchTerminal = (items) =>
        (items ?? []).every((item) => TERMINAL_NON_RETRY_STATUSES.has(item.status) || item.status === STATUSES.SKIPPED);
      if (
        existing &&
        ['COMPLETED', 'COMPLETED_WITH_ATTENTION'].includes(existing.state) &&
        batchTerminal(existing.items)
      ) {
        batch.state = 'COMPLETED';
        continue;
      }
      const { store, items } = await createOrLoadChild(runtimeRoot, parent, batch, action);
      if (items.length === 0) {
        if (batchTerminal(store.document.items)) {
          batch.state = 'COMPLETED';
          continue;
        }
        throw new Error(`子批次 ${batch.batchId} 没有可安全恢复的项目。`);
      }
      batch.state = 'RUNNING';
      batch.startedAt ||= new Date().toISOString();
      await saveParent(parentPath, runtimeRoot, parent, {
        state: 'RUNNING',
        currentChildBatch: batch.batchNumber,
        currentProductCode: '',
      }, 'CHILD_BATCH_STARTED', { batchId: batch.batchId, runId: batch.runId });

      const result = await runBatch({
        adapter,
        store,
        mode: 'upload',
        items,
        hooks: {
          onItemStart: async (item) => {
            await assertPageHealth();
            await saveParent(parentPath, runtimeRoot, parent, { currentProductCode: item.productCode }, 'ITEM_STARTED', {
              batchId: batch.batchId,
              productCode: item.productCode,
            });
          },
          onItemUpdated: async (item) => {
            await assertPageHealth();
            parent.metrics.totalNavigationTimeouts = adapter.diagnostics?.navigationTimeouts ?? 0;
            await saveParent(parentPath, runtimeRoot, parent, {}, 'ITEM_CHECKPOINT', {
              batchId: batch.batchId,
              productCode: item.productCode,
            });
            await page.waitForTimeout(itemDelayMs);
          },
        },
      });
      batch.state = result.state;
      batch.finishedAt = new Date().toISOString();
      const bestEffort = (parent.itemFailurePolicy ?? 'pause-on-unverified') === 'best-effort-continue';
      const batchDone =
        ['COMPLETED', 'COMPLETED_WITH_ATTENTION'].includes(result.state) &&
        result.items.every(
          (item) => TERMINAL_NON_RETRY_STATUSES.has(item.status) || item.status === STATUSES.SKIPPED,
        );
      if (batchDone) {
        batch.state = 'COMPLETED';
        batch.checkpointAt = new Date().toISOString();
        batch.durationMs = Math.max(0, Date.parse(batch.checkpointAt) - Date.parse(batch.startedAt));
        await recordBrowserCheckpoint(batch.batchNumber);
        await saveParent(parentPath, runtimeRoot, parent, { currentProductCode: '' }, 'CHILD_BATCH_CHECKPOINT', {
          batchId: batch.batchId,
          runId: batch.runId,
        });
        if (loadParent(parentPath).stopRequested) {
          await saveParent(parentPath, runtimeRoot, parent, { state: 'STOPPED', pauseReason: '用户已请求安全停止。', currentProductCode: '' }, 'LARGE_JOB_STOPPED');
          return;
        }
        continue;
      }
      if (result.state === 'STOPPED_SAFELY') {
        await saveParent(parentPath, runtimeRoot, parent, { state: 'STOPPED', pauseReason: '用户已请求安全停止。', currentProductCode: '' }, 'LARGE_JOB_STOPPED');
        return;
      }
      if (result.state === 'PAUSED_AUTHENTICATION') {
        parent.metrics.loginWaitCount += 1;
        await recordBrowserCheckpoint(batch.batchNumber, 'WAITING_FOR_LOGIN').catch(() => {});
        await saveParent(parentPath, runtimeRoot, parent, { state: 'WAITING_FOR_LOGIN', pauseReason: result.pauseReason ?? '登录失效。' }, 'LOGIN_REQUIRED');
        return;
      }
      if (!bestEffort) {
        const unsafe = result.items.some(
          (item) =>
            item.status === STATUSES.SAVED_UNVERIFIED ||
            (item.saveAttempted === true && item.status !== STATUSES.SUCCESS),
        );
        await saveParent(parentPath, runtimeRoot, parent, {
          state: unsafe ? 'NEEDS_ATTENTION' : 'PAUSED',
          pauseReason: result.pauseReason || `子批次 ${batch.batchId} 未安全完成。`,
        }, unsafe ? 'SAVED_UNVERIFIED_PAUSE' : 'CHILD_BATCH_PAUSED', { batchId: batch.batchId });
        return;
      }
      // Best-effort: unexpected child state — treat as fatal only when structural.
      await saveParent(parentPath, runtimeRoot, parent, {
        state: 'FAILED_FATAL',
        pauseReason: result.pauseReason || `子批次 ${batch.batchId} 无法安全继续。`,
      }, 'LARGE_JOB_FATAL', { batchId: batch.batchId });
      return;
    }

    if (loadParent(parentPath).stopRequested) {
      await saveParent(parentPath, runtimeRoot, parent, { state: 'STOPPED', pauseReason: '用户已请求安全停止。', currentProductCode: '' }, 'LARGE_JOB_STOPPED');
      return;
    }
    const allItems = aggregate(parent, runtimeRoot);
    const attentionItems = writeManualAttentionArtifacts(parentPath, parent, allItems);
    const finalState = attentionItems.length > 0 ? 'COMPLETED_WITH_ATTENTION' : 'COMPLETED';
    await saveParent(parentPath, runtimeRoot, parent, {
      state: finalState,
      currentChildBatch: parent.childBatchCount,
      currentProductCode: '',
      finishedAt: new Date().toISOString(),
      pauseReason: '',
      manualAttentionCount: attentionItems.length,
      manualAttentionJsonPath: path.join(path.dirname(parentPath), 'manual-attention-items.json'),
      manualAttentionCsvPath: path.join(path.dirname(parentPath), 'manual-attention-items.csv'),
    }, finalState === 'COMPLETED_WITH_ATTENTION' ? 'LARGE_JOB_COMPLETED_WITH_ATTENTION' : 'LARGE_JOB_COMPLETED');
  } catch (error) {
    const items = aggregate(parent, runtimeRoot);
    const bestEffort = (parent.itemFailurePolicy ?? 'pause-on-unverified') === 'best-effort-continue';
    const unsafe = items.some((item) => item.saveAttempted === true && !['SUCCESS', 'MANUALLY_CONFIRMED_SUCCESS'].includes(item.status));
    const hasCompletedWrite = items.some((item) =>
      item.saveAttempted === true && ['SUCCESS', 'MANUALLY_CONFIRMED_SUCCESS'].includes(item.status),
    );
    const authentication = error instanceof AuthenticationPauseError;
    await saveParent(parentPath, runtimeRoot, parent, {
      state: authentication
        ? 'WAITING_FOR_LOGIN'
        : bestEffort
          ? 'FAILED_FATAL'
          : unsafe
            ? 'NEEDS_ATTENTION'
            : hasCompletedWrite
              ? 'PAUSED'
              : 'FAILED_BEFORE_WRITE',
      pauseReason: error.message,
    }, 'LARGE_JOB_ERROR', { error: error.message });
    if (!authentication) throw error;
  } finally {
    if (browser.isConnected()) {
      const contextClosed = await context.close().then(() => true).catch(() => false);
      const browserClosed = await browser.close().then(() => true).catch(() => false);
      if (!contextClosed || !browserClosed) {
        appendEvent(parentPath, 'BROWSER_CLOSE_WARNING', { contextClosed, browserClosed });
      }
    }
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
