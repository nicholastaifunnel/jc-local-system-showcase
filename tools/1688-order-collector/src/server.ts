import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { URL } from 'node:url';
import { loadConfig } from './config.js';
import { OrderCollector, type CollectorRunMode } from './collector.js';
import { CollectorDatabase } from './database.js';
import { acquireProcessLock } from './lock.js';
import { deletePreviewedFailures, ensureCollectorDirs } from './storage.js';
import { collectorHtml } from './ui.js';
import {
  buildReviewOrderDetailUrl,
  reviewActionPolicy
} from './review-actions.js';
import {
  createWindowsExplorerLauncher,
  DirectoryActionError,
  openAllowedCollectorDirectory,
  type DirectoryLauncher
} from './directory-actions.js';
import { resolvePrintDiagnosticDirectory } from './print-diagnostics.js';

function json(response: http.ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify(body));
}

async function readJson(request: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export interface CollectorServerOptions {
  directoryLauncher?: DirectoryLauncher;
}

export async function startCollectorServer(options: CollectorServerOptions = {}): Promise<{
  server: http.Server;
  collector: OrderCollector;
  database: CollectorDatabase;
  close(): Promise<void>;
}> {
  const config = loadConfig();
  ensureCollectorDirs(config.paths);
  const processLock = acquireProcessLock(path.join(config.paths.locks, 'collector.lock'));
  const database = new CollectorDatabase(config.paths.db);
  const interruptedRuns = database.interruptUnfinishedRuns();
  if (interruptedRuns.length > 0) {
    database.setMeta('last_interrupted_run_count', String(interruptedRuns.length));
  }
  const legacyMigration = database.migrateLegacyProcessedHistory();
  if (!legacyMigration.alreadyApplied) {
    database.setMeta('last_legacy_migration_count', String(legacyMigration.migrated));
  }
  const collector = new OrderCollector(config, database);
  const directoryLauncher = options.directoryLauncher ?? (
    process.env.COLLECTOR_DISABLE_SHELL_OPEN === '1'
      ? async () => {
          throw new DirectoryActionError(
            'WINDOWS_EXPLORER_START_FAILED',
            '无法打开Windows文件资源管理器，请稍后重试。'
          );
        }
      : createWindowsExplorerLauncher()
  );
  let cleanupPreview: { token: string; files: string[]; bytes: number } | null = null;
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', `http://127.0.0.1:${config.port}`);
    try {
      if (request.method === 'GET' && url.pathname === '/') {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(collectorHtml());
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/health') {
        json(response, 200, {
          service: 'jc-1688-order-collector',
          ok: true,
          buildCommit: config.buildCommit
        });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/status') {
        const storedOrders = database.listOrders();
        const diagnosticPolicies = collector.printDiagnosticPolicies(storedOrders);
        const orders = storedOrders.map((order) => {
          const diagnostic = diagnosticPolicies.get(order.order_number)!;
          return {
            ...order,
            ...reviewActionPolicy(order),
            diagnostic_eligible: diagnostic.eligible,
            diagnostic_error: diagnostic.error,
            diagnostic_result: diagnostic.latest ? {
              outputDirectory: diagnostic.latest.outputDirectory,
              summaryText: diagnostic.latest.summaryText,
              stable: diagnostic.latest.stable,
              mismatchReasons: diagnostic.latest.mismatchReasons
            } : null,
            system_order_folder_state: order.system_order_folder
              ? fs.existsSync(path.join(config.systemOrderRoot, order.system_order_folder))
                ? 'PRESENT'
                : 'MOVED_OR_MISSING'
              : null
          };
        });
        json(response, 200, { runtime: collector.snapshot(), orders });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/start') {
        const body = await readJson(request);
        const requested = String(body.mode ?? 'collect');
        const mode: CollectorRunMode = requested === 'scan-only' ? 'scan-only'
          : requested === 'one-order' ? 'one-order'
          : requested === 'retry-failed' ? 'retry-failed'
          : 'collect';
        json(response, 202, collector.start(mode));
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/pause') {
        collector.pause();
        json(response, 200, { ok: true });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/resume') {
        collector.resume();
        json(response, 200, { ok: true });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/open-1688') {
        await collector.open1688();
        json(response, 200, { ok: true });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/test/fake-login' && process.env.COLLECTOR_TEST_MODE === '1') {
        const body = await readJson(request);
        const account = encodeURIComponent(String(body.account ?? 'ACCOUNT_A'));
        const { listPage } = await collector.browser.open();
        await listPage.goto(`${config.baseUrl}/fake/login?account=${account}`, { waitUntil: 'domcontentloaded' });
        json(response, 200, { ok: true });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/open-staging') {
        await directoryLauncher(config.paths.staging);
        json(response, 200, { ok: true });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/open-system-orders') {
        const result = await openAllowedCollectorDirectory({
          kind: 'SYSTEM_ORDER_ROOT',
          systemOrderRoot: config.systemOrderRoot
        }, directoryLauncher);
        json(response, 200, result);
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/clear-completed-logs') {
        const result = database.db.prepare(`
          DELETE FROM events WHERE run_id IN (SELECT run_id FROM runs WHERE finished_at IS NOT NULL)
        `).run();
        json(response, 200, { deleted: result.changes });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/failures/preview') {
        const preview = collector.cleanupPreview();
        cleanupPreview = { token: `${Date.now()}-${Math.random().toString(16).slice(2)}`, ...preview };
        json(response, 200, { token: cleanupPreview.token, count: preview.files.length, bytes: preview.bytes });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/failures/confirm') {
        const body = await readJson(request);
        if (!cleanupPreview || body.token !== cleanupPreview.token) throw new Error('CLEANUP_CONFIRMATION_INVALID');
        const deleted = deletePreviewedFailures(config.paths.failures, cleanupPreview.files);
        cleanupPreview = null;
        json(response, 200, { deleted });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/order/action') {
        const body = await readJson(request);
        const orderNumber = String(body.orderNumber ?? '');
        const order = database.getOrder(orderNumber);
        if (!order) throw new Error('ORDER_NOT_FOUND');
        let message = '';
        if (body.action === 'ignore') {
          database.setManualIgnored(orderNumber, true);
          database.event(null, orderNumber, 'MANUAL_IGNORE_SET', JSON.stringify({
            reason: String(body.reason ?? '用户在订单详情中确认人工忽略'),
            at: new Date().toISOString()
          }));
          message = '订单已标记为人工忽略。';
        } else if (body.action === 'unignore') {
          database.setManualIgnored(orderNumber, false);
          database.event(null, orderNumber, 'MANUAL_IGNORE_CLEARED', JSON.stringify({
            reason: String(body.reason ?? '用户取消人工忽略'),
            at: new Date().toISOString()
          }));
          message = '已取消人工忽略。';
        } else if ([
          'retry-snapshot-images',
          'retry-pdf-publish',
          'retry-manifest-publish',
          'republish-system-order'
        ].includes(String(body.action))) {
          const policy = reviewActionPolicy(order);
          const requestedScope = body.action === 'retry-snapshot-images'
            ? 'IMAGES_AND_PUBLISH'
            : body.action === 'retry-pdf-publish'
            ? 'PDF_AND_PUBLISH'
            : body.action === 'retry-manifest-publish'
              ? 'MANIFEST_AND_PUBLISH'
              : 'PUBLISH_ONLY';
          if (!policy.retryable || policy.retryScope !== requestedScope) {
            throw new Error('ORDER_RETRY_NOT_ALLOWED');
          }
          if (requestedScope === 'IMAGES_AND_PUBLISH' && body.confirmSnapshot !== 'CONFIRMED') {
            throw new Error('SNAPSHOT_RECOVERY_CONFIRMATION_REQUIRED');
          }
          const started = collector.start('rescan-order', orderNumber);
          if (!started.accepted) throw new Error('COLLECTOR_ALREADY_RUNNING');
          const eventType = requestedScope === 'IMAGES_AND_PUBLISH'
            ? 'SNAPSHOT_IMAGE_RECOVERY_REQUESTED'
            : requestedScope === 'PDF_AND_PUBLISH'
            ? 'PDF_PUBLISH_RETRY_REQUESTED'
            : requestedScope === 'MANIFEST_AND_PUBLISH'
              ? 'MANIFEST_PUBLISH_RETRY_REQUESTED'
              : 'SYSTEM_ORDER_REPUBLISH_REQUESTED';
          database.event(started.runId, orderNumber, eventType, JSON.stringify({
            scope: policy.retryScope,
            at: new Date().toISOString()
          }));
          message = requestedScope === 'IMAGES_AND_PUBLISH'
            ? '已开始仅恢复此订单的缺失图片；现有图片和 PDF 将校验复用，再次失败后请停止。'
            : requestedScope === 'PDF_AND_PUBLISH'
            ? '已开始重试 PDF 与发布；现有图片不会重新下载。'
            : requestedScope === 'MANIFEST_AND_PUBLISH'
              ? '已开始重试 Manifest 与发布；现有图片和 PDF 不会重新生成。'
              : '已开始重新发布系统订单；现有图片、PDF 与 Manifest 不会重新生成。';
        }
        else if (body.action === 'export-print-diagnostic') {
          const result = await collector.exportPrintDiagnostic(orderNumber);
          json(response, 200, {
            ok: true,
            message: `诊断包已生成：\n${result.outputDirectory}`,
            result: {
              outputDirectory: result.outputDirectory,
              summaryText: result.summaryText,
              stable: result.stable,
              mismatchReasons: result.mismatchReasons
            }
          });
          return;
        }
        else if (body.action === 'open-diagnostic-folder') {
          const diagnostic = collector.latestPrintDiagnostic(orderNumber);
          if (!diagnostic) throw new Error('PRINT_DIAGNOSTIC_NOT_FOUND');
          const target = resolvePrintDiagnosticDirectory(
            config.paths.runtime,
            diagnostic.outputDirectory
          );
          await directoryLauncher(target);
          json(response, 200, {
            ok: true,
            message: '已打开脱敏打印页诊断文件夹。'
          });
          return;
        }
        else if (body.action === 'open-folder') {
          const result = await openAllowedCollectorDirectory({
            kind: 'ORDER',
            systemOrderRoot: config.systemOrderRoot,
            stagingRoot: config.paths.staging,
            failuresRoot: config.paths.failures,
            orderNumber,
            systemOrderNumber: order.system_order_number,
            systemOrderFolder: order.system_order_folder
          }, directoryLauncher);
          json(response, 200, result);
          return;
        } else if (body.action === 'open-remote') {
          const page = await collector.browser.pageForWork();
          const detailUrl = buildReviewOrderDetailUrl({
            baseUrl: config.baseUrl,
            orderNumber
          });
          await collector.browser.safeNavigate(page, detailUrl, 'ORDER_DETAIL', '订单详情');
          await page.bringToFront();
          message = '已在 1688 专用窗口打开订单详情。';
        } else throw new Error('ORDER_ACTION_NOT_ALLOWED');
        json(response, 200, { ok: true, message });
        return;
      }
      json(response, 404, { error: 'NOT_FOUND' });
    } catch (error) {
      if (error instanceof DirectoryActionError) {
        json(response, error.code === 'WINDOWS_EXPLORER_START_FAILED' ? 500 : 400, {
          ok: false,
          code: error.code,
          message: error.userMessage
        });
        return;
      }
      json(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') reject(new Error(`端口 ${config.port} 已被占用，Collector 已停止。`));
      else reject(error);
    });
    server.listen(config.port, '127.0.0.1', resolve);
  }).catch((error) => {
    database.close();
    processLock.release();
    throw error;
  });
  const close = async () => {
    await collector.shutdown();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    database.close();
    processLock.release();
  };
  const shutdown = () => void close().finally(() => process.exit(0));
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  return { server, collector, database, close };
}
