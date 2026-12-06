import path from 'node:path';
import { readBuildCommit } from './build-info.js';

export interface CollectorPaths {
  root: string;
  profile: string;
  db: string;
  staging: string;
  metadata: string;
  partial: string;
  failures: string;
  runtime: string;
  locks: string;
  logs: string;
}

export interface CollectorConfig {
  buildCommit: string;
  port: number;
  baseUrl: string;
  orderListUrl: string;
  dataRoot: string;
  jcDatabasePath: string;
  systemOrderRoot: string;
  systemOrderIndexPath: string;
  paths: CollectorPaths;
  headless: boolean;
  failureRetentionDays: number;
  scanDays: number;
  timezone: 'Asia/Kuala_Lumpur';
  targetPageSize: 100;
  fallbackPageSize: 50;
  pollIntervalMs: number;
  orderListTimeoutMs: number;
  pageSizeTimeoutMs: number;
  pageNavigationTimeoutMs: number;
  orderDetailTimeoutMs: number;
  snapshotTimeoutMs: number;
  printPageTimeoutMs: number;
  imageDownloadTimeoutMs: number;
}

function validPort(value: string | undefined): number {
  const port = Number(value ?? '3858');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('1688_COLLECTOR_PORT 必须是 1-65535 的整数');
  }
  return port;
}

function positiveMs(value: string | undefined, fallback: number): number {
  const milliseconds = Number(value ?? fallback);
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) throw new Error('Collector timeout 必须是正数');
  return milliseconds;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): CollectorConfig {
  const dataRoot = path.resolve(env.COLLECTOR_DATA_ROOT ?? 'C:\\jc-local-system\\data\\1688-order-collector');
  const systemOrderRoot = path.resolve(
    env.SYSTEM_ORDER_ROOT ?? 'C:\\Users\\HP\\Desktop\\JC SYSTEM 订单\\系统订单'
  );
  const baseUrl = (env.COLLECTOR_1688_BASE_URL ?? 'https://trade.1688.com').replace(/\/$/, '');
  const defaultOrderListUrl = 'https://air.1688.com/app/ctf-page/trade-order-list/buyer-order-list.html';
  const root = dataRoot;
  return {
    buildCommit: readBuildCommit(env),
    port: validPort(env['1688_COLLECTOR_PORT']),
    baseUrl,
    orderListUrl: env.COLLECTOR_ORDER_LIST_URL ?? defaultOrderListUrl,
    dataRoot,
    jcDatabasePath: path.resolve(
      env.COLLECTOR_JC_DATABASE_PATH ?? path.join(dataRoot, '..', 'jc-local.db')
    ),
    systemOrderRoot,
    systemOrderIndexPath: path.join(dataRoot, '.jc-system-order-index.json'),
    paths: {
      root,
      profile: path.join(root, 'profile'),
      db: path.join(root, 'collector.db'),
      staging: path.join(root, 'staging'),
      metadata: path.join(root, 'metadata'),
      partial: path.join(root, 'partial'),
      failures: path.join(root, 'failures'),
      runtime: path.join(root, 'runtime'),
      locks: path.join(root, 'locks'),
      logs: path.join(root, 'logs')
    },
    headless: env.COLLECTOR_HEADLESS === '1',
    failureRetentionDays: 14,
    scanDays: 7,
    timezone: 'Asia/Kuala_Lumpur',
    targetPageSize: 100,
    fallbackPageSize: 50,
    pollIntervalMs: positiveMs(env.COLLECTOR_POLL_INTERVAL_MS, 1_000),
    orderListTimeoutMs: positiveMs(env.COLLECTOR_ORDER_LIST_TIMEOUT_MS, 30_000),
    pageSizeTimeoutMs: positiveMs(env.COLLECTOR_PAGE_SIZE_TIMEOUT_MS, 30_000),
    pageNavigationTimeoutMs: positiveMs(env.COLLECTOR_PAGE_NAVIGATION_TIMEOUT_MS, 30_000),
    orderDetailTimeoutMs: positiveMs(env.COLLECTOR_ORDER_DETAIL_TIMEOUT_MS, 30_000),
    snapshotTimeoutMs: positiveMs(env.COLLECTOR_SNAPSHOT_TIMEOUT_MS, 30_000),
    printPageTimeoutMs: positiveMs(env.COLLECTOR_PRINT_PAGE_TIMEOUT_MS, 30_000),
    imageDownloadTimeoutMs: positiveMs(env.COLLECTOR_IMAGE_DOWNLOAD_TIMEOUT_MS, 45_000)
  };
}
