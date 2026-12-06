import fs from 'fs';
import path from 'path';
import { createHash, randomUUID } from 'crypto';
import { Transform } from 'stream';
import { pipeline } from 'stream/promises';
import Database from 'better-sqlite3';
import { BACKUP_DB_DIR, BACKUP_FULL_DIR, DB_PATH, DATA_ROOT } from './paths';
import { getDb, setSetting, getSetting } from './db';
import { ensureDataDirs } from './paths';
import { logger } from './logger';

export function validateDatabaseBackup(filePath: string): void {
  const backup = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    backup.pragma('query_only = ON');
    const integrity = backup.pragma('integrity_check') as Array<{ integrity_check: string }>;
    if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok') {
      throw new Error('数据库备份 integrity_check 失败');
    }
    const foreignKeys = backup.pragma('foreign_key_check') as unknown[];
    if (foreignKeys.length > 0) throw new Error('数据库备份 foreign_key_check 失败');
  } finally {
    backup.close();
  }
}

export async function backupDatabase(): Promise<string> {
  ensureDataDirs();
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const unique = randomUUID();
  const dest = path.join(BACKUP_DB_DIR, `jc-local-${timestamp}-${unique}.db`);
  const partial = path.join(BACKUP_DB_DIR, `.jc-local-${timestamp}-${unique}.partial`);

  try {
    const source = new Database(DB_PATH, { readonly: true, fileMustExist: true });
    try {
      await source.backup(partial);
    } finally {
      source.close();
    }
    validateDatabaseBackup(partial);
    fs.renameSync(partial, dest);
    setSetting('last_db_backup_at', new Date().toISOString());
    logger.info('Database backup created', { dest });
    return dest;
  } catch (error) {
    try {
      if (fs.existsSync(partial)) fs.unlinkSync(partial);
    } catch {
      // A failed partial remains clearly non-published and is ignored by pruning.
    }
    throw error;
  }
}

interface DailyBackupDependencies {
  now?: () => Date;
  backup?: () => Promise<string>;
  getLastCompletedDate?: () => string;
  markCompleted?: (date: string) => void;
  logError?: (detail: { name: string; code?: string }) => void;
}

let dailyBackupInFlight: Promise<boolean> | null = null;

function sanitizedBackupError(error: unknown): { name: string; code?: string } {
  if (!(error instanceof Error)) return { name: 'UnknownError' };
  const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined;
  return { name: error.name || 'Error', ...(code ? { code } : {}) };
}

export function runDailyBackupIfNeeded(dependencies: DailyBackupDependencies = {}): Promise<boolean> {
  if (dailyBackupInFlight) return dailyBackupInFlight;

  const targetDate = (dependencies.now?.() ?? new Date()).toISOString().slice(0, 10);
  const task = Promise.resolve()
    .then(async () => {
      const last = dependencies.getLastCompletedDate?.()
        ?? getSetting('last_daily_maintenance_date', '');
      if (last === targetDate) return true;

      await (dependencies.backup?.() ?? backupDatabase());
      (dependencies.markCompleted ?? ((date: string) => setSetting('last_daily_maintenance_date', date)))(targetDate);
      return true;
    })
    .catch((error: unknown) => {
      const detail = sanitizedBackupError(error);
      if (dependencies.logError) dependencies.logError(detail);
      else logger.error('Daily database backup failed', detail);
      return false;
    })
    .finally(() => {
      if (dailyBackupInFlight === task) dailyBackupInFlight = null;
    });

  dailyBackupInFlight = task;
  return task;
}

const FULL_BACKUP_FORMAT_VERSION = 2;
const FULL_BACKUP_KIND = 'jc-local-system-full-backup';
const FULL_BACKUP_MANIFEST = 'backup-manifest.json';

const FULL_BACKUP_ROOTS = [
  'files/pdfs',
  'files/shipments',
  'files/images',
  'files/source-images',
  'exports',
] as const;

interface FullBackupFile {
  sourcePath: string;
  archivePath: string;
  size: number;
  sha256: string;
}

export interface FullBackupManifest {
  kind: typeof FULL_BACKUP_KIND;
  version: typeof FULL_BACKUP_FORMAT_VERSION;
  status: 'complete';
  createdAt: string;
  completedAt: string;
  layout: 'data-root-relative-v1';
  database: FullBackupFile;
  roots: Array<{ sourcePath: string; archivePath: string }>;
  files: FullBackupFile[];
  exclusions: string[];
  verification: {
    databaseIntegrity: 'ok';
    foreignKeyViolations: 0;
    sourceStable: true;
    databaseReferencesChecked: number;
    fileCount: number;
    totalBytes: number;
  };
}

interface SourceFileSnapshot {
  sourcePath: string;
  absolutePath: string;
  size: number;
  mtimeMs: number;
}

interface DatabaseFileReference {
  sourcePath: string;
  kind: 'source-document' | 'product-image' | 'shipment-excel' | 'export-excel' | 'export-zip';
  expectedSha256: string | null;
}

export interface FullBackupDependencies {
  now?: () => Date;
  id?: () => string;
  afterFileCopied?: (sourcePath: string) => void | Promise<void>;
  beforePublish?: (partialPath: string) => void | Promise<void>;
}

function portablePath(filePath: string): string {
  return filePath.split(path.sep).join('/');
}

function resolveInside(parent: string, relativePath: string): string {
  if (!relativePath || path.isAbsolute(relativePath)) throw new Error('完整备份包含非法绝对路径');
  const normalized = relativePath.replace(/[\\/]+/g, path.sep);
  const resolvedParent = path.resolve(parent);
  const resolved = path.resolve(resolvedParent, normalized);
  const relative = path.relative(resolvedParent, resolved);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('完整备份路径越界');
  }
  return resolved;
}

function resolveInsideWithoutSymlinks(parent: string, relativePath: string, context: string): string {
  const resolved = resolveInside(path.resolve(parent), relativePath);
  const volumeRoot = path.parse(resolved).root;
  const relative = path.relative(volumeRoot, resolved);
  const components = relative ? relative.split(path.sep) : [];
  let current = volumeRoot;
  const pathsToCheck = [volumeRoot];
  for (const component of components) {
    current = path.join(current, component);
    pathsToCheck.push(current);
  }
  for (const candidate of pathsToCheck) {
    const stat = fs.lstatSync(candidate);
    if (stat.isSymbolicLink()) {
      const displayedPath = path.relative(volumeRoot, candidate) || '.';
      throw new Error(`${context}拒绝符号链接或 junction：${portablePath(displayedPath)}`);
    }
  }
  return resolved;
}

function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const input = fs.createReadStream(filePath);
    input.on('error', reject);
    input.on('data', (chunk) => hash.update(chunk));
    input.on('end', () => resolve(hash.digest('hex')));
  });
}

async function copyFileWithSha256(source: string, destination: string): Promise<string> {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const hash = createHash('sha256');
  const digest = new Transform({
    transform(chunk, _encoding, callback) {
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  await pipeline(fs.createReadStream(source), digest, fs.createWriteStream(destination, { flags: 'wx' }));
  return hash.digest('hex');
}

function collectSourceFiles(): SourceFileSnapshot[] {
  const files: SourceFileSnapshot[] = [];
  const walk = (relativeDir: string) => {
    const absoluteDir = resolveInside(DATA_ROOT, relativeDir);
    if (!fs.existsSync(absoluteDir)) return;
    const rootStat = fs.lstatSync(absoluteDir);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      throw new Error(`完整备份来源不是普通目录：${relativeDir}`);
    }
    for (const entry of fs.readdirSync(absoluteDir, { withFileTypes: true })) {
      const childRelative = portablePath(path.join(relativeDir, entry.name));
      const childAbsolute = resolveInside(DATA_ROOT, childRelative);
      const stat = fs.lstatSync(childAbsolute);
      if (entry.isSymbolicLink() || stat.isSymbolicLink()) {
        throw new Error(`完整备份拒绝符号链接或 junction：${childRelative}`);
      }
      if (entry.isDirectory()) walk(childRelative);
      else if (entry.isFile()) {
        files.push({ sourcePath: childRelative, absolutePath: childAbsolute, size: stat.size, mtimeMs: stat.mtimeMs });
      } else {
        throw new Error(`完整备份拒绝特殊文件：${childRelative}`);
      }
    }
  };
  for (const root of FULL_BACKUP_ROOTS) walk(root);
  return files.sort((a, b) => a.sourcePath.localeCompare(b.sourcePath));
}

function sameSourceSnapshot(before: SourceFileSnapshot[], after: SourceFileSnapshot[]): boolean {
  return before.length === after.length && before.every((file, index) => {
    const current = after[index];
    return current?.sourcePath === file.sourcePath
      && current.size === file.size
      && current.mtimeMs === file.mtimeMs;
  });
}

function databaseFileReferences(databasePath: string): DatabaseFileReference[] {
  const database = new Database(databasePath, { readonly: true, fileMustExist: true });
  try {
    database.pragma('query_only = ON');
    const documents = database.prepare(
      `SELECT sd.original_filename, sd.stored_path, sd.sha256,
              EXISTS(
                SELECT 1 FROM orders o
                WHERE o.document_id = sd.id
                  AND o.order_no_original = '__manual__'
                  AND o.order_no_normalized = '__manual__'
              ) AS has_manual_order
       FROM source_documents sd
       WHERE stored_path IS NOT NULL AND trim(stored_path) <> ''`,
    ).all() as Array<{ original_filename: string; stored_path: string; sha256: string; has_manual_order: number }>;
    const sourceDocuments: DatabaseFileReference[] = documents
      .filter((row) => !(
        row.original_filename === '__manual_receiving__'
        && row.stored_path === '__manual__'
        && row.sha256 === 'jc_manual_receiving_placeholder_v1'
        && row.has_manual_order === 1
      ))
      .map((row) => ({ sourcePath: portablePath(row.stored_path), kind: 'source-document', expectedSha256: row.sha256 }));
    const productImages = database.prepare(
      `SELECT stored_path, sha256 FROM product_images
       WHERE active = 1 AND status = 'active' AND stored_path IS NOT NULL AND trim(stored_path) <> ''`,
    ).all() as Array<{ stored_path: string; sha256: string | null }>;
    const shipmentExcels = database.prepare(
      `SELECT source_excel_path, source_excel_sha256 FROM shipments
       WHERE source_excel_path IS NOT NULL AND trim(source_excel_path) <> ''`,
    ).all() as Array<{ source_excel_path: string; source_excel_sha256: string | null }>;
    const exportExcels = database.prepare(
      `SELECT excel_path FROM export_runs WHERE excel_path IS NOT NULL AND trim(excel_path) <> ''`,
    ).all() as Array<{ excel_path: string }>;
    const exportZips = database.prepare(
      `SELECT zip_path FROM export_runs WHERE zip_path IS NOT NULL AND trim(zip_path) <> ''`,
    ).all() as Array<{ zip_path: string }>;
    return [
      ...sourceDocuments,
      ...productImages.map((row): DatabaseFileReference => ({
        sourcePath: portablePath(row.stored_path), kind: 'product-image', expectedSha256: row.sha256 ?? null,
      })),
      ...shipmentExcels.map((row): DatabaseFileReference => ({
        sourcePath: portablePath(row.source_excel_path), kind: 'shipment-excel', expectedSha256: row.source_excel_sha256 ?? null,
      })),
      ...exportExcels.map((row): DatabaseFileReference => ({
        sourcePath: portablePath(row.excel_path), kind: 'export-excel', expectedSha256: null,
      })),
      ...exportZips.map((row): DatabaseFileReference => ({
        sourcePath: portablePath(row.zip_path), kind: 'export-zip', expectedSha256: null,
      })),
    ];
  } finally {
    database.close();
  }
}

function validateReferencedFiles(databasePath: string, files: FullBackupFile[]): number {
  const included = new Map(files.map((file) => [file.sourcePath, file]));
  const references = databaseFileReferences(databasePath);
  for (const reference of references) {
    resolveInside(DATA_ROOT, reference.sourcePath);
    if (!FULL_BACKUP_ROOTS.some((root) => reference.sourcePath === root || reference.sourcePath.startsWith(`${root}/`))) {
      throw new Error(`数据库引用不属于完整备份范围：${reference.sourcePath}`);
    }
    const copied = included.get(reference.sourcePath);
    if (!copied) throw new Error(`数据库引用的必要文件缺失：${reference.sourcePath}`);
    if (reference.expectedSha256 !== null && reference.expectedSha256.toLowerCase() !== copied.sha256.toLowerCase()) {
      throw new Error(`数据库记录的文件 SHA256 不一致：${reference.kind}:${reference.sourcePath}`);
    }
  }
  return references.length;
}

function validateSourceImageManifests(
  backupDataRoot: string,
  databasePath: string,
  files: FullBackupFile[],
): void {
  const included = new Map(files.map((file) => [file.sourcePath, file]));
  const database = new Database(databasePath, { readonly: true, fileMustExist: true });
  database.pragma('query_only = ON');
  try {
  for (const file of files.filter((item) => item.sourcePath.startsWith('files/source-images/') && path.posix.basename(item.sourcePath) === 'manifest.json')) {
    const pathParts = file.sourcePath.split('/');
    if (pathParts.length !== 4 || pathParts[0] !== 'files' || pathParts[1] !== 'source-images'
      || !/^[1-9]\d*$/.test(pathParts[2]) || pathParts[3] !== 'manifest.json') {
      throw new Error(`源图 manifest 路径无效：${file.sourcePath}`);
    }
    const pathDocumentId = Number(pathParts[2]);
    if (!Number.isSafeInteger(pathDocumentId)) throw new Error(`源图 manifest 文档编号无效：${file.sourcePath}`);
    const manifest = JSON.parse(fs.readFileSync(resolveInside(backupDataRoot, file.archivePath), 'utf8')) as {
      version?: unknown;
      documentId?: unknown;
      pdfSha256?: unknown;
      assets?: Array<{ storedPath?: unknown; size?: unknown; sha256?: unknown }>;
    };
    const document = database.prepare(`SELECT sha256 FROM source_documents WHERE id = ?`).get(pathDocumentId) as
      | { sha256: string }
      | undefined;
    if (manifest.version !== 1 || manifest.documentId !== pathDocumentId || !document
      || typeof manifest.pdfSha256 !== 'string' || manifest.pdfSha256 !== document.sha256) {
      throw new Error(`源图 manifest 文档身份无效：${file.sourcePath}`);
    }
    if (!Array.isArray(manifest.assets)) throw new Error(`源图 manifest 格式无效：${file.sourcePath}`);
    for (const asset of manifest.assets) {
      if (typeof asset.storedPath !== 'string') throw new Error(`源图 manifest 路径无效：${file.sourcePath}`);
      const storedPath = portablePath(asset.storedPath);
      resolveInside(DATA_ROOT, storedPath);
      const copied = included.get(storedPath);
      if (!storedPath.startsWith('files/source-images/') || !copied) {
        throw new Error(`源图 manifest 引用的必要文件缺失：${storedPath}`);
      }
      if (asset.size !== copied.size || asset.sha256 !== copied.sha256) {
        throw new Error(`源图 manifest 引用的文件校验不一致：${storedPath}`);
      }
    }
  }
  } finally {
    database.close();
  }
}

export function readFullBackupManifest(backupPath: string): FullBackupManifest | null {
  if (path.basename(backupPath).endsWith('.partial')) throw new Error('partial 目录不是已发布的完整备份');
  const manifestPath = path.join(backupPath, FULL_BACKUP_MANIFEST);
  if (!fs.existsSync(manifestPath)) return null;
  const safeManifestPath = resolveInsideWithoutSymlinks(backupPath, FULL_BACKUP_MANIFEST, '完整备份');
  const manifest = JSON.parse(fs.readFileSync(safeManifestPath, 'utf8')) as FullBackupManifest;
  if (manifest.kind !== FULL_BACKUP_KIND || manifest.version !== FULL_BACKUP_FORMAT_VERSION || manifest.status !== 'complete') {
    throw new Error('完整备份 manifest 版本或状态无效');
  }
  return manifest;
}

async function validateFullBackupContents(backupPath: string, allowPartial: boolean): Promise<FullBackupManifest> {
  if (!allowPartial && path.basename(backupPath).endsWith('.partial')) throw new Error('partial 目录不是已发布的完整备份');
  const manifestPath = path.join(backupPath, FULL_BACKUP_MANIFEST);
  if (!fs.existsSync(manifestPath)) throw new Error('旧格式完整备份没有 v2 manifest，不能误判为已验证的 v2 备份');
  const safeManifestPath = resolveInsideWithoutSymlinks(backupPath, FULL_BACKUP_MANIFEST, '完整备份');
  const manifest = JSON.parse(fs.readFileSync(safeManifestPath, 'utf8')) as FullBackupManifest;
  if (manifest.kind !== FULL_BACKUP_KIND || manifest.version !== FULL_BACKUP_FORMAT_VERSION || manifest.status !== 'complete') {
    throw new Error('完整备份 manifest 版本或状态无效');
  }
  validateDatabaseBackup(resolveInsideWithoutSymlinks(backupPath, manifest.database.archivePath, '完整备份'));
  for (const file of [manifest.database, ...manifest.files]) {
    const target = resolveInsideWithoutSymlinks(backupPath, file.archivePath, '完整备份');
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size !== file.size || await sha256File(target) !== file.sha256) {
      throw new Error(`完整备份文件校验失败：${file.archivePath}`);
    }
  }
  const databasePath = resolveInsideWithoutSymlinks(backupPath, manifest.database.archivePath, '完整备份');
  validateSourceImageManifests(backupPath, databasePath, manifest.files);
  validateReferencedFiles(databasePath, manifest.files);
  return manifest;
}

export async function validateFullBackup(backupPath: string): Promise<FullBackupManifest> {
  return validateFullBackupContents(backupPath, false);
}

export async function validateRestoredFullBackup(
  restoredDataRoot: string,
  manifest: FullBackupManifest,
): Promise<{ databaseReferencesChecked: number; fileCount: number }> {
  const databasePath = resolveInsideWithoutSymlinks(restoredDataRoot, manifest.database.sourcePath, '恢复数据');
  validateDatabaseBackup(databasePath);
  for (const file of [manifest.database, ...manifest.files]) {
    const target = resolveInsideWithoutSymlinks(restoredDataRoot, file.sourcePath, '恢复数据');
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size !== file.size || await sha256File(target) !== file.sha256) {
      throw new Error(`恢复文件校验失败：${file.sourcePath}`);
    }
  }
  const included = new Set(manifest.files.map((file) => file.sourcePath));
  const references = databaseFileReferences(databasePath);
  for (const reference of references) {
    resolveInside(restoredDataRoot, reference.sourcePath);
    const restored = resolveInside(restoredDataRoot, reference.sourcePath);
    if (!included.has(reference.sourcePath) || !fs.existsSync(restored)) {
      throw new Error(`恢复数据库引用的文件缺失：${reference.sourcePath}`);
    }
    if (reference.expectedSha256 !== null && reference.expectedSha256.toLowerCase() !== await sha256File(restored)) {
      throw new Error(`恢复数据库记录的文件 SHA256 不一致：${reference.kind}:${reference.sourcePath}`);
    }
  }
  validateSourceImageManifests(restoredDataRoot, databasePath, manifest.files.map((file) => ({
    ...file,
    archivePath: file.sourcePath,
  })));
  return { databaseReferencesChecked: references.length, fileCount: manifest.files.length + 1 };
}

export async function createFullBackup(dependencies: FullBackupDependencies = {}): Promise<string> {
  ensureDataDirs();
  const createdAt = (dependencies.now?.() ?? new Date()).toISOString();
  const timestamp = createdAt.replace(/[:.]/g, '-');
  const unique = (dependencies.id?.() ?? randomUUID()).replace(/[^a-zA-Z0-9-]/g, '');
  const baseName = `full-${timestamp}-${unique}`;
  const partialPath = path.join(BACKUP_FULL_DIR, `.${baseName}.partial`);
  const finalPath = path.join(BACKUP_FULL_DIR, baseName);
  const sourceFiles = collectSourceFiles();
  let ownsPartial = false;

  try {
    fs.mkdirSync(partialPath);
    ownsPartial = true;
    for (const root of FULL_BACKUP_ROOTS) fs.mkdirSync(resolveInside(partialPath, `data/${root}`), { recursive: true });
    const databaseArchivePath = 'data/jc-local.db';
    const databaseTarget = resolveInside(partialPath, databaseArchivePath);
    fs.mkdirSync(path.dirname(databaseTarget), { recursive: true });
    const source = new Database(DB_PATH, { readonly: true, fileMustExist: true });
    try {
      await source.backup(databaseTarget);
    } finally {
      source.close();
    }
    validateDatabaseBackup(databaseTarget);

    const files: FullBackupFile[] = [];
    for (const sourceFile of sourceFiles) {
      const archivePath = `data/${sourceFile.sourcePath}`;
      const target = resolveInside(partialPath, archivePath);
      const sha256 = await copyFileWithSha256(sourceFile.absolutePath, target);
      files.push({ sourcePath: sourceFile.sourcePath, archivePath, size: sourceFile.size, sha256 });
      await dependencies.afterFileCopied?.(sourceFile.sourcePath);
    }

    const afterSnapshot = collectSourceFiles();
    if (!sameSourceSnapshot(sourceFiles, afterSnapshot)) throw new Error('完整备份期间业务文件发生变化，请重试');
    for (let index = 0; index < sourceFiles.length; index += 1) {
      if (await sha256File(sourceFiles[index].absolutePath) !== files[index].sha256) {
        throw new Error(`完整备份期间文件内容发生变化：${sourceFiles[index].sourcePath}`);
      }
    }

    const databaseReferencesChecked = validateReferencedFiles(databaseTarget, files);
    validateSourceImageManifests(partialPath, databaseTarget, files);
    const databaseStat = fs.statSync(databaseTarget);
    const database: FullBackupFile = {
      sourcePath: 'jc-local.db',
      archivePath: databaseArchivePath,
      size: databaseStat.size,
      sha256: await sha256File(databaseTarget),
    };
    const manifest: FullBackupManifest = {
      kind: FULL_BACKUP_KIND,
      version: FULL_BACKUP_FORMAT_VERSION,
      status: 'complete',
      createdAt,
      completedAt: (dependencies.now?.() ?? new Date()).toISOString(),
      layout: 'data-root-relative-v1',
      database,
      roots: FULL_BACKUP_ROOTS.map((root) => ({ sourcePath: root, archivePath: `data/${root}` })),
      files,
      exclusions: [
        'data/backups', 'node_modules', '.next', '.git', 'temporary reports and test output', 'runtime logs',
        'Collector database/profile/permanent-number state', 'Hotsnet browser session',
        'repository-external credentials and external platform content',
      ],
      verification: {
        databaseIntegrity: 'ok',
        foreignKeyViolations: 0,
        sourceStable: true,
        databaseReferencesChecked,
        fileCount: files.length + 1,
        totalBytes: files.reduce((total, file) => total + file.size, database.size),
      },
    };
    fs.writeFileSync(path.join(partialPath, FULL_BACKUP_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
    await validateFullBackupContents(partialPath, true);
    await dependencies.beforePublish?.(partialPath);
    if (fs.existsSync(finalPath)) throw new Error('完整备份最终目录已存在，已拒绝覆盖');
    fs.renameSync(partialPath, finalPath);
    ownsPartial = false;
    logger.info('Full backup created', { destDir: finalPath, version: FULL_BACKUP_FORMAT_VERSION, fileCount: manifest.verification.fileCount });
    return finalPath;
  } catch (error) {
    try {
      if (ownsPartial && fs.existsSync(partialPath)) fs.rmSync(partialPath, { recursive: true, force: true });
    } catch {
      // A failed partial remains clearly marked and is never treated as complete.
    }
    throw error;
  }
}

export function checkDatabaseIntegrity(): { ok: boolean; message: string } {
  const db = getDb();
  const row = db.pragma('integrity_check') as Array<{ integrity_check: string }>;
  const result = row[0]?.integrity_check ?? 'unknown';
  return { ok: result === 'ok', message: result };
}

export function pruneOldBackups(): void {
  const files = fs.readdirSync(BACKUP_DB_DIR).filter((f) => f.endsWith('.db'));
  const sorted = files
    .map((f) => ({ name: f, mtime: fs.statSync(path.join(BACKUP_DB_DIR, f)).mtime }))
    .sort((a, b) => b.mtime.getTime() - a.mtime.getTime());

  for (const file of sorted.slice(30)) {
    fs.unlinkSync(path.join(BACKUP_DB_DIR, file.name));
  }
}
