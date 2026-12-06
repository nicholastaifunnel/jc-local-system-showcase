import path from 'path';
import fs from 'fs';

export const PROJECT_ROOT = path.resolve(process.cwd());
const PRODUCTION_DATA_ROOT = path.join(PROJECT_ROOT, 'data');
const testDbPath = process.env.TEST_DB_PATH?.trim();
const testStoragePath = process.env.TEST_STORAGE_PATH?.trim();

function isWithin(parent: string, target: string): boolean {
  const relative = path.relative(parent, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

if ((testDbPath && !testStoragePath) || (!testDbPath && testStoragePath)) {
  throw new Error('测试必须同时显式提供 TEST_DB_PATH 和 TEST_STORAGE_PATH；禁止回退到正式资料。');
}

if (testDbPath && testStoragePath) {
  const resolvedDb = path.resolve(testDbPath);
  const resolvedStorage = path.resolve(testStoragePath);
  const productionDb = path.join(PRODUCTION_DATA_ROOT, 'jc-local.db');
  if (resolvedDb === productionDb || isWithin(PRODUCTION_DATA_ROOT, resolvedDb)) {
    throw new Error('TEST_DB_PATH 指向正式数据目录，已拒绝执行。');
  }
  if (resolvedStorage === PRODUCTION_DATA_ROOT || isWithin(PRODUCTION_DATA_ROOT, resolvedStorage)) {
    throw new Error('TEST_STORAGE_PATH 指向正式 storage，已拒绝执行。');
  }
}

export const DATA_ROOT = process.env.JC_LOCAL_DATA_ROOT
  ? path.resolve(process.env.JC_LOCAL_DATA_ROOT)
  : testDbPath
    ? path.dirname(path.resolve(testDbPath))
    : PRODUCTION_DATA_ROOT;
export const DB_PATH = testDbPath ? path.resolve(testDbPath) : path.join(DATA_ROOT, 'jc-local.db');
export const FILES_ROOT = testStoragePath ? path.resolve(testStoragePath) : path.join(DATA_ROOT, 'files');
export const PDF_DIR = path.join(FILES_ROOT, 'pdfs');
export const IMAGE_DIR = path.join(FILES_ROOT, 'images');
export const SOURCE_IMAGE_DIR = path.join(FILES_ROOT, 'source-images');
export const SHIPMENT_DIR = path.join(FILES_ROOT, 'shipments');
export const EXPORT_DIR = path.join(DATA_ROOT, 'exports');
export const BACKUP_DB_DIR = path.join(DATA_ROOT, 'backups', 'db');
export const BACKUP_FULL_DIR = path.join(DATA_ROOT, 'backups', 'full');
export const LOG_DIR = path.join(DATA_ROOT, 'logs');
export const LOCK_FILE = path.join(PROJECT_ROOT, '.jc-local.lock');
export const PID_FILE = path.join(PROJECT_ROOT, '.jc-local.pid');

export const APP_VERSION = '1.0.0';
export const DEFAULT_PORT = 3847;

export function ensureDataDirs(): void {
  for (const dir of [
    DATA_ROOT,
    FILES_ROOT,
    PDF_DIR,
    IMAGE_DIR,
    SOURCE_IMAGE_DIR,
    SHIPMENT_DIR,
    EXPORT_DIR,
    BACKUP_DB_DIR,
    BACKUP_FULL_DIR,
    LOG_DIR,
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function relativeDataPath(absPath: string): string {
  return path.relative(DATA_ROOT, absPath).replace(/\\/g, '/');
}

export function resolveDataPath(relPath: string): string {
  const normalized = relPath.replace(/\//g, path.sep);
  const resolved = path.resolve(DATA_ROOT, normalized);
  if (!resolved.startsWith(DATA_ROOT)) {
    throw new Error('非法数据路径');
  }
  return resolved;
}
