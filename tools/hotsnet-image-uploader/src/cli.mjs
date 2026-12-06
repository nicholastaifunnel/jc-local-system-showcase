#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import {
  DEFAULT_PRODUCT_LIST_URL,
  MAX_UPLOAD_ITEMS,
  STATUSES,
} from './constants.mjs';
import { AuthenticationPauseError } from './errors.mjs';
import { validateManifest } from './manifest.mjs';
import { HotsnetAdapter } from './adapters/hotsnet-adapter.mjs';
import { acquireRunLock, RunStore, writeRunControl } from './run-store.mjs';
import { markInterruptedUploads, runBatch, selectResumeItems } from './runner.mjs';
import { createReconciliation } from './reconciliation-store.mjs';
import { HotsnetReadOnlyVerifier } from './adapters/hotsnet-readonly-verifier.mjs';
import { VerificationStore } from './verification-store.mjs';
import { runExistingVerification } from './verify-existing-runner.mjs';

const sourceDirectory = path.dirname(fileURLToPath(import.meta.url));
const toolRoot = path.resolve(sourceDirectory, '..');
const projectRoot = path.resolve(toolRoot, '..', '..');

function parseArguments(argv) {
  const [command = 'help', ...rest] = argv;
  const options = {};
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index];
    if (!argument.startsWith('--')) continue;
    const key = argument.slice(2);
    const next = rest[index + 1];
    if (!next || next.startsWith('--')) {
      options[key] = true;
    } else {
      options[key] = next;
      index += 1;
    }
  }
  return { command, options };
}

function printUsage() {
  console.log(`
JC Local System - Hotsnet 图片上传器 Phase 1

Preflight（不打开浏览器）：
  node src/cli.mjs preflight --manifest <manifest.csv|json> [--image-dir <目录>]

Dry Run（默认模式，不选择图片、不保存）：
  node src/cli.mjs run --manifest <manifest.csv|json> --dry-run

真实上传（最多 10 件，必须显式确认）：
  node src/cli.mjs run --manifest <manifest.csv|json> --upload --confirm-upload UPLOAD

恢复运行：
  node src/cli.mjs resume --run-id <runId>
  node src/cli.mjs resume --run-id <runId> --retry-failed

暂停、继续或安全停止：
  node src/cli.mjs control --run-id <runId> --action pause|run|stop

写入独立人工核对记录（不修改 results）：
  node src/cli.mjs reconcile --run-id <runId> --input <manual-reconciliation.json>

只读验证现有商品列表主图（不进入编辑页、不上传、不保存）：
  node src/cli.mjs verify-existing --manifest <manifest.csv|json>
`);
}

function runtimeRootFrom(options) {
  return path.resolve(options['runtime-root'] ?? path.join(projectRoot, 'runtime'));
}

function printPreflight(summary) {
  console.log('Preflight 结果：');
  console.log(`  总记录：${summary.total}`);
  console.log(`  可上传：${summary.uploadable}`);
  console.log(`  缺少图片：${summary.missingImage}`);
  console.log(`  重复编号：${summary.duplicateProductCode}`);
  console.log(`  格式错误：${summary.invalidFormat}`);
  console.log(`  空商品编号：${summary.invalidProductCode}`);
  console.log(`  同编号多张图片：${summary.multipleImages}`);
}

function assertUploadAuthorization(mode, options) {
  if (mode !== 'upload') return;
  if (options['confirm-upload'] !== 'UPLOAD') {
    throw new Error('真实上传必须同时提供 --upload --confirm-upload UPLOAD。');
  }
}

function numericOption(value, fallback) {
  if (value === undefined) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`无效数字参数：${value}`);
  return parsed;
}

function safeIdOption(value, label) {
  if (value === undefined) return undefined;
  const text = String(value);
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{5,79}$/.test(text)) {
    throw new Error(`${label} 格式不合法。`);
  }
  return text;
}

async function launchAndRun(store, mode, items, options) {
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();
  const adapter = new HotsnetAdapter(page, {
    productListUrl: options.url ?? DEFAULT_PRODUCT_LIST_URL,
    screenshotDirectory: store.screenshotDirectory,
    timeoutMs: numericOption(options.timeout, 30) * 1_000,
    cdnRetryCount: numericOption(options['cdn-retries'], 4),
    cdnRetryDelayMs: numericOption(options['cdn-retry-delay'], 2) * 1_000,
  });

  try {
    await adapter.open();
    const security = await adapter.waitForInitialPageState();
    if (security.isLoginPage) {
      console.log(
        '浏览器已打开，请手动完成登录和登录页验证码；工具不会读取、填写或保存登录凭据。',
      );
      await adapter.waitForManualLogin(numericOption(options['login-timeout'], 300) * 1_000);
    } else if (security.hasCaptcha) {
      throw new AuthenticationPauseError('检测到非登录流程验证码，未继续自动化。');
    }
    const result = await runBatch({ adapter, store, mode, items });
    console.log(`运行状态：${result.state}`);
    if (options['keep-browser-open'] && result.state === 'COMPLETED') {
      console.log('运行已完成；浏览器将保持在当前商品列表页，直到用户手动关闭。');
      await new Promise((resolve) => browser.once('disconnected', resolve));
    }
  } catch (error) {
    if (error instanceof AuthenticationPauseError) {
      await store.updateRun({ state: 'PAUSED_AUTHENTICATION', pauseReason: error.message });
      console.error(error.message);
      return;
    }
    await store.updateRun({ state: 'FAILED_TO_START', pauseReason: error.message });
    throw error;
  } finally {
    if (browser.isConnected()) {
      await context.close().catch(() => {});
      await browser.close().catch(() => {});
    }
  }
}

async function runNew(options) {
  if (!options.manifest) throw new Error('缺少 --manifest。');
  if (options.upload && options['dry-run']) {
    throw new Error('--upload 与 --dry-run 不能同时使用。');
  }
  const mode = options.upload ? 'upload' : 'dry-run';
  assertUploadAuthorization(mode, options);
  const preflight = await validateManifest(options.manifest, { imageDir: options['image-dir'] });
  printPreflight(preflight.summary);

  const uploadable = preflight.items.filter((item) => !item.preflightCategory);
  const requestedLimit = numericOption(options.limit, mode === 'upload' ? MAX_UPLOAD_ITEMS : uploadable.length || 1);
  if (mode === 'upload' && requestedLimit > MAX_UPLOAD_ITEMS) {
    throw new Error(`Phase 1 真实上传上限为 ${MAX_UPLOAD_ITEMS} 件。`);
  }
  if (mode === 'upload' && uploadable.length > requestedLimit) {
    throw new Error(
      `Manifest 有 ${uploadable.length} 件可上传，超过本次 limit=${requestedLimit}；请拆分 manifest，禁止静默截断。`,
    );
  }

  const store = await RunStore.create({
    runtimeRoot: runtimeRootFrom(options),
    mode,
    sourceManifest: preflight.manifestPath,
    preflight: preflight.summary,
    limit: requestedLimit,
    runId: safeIdOption(options['run-id'], 'runId'),
  });
  store.setItems(preflight.items);
  await store.save();
  console.log(`runId：${store.document.runId}`);
  console.log(`结果目录：${store.runDirectory}`);

  const items = uploadable.slice(0, requestedLimit);
  if (items.length === 0) {
    await store.updateRun({ state: 'COMPLETED', finishedAt: new Date().toISOString() });
    console.log('没有通过 Preflight 的项目，未打开浏览器。');
    return;
  }
  const releaseLock = await acquireRunLock(store.runDirectory);
  try {
    await launchAndRun(store, mode, items, options);
  } finally {
    await releaseLock();
  }
}

async function resumeRun(options) {
  if (!options['run-id']) throw new Error('缺少 --run-id。');
  const store = await RunStore.load(runtimeRootFrom(options), options['run-id']);
  const mode = store.document.mode;
  assertUploadAuthorization(mode, options);
  const releaseLock = await acquireRunLock(store.runDirectory);
  try {
    await markInterruptedUploads(store);
    const items = selectResumeItems(store.document.items, {
      retryFailed: Boolean(options['retry-failed']),
    });
    if (options['retry-failed']) {
      const blocked = store.document.items.filter(
        (item) =>
          item.status === STATUSES.SAVED_UNVERIFIED ||
          (item.status === STATUSES.FAILED && item.saveAttempted),
      );
      if (blocked.length) {
        console.log(`有 ${blocked.length} 件曾点击保存，基于防重复写入规则不会自动重试。`);
      }
    }
    if (items.length === 0) {
      console.log('没有符合恢复条件的项目。SUCCESS 项目始终跳过。');
      return;
    }
    await launchAndRun(store, mode, items, options);
  } finally {
    await releaseLock();
  }
}

async function verifyExisting(options) {
  if (!options.manifest) throw new Error('缺少 --manifest。');
  const preflight = await validateManifest(options.manifest, { imageDir: options['image-dir'] });
  printPreflight(preflight.summary);
  if (preflight.summary.uploadable !== preflight.summary.total) {
    throw new Error('只读验证要求 manifest 全部通过 Preflight。');
  }
  const items = preflight.items.filter((item) => !item.preflightCategory);
  const store = await VerificationStore.create({
    runtimeRoot: runtimeRootFrom(options),
    sourceManifest: preflight.manifestPath,
    items,
    verificationId: safeIdOption(options['verification-id'], 'verificationId'),
  });
  console.log(`verificationId：${store.document.verificationId}`);
  console.log(`验证目录：${store.verificationDirectory}`);

  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();
  const verifier = new HotsnetReadOnlyVerifier(page, {
    productListUrl: options.url ?? DEFAULT_PRODUCT_LIST_URL,
    screenshotDirectory: store.screenshotDirectory,
    timeoutMs: numericOption(options.timeout, 30) * 1_000,
    cdnRetryCount: numericOption(options['cdn-retries'], 4),
    cdnRetryDelayMs: numericOption(options['cdn-retry-delay'], 2) * 1_000,
  });
  try {
    await verifier.open();
    const security = await verifier.waitForInitialPageState();
    if (security.isLoginPage) {
      console.log('浏览器已打开，请手动登录；只读验证不会读取或保存登录凭据。');
      await verifier.waitForManualLogin(numericOption(options['login-timeout'], 300) * 1_000);
    } else if (security.hasCaptcha) {
      throw new AuthenticationPauseError('检测到非登录流程验证码，只读验证已停止。');
    }
    const result = await runExistingVerification({ verifier, store, items });
    console.log(`只读验证状态：${result.state}`);
  } catch (error) {
    await store.updateRun({
      state: error instanceof AuthenticationPauseError ? 'PAUSED_AUTHENTICATION' : 'FAILED_TO_START',
      errorMessage: error.message,
      finishedAt: new Date().toISOString(),
    });
    throw error;
  } finally {
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

async function main() {
  const { command, options } = parseArguments(process.argv.slice(2));
  if (command === 'help' || options.help) {
    printUsage();
    return;
  }
  if (command === 'preflight') {
    if (!options.manifest) throw new Error('缺少 --manifest。');
    const preflight = await validateManifest(options.manifest, {
      imageDir: options['image-dir'],
    });
    if (options.json) {
      console.log(JSON.stringify(preflight));
      return;
    }
    printPreflight(preflight.summary);
    for (const item of preflight.items.filter((entry) => entry.preflightCategory)) {
      console.log(`  [${item.status}] ${item.productCode || '(空编号)'}：${item.errorMessage}`);
    }
    return;
  }
  if (command === 'run') {
    await runNew(options);
    return;
  }
  if (command === 'resume') {
    await resumeRun(options);
    return;
  }
  if (command === 'control') {
    if (!options['run-id']) throw new Error('缺少 --run-id。');
    if (!['pause', 'run', 'stop'].includes(options.action)) {
      throw new Error('--action 必须是 pause、run 或 stop。');
    }
    const controlPath = await writeRunControl(
      runtimeRootFrom(options),
      options['run-id'],
      options.action,
    );
    console.log(`运行控制已写入：${controlPath}`);
    return;
  }
  if (command === 'reconcile') {
    if (!options['run-id']) throw new Error('缺少 --run-id。');
    if (!options.input) throw new Error('缺少 --input。');
    const runDirectory = path.resolve(
      runtimeRootFrom(options),
      'runs',
      options['run-id'],
    );
    const parsed = JSON.parse(await readFile(path.resolve(options.input), 'utf8'));
    const entries = Array.isArray(parsed) ? parsed : parsed.entries;
    if (!Array.isArray(entries)) throw new Error('人工核对输入必须是数组或包含 entries 数组。');
    const output = await createReconciliation(runDirectory, entries);
    console.log(`reconciliation.json：${output.reconciliationJsonPath}`);
    console.log(`reconciliation.csv：${output.reconciliationCsvPath}`);
    return;
  }
  if (command === 'verify-existing') {
    await verifyExisting(options);
    return;
  }
  throw new Error(`未知命令：${command}`);
}

main().catch((error) => {
  console.error(`错误：${error.message}`);
  process.exitCode = 1;
});
