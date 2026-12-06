import { createHash } from 'crypto';
import { constants } from 'fs';
import fs from 'fs/promises';
import path from 'path';

export const DEFAULT_SYSTEM_ORDER_IMPORT_ROOT = String.raw`C:\Users\HP\Desktop\JC SYSTEM 订单\系统订单`;
const SYSTEM_ORDER_FOLDER_PATTERN = /^系统订单 ([1-9]\d*)$/;
const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

export interface SystemOrderSourceGroup {
  name: string;
  pdfFilename: string;
  imageFilenames: string[];
  fileCount: number;
  sourceRevision: string;
}

export interface InvalidSystemOrderSourceGroup {
  name: string;
  reasonCode: string;
  message: string;
}

export interface IgnoredSystemOrderSourceEntry {
  name: string;
  reasonCode: 'NON_STANDARD_FOLDER_NAME';
  message: string;
}

export interface SystemOrderSourceScanResult {
  rootPath: string;
  exists: boolean;
  readable: boolean;
  systemOrderFolderCount: number;
  groups: SystemOrderSourceGroup[];
  invalidGroups: InvalidSystemOrderSourceGroup[];
  ignoredEntries: IgnoredSystemOrderSourceEntry[];
}

export interface BoundSystemOrderFiles extends SystemOrderSourceGroup {
  pdfBuffer: Buffer;
  images: Array<{ filename: string; buffer: Buffer }>;
}

export class SystemOrderSourceError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = 'SystemOrderSourceError';
    this.code = code;
    this.status = status;
  }
}

interface SourceFileMetadata {
  filename: string;
  fullPath: string;
  size: number;
  mtimeMs: number;
  kind: 'pdf' | 'image';
}

function compareNames(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function samePath(a: string, b: string): boolean {
  const left = path.normalize(a);
  const right = path.normalize(b);
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function isWithin(parent: string, target: string): boolean {
  const relative = path.relative(parent, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function systemOrderNumber(folderName: string): number | null {
  const match = SYSTEM_ORDER_FOLDER_PATTERN.exec(folderName);
  return match ? Number(match[1]) : null;
}

export function getSystemOrderImportRoot(): string {
  const configured = process.env.JC_SYSTEM_ORDER_IMPORT_ROOT?.trim();
  return path.resolve(/* turbopackIgnore: true */ configured || DEFAULT_SYSTEM_ORDER_IMPORT_ROOT);
}

function assertSafeFolderName(folderName: string): void {
  if (
    !folderName ||
    folderName !== folderName.trim() ||
    path.isAbsolute(folderName) ||
    path.win32.isAbsolute(folderName) ||
    path.posix.isAbsolute(folderName) ||
    folderName.includes('/') ||
    folderName.includes('\\') ||
    systemOrderNumber(folderName) === null
  ) {
    throw new SystemOrderSourceError(
      'INVALID_SYSTEM_ORDER_FOLDER_NAME',
      '只允许读取固定来源根目录下的标准“系统订单 N”文件夹。',
    );
  }
}

async function resolveSafeFolder(folderName: string): Promise<{ rootPath: string; folderPath: string }> {
  assertSafeFolderName(folderName);
  const rootPath = getSystemOrderImportRoot();
  const folderPath = path.resolve(rootPath, folderName);
  if (!isWithin(rootPath, folderPath) || !samePath(path.dirname(folderPath), rootPath)) {
    throw new SystemOrderSourceError('SOURCE_PATH_OUTSIDE_BOUND_ROOT', '来源路径超出固定系统订单根目录。');
  }

  let rootRealPath: string;
  let folderStats;
  try {
    rootRealPath = await fs.realpath(/* turbopackIgnore: true */ rootPath);
    folderStats = await fs.lstat(folderPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new SystemOrderSourceError('SOURCE_FOLDER_NOT_FOUND', `找不到来源文件夹：${folderName}`, 404);
    }
    throw error;
  }

  if (folderStats.isSymbolicLink()) {
    throw new SystemOrderSourceError(
      'SOURCE_FOLDER_SYMLINK_NOT_ALLOWED',
      `已拒绝 symlink/junction 来源文件夹：${folderName}`,
    );
  }
  if (!folderStats.isDirectory()) {
    throw new SystemOrderSourceError('SOURCE_FOLDER_NOT_DIRECTORY', `来源不是文件夹：${folderName}`);
  }

  const folderRealPath = await fs.realpath(/* turbopackIgnore: true */ folderPath);
  if (!isWithin(rootRealPath, folderRealPath) || !samePath(path.dirname(folderRealPath), rootRealPath)) {
    throw new SystemOrderSourceError(
      'SOURCE_FOLDER_REALPATH_OUTSIDE_BOUND_ROOT',
      `来源文件夹的真实路径超出固定根目录：${folderName}`,
    );
  }

  return { rootPath, folderPath };
}

async function inspectFolderFiles(folderName: string): Promise<{
  group: SystemOrderSourceGroup;
  files: SourceFileMetadata[];
}> {
  const { rootPath, folderPath } = await resolveSafeFolder(folderName);
  const rootRealPath = await fs.realpath(/* turbopackIgnore: true */ rootPath);
  const folderRealPath = await fs.realpath(/* turbopackIgnore: true */ folderPath);
  const entries = await fs.readdir(folderPath, { withFileTypes: true });
  const files: SourceFileMetadata[] = [];

  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      throw new SystemOrderSourceError(
        'SOURCE_FILE_SYMLINK_NOT_ALLOWED',
        `文件夹 ${folderName} 包含不允许的 symlink/junction：${entry.name}`,
      );
    }
    if (!entry.isFile()) continue;
    const extension = path.extname(entry.name).toLowerCase();
    const kind = extension === '.pdf' ? 'pdf' : IMAGE_EXTENSIONS.has(extension) ? 'image' : null;
    if (!kind) continue;

    const fullPath = path.join(folderPath, entry.name);
    const fileStats = await fs.lstat(fullPath);
    if (!fileStats.isFile() || fileStats.isSymbolicLink()) {
      throw new SystemOrderSourceError('SOURCE_FILE_NOT_REGULAR', `来源不是普通文件：${entry.name}`);
    }
    const fileRealPath = await fs.realpath(fullPath);
    if (!isWithin(rootRealPath, fileRealPath) || !isWithin(folderRealPath, fileRealPath)) {
      throw new SystemOrderSourceError('SOURCE_FILE_REALPATH_OUTSIDE_FOLDER', `来源文件的真实路径不安全：${entry.name}`);
    }
    files.push({
      filename: entry.name,
      fullPath,
      size: fileStats.size,
      mtimeMs: fileStats.mtimeMs,
      kind,
    });
  }

  const pdfs = files.filter((file) => file.kind === 'pdf').sort((a, b) => compareNames(a.filename, b.filename));
  if (pdfs.length === 0) {
    throw new SystemOrderSourceError('SOURCE_FOLDER_PDF_MISSING', `文件夹 ${folderName} 没有 PDF。`);
  }
  if (pdfs.length > 1) {
    throw new SystemOrderSourceError('SOURCE_FOLDER_MULTIPLE_PDFS', `文件夹 ${folderName} 含有多个 PDF，已拒绝自动猜测。`);
  }

  const images = files.filter((file) => file.kind === 'image').sort((a, b) => compareNames(a.filename, b.filename));
  const revisionFiles = [...pdfs, ...images]
    .sort((a, b) => compareNames(a.filename, b.filename))
    .map(({ filename, size, mtimeMs }) => ({ filename, size, mtimeMs }));
  const sourceRevision = createHash('sha256')
    .update(JSON.stringify({ version: 1, folderName, files: revisionFiles }))
    .digest('hex');

  return {
    group: {
      name: folderName,
      pdfFilename: pdfs[0].filename,
      imageFilenames: images.map((image) => image.filename),
      fileCount: 1 + images.length,
      sourceRevision,
    },
    files: [...pdfs, ...images],
  };
}

export async function scanSystemOrderSource(): Promise<SystemOrderSourceScanResult> {
  const rootPath = getSystemOrderImportRoot();
  const emptyResult = {
    rootPath,
    exists: false,
    readable: false,
    systemOrderFolderCount: 0,
    groups: [],
    invalidGroups: [],
    ignoredEntries: [],
  } satisfies SystemOrderSourceScanResult;

  try {
    const rootStats = await fs.lstat(rootPath);
    if (!rootStats.isDirectory()) return { ...emptyResult, exists: true };
    await fs.access(rootPath, constants.R_OK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyResult;
    return { ...emptyResult, exists: true };
  }

  let entries;
  try {
    entries = await fs.readdir(rootPath, { withFileTypes: true });
  } catch {
    return { ...emptyResult, exists: true };
  }

  const candidates: Array<{ name: string; orderNumber: number }> = [];
  const ignoredEntries: IgnoredSystemOrderSourceEntry[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const orderNumber = systemOrderNumber(entry.name);
    if (orderNumber === null) {
      ignoredEntries.push({
        name: entry.name,
        reasonCode: 'NON_STANDARD_FOLDER_NAME',
        message: '非标准“系统订单 N”目录，未自动猜测。',
      });
    } else {
      candidates.push({ name: entry.name, orderNumber });
    }
  }
  candidates.sort((a, b) => a.orderNumber - b.orderNumber || compareNames(a.name, b.name));
  ignoredEntries.sort((a, b) => compareNames(a.name, b.name));

  const groups: SystemOrderSourceGroup[] = [];
  const invalidGroups: InvalidSystemOrderSourceGroup[] = [];
  for (const candidate of candidates) {
    try {
      groups.push((await inspectFolderFiles(candidate.name)).group);
    } catch (error) {
      const known = error instanceof SystemOrderSourceError;
      invalidGroups.push({
        name: candidate.name,
        reasonCode: known ? error.code : 'SOURCE_FOLDER_READ_FAILED',
        message: known ? error.message : `无法读取文件夹 ${candidate.name}。`,
      });
    }
  }

  return {
    rootPath,
    exists: true,
    readable: true,
    systemOrderFolderCount: candidates.length,
    groups,
    invalidGroups,
    ignoredEntries,
  };
}

export async function readBoundSystemOrderFiles(
  folderName: string,
  expectedSourceRevision: string,
): Promise<BoundSystemOrderFiles> {
  if (!expectedSourceRevision || !/^[a-f0-9]{64}$/i.test(expectedSourceRevision)) {
    throw new SystemOrderSourceError('INVALID_SOURCE_REVISION', '缺少有效的来源 revision，请重新扫描。');
  }

  const before = await inspectFolderFiles(folderName);
  if (before.group.sourceRevision !== expectedSourceRevision) {
    throw new SystemOrderSourceError(
      'SOURCE_FOLDER_CHANGED_RESCAN_REQUIRED',
      `文件夹 ${folderName} 在扫描后已发生变化，请重新扫描再导入。`,
      409,
    );
  }

  const pdf = before.files.find((file) => file.kind === 'pdf');
  if (!pdf) {
    throw new SystemOrderSourceError('SOURCE_FOLDER_PDF_MISSING', `文件夹 ${folderName} 没有 PDF。`);
  }
  const imageFiles = before.files.filter((file) => file.kind === 'image');
  const [pdfBuffer, imageBuffers] = await Promise.all([
    fs.readFile(pdf.fullPath),
    Promise.all(imageFiles.map(async (file) => ({ filename: file.filename, buffer: await fs.readFile(file.fullPath) }))),
  ]);

  const after = await inspectFolderFiles(folderName);
  if (after.group.sourceRevision !== expectedSourceRevision) {
    throw new SystemOrderSourceError(
      'SOURCE_FOLDER_CHANGED_RESCAN_REQUIRED',
      `文件夹 ${folderName} 在读取期间已发生变化，请重新扫描再导入。`,
      409,
    );
  }

  return {
    ...after.group,
    pdfBuffer,
    images: imageBuffers,
  };
}
