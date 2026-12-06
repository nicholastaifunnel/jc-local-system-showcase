import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { beforeEach, describe, expect, it } from 'vitest';
import { DB_PATH } from '@/lib/paths';
import {
  getSystemOrderImportRoot,
  readBoundSystemOrderFiles,
  scanSystemOrderSource,
} from '@/lib/system-order-import-source';

const root = getSystemOrderImportRoot();
const outsideRoot = path.join(path.dirname(root), 'system-orders-outside');

function createFolder(name: string, files: Record<string, string | Buffer>): string {
  const folderPath = path.join(root, name);
  fs.mkdirSync(folderPath, { recursive: true });
  for (const [filename, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(folderPath, filename), content);
  }
  return folderPath;
}

function fileSha256(filePath: string): string {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function sourceSnapshot(folderPath: string) {
  return fs.readdirSync(folderPath).sort().map((filename) => {
    const filePath = path.join(folderPath, filename);
    const stat = fs.statSync(filePath);
    return { filename, size: stat.size, mtimeMs: stat.mtimeMs, sha256: fileSha256(filePath) };
  });
}

function databaseSnapshot() {
  if (!fs.existsSync(DB_PATH)) return null;
  const stat = fs.statSync(DB_PATH);
  return { size: stat.size, mtimeMs: stat.mtimeMs, sha256: fileSha256(DB_PATH) };
}

describe('bound system order import source', () => {
  beforeEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outsideRoot, { recursive: true, force: true });
  });

  it('returns a read-only unavailable result when the configured root does not exist', async () => {
    const result = await scanSystemOrderSource();
    expect(result).toMatchObject({ rootPath: root, exists: false, readable: false, groups: [] });
  });

  it('reads only direct standard child folders and sorts by the numeric system order number', async () => {
    fs.mkdirSync(root, { recursive: true });
    createFolder('系统订单 10', { '10.pdf': 'pdf-10' });
    const two = createFolder('系统订单 2', { '2.pdf': 'pdf-2' });
    createFolder('系统订单 1', { '1.pdf': 'pdf-1' });
    createFolder('备份订单', { 'backup.pdf': 'ignored' });
    const nested = path.join(two, '系统订单 3');
    fs.mkdirSync(nested);
    fs.writeFileSync(path.join(nested, '3.pdf'), 'nested');

    const result = await scanSystemOrderSource();
    expect(result.exists).toBe(true);
    expect(result.readable).toBe(true);
    expect(result.groups.map((group) => group.name)).toEqual(['系统订单 1', '系统订单 2', '系统订单 10']);
    expect(result.groups.some((group) => group.name === '系统订单 3')).toBe(false);
    expect(result.ignoredEntries.map((entry) => entry.name)).toEqual(['备份订单']);
  });

  it('fails closed for zero or multiple PDFs', async () => {
    fs.mkdirSync(root, { recursive: true });
    createFolder('系统订单 1', { '1.jpg': 'image' });
    createFolder('系统订单 2', { 'a.pdf': 'a', 'b.PDF': 'b' });

    const result = await scanSystemOrderSource();
    expect(result.groups).toHaveLength(0);
    expect(result.invalidGroups).toEqual([
      expect.objectContaining({ name: '系统订单 1', reasonCode: 'SOURCE_FOLDER_PDF_MISSING' }),
      expect.objectContaining({ name: '系统订单 2', reasonCode: 'SOURCE_FOLDER_MULTIPLE_PDFS' }),
    ]);
  });

  it('recognizes jpg, jpeg, png, and webp while ignoring unrelated extensions', async () => {
    fs.mkdirSync(root, { recursive: true });
    createFolder('系统订单 8', {
      'order.PDF': 'pdf',
      '1.JPG': 'jpg',
      '2.jpeg': 'jpeg',
      '3.PNG': 'png',
      '4.webp': 'webp',
      'notes.txt': 'ignored',
    });

    const result = await scanSystemOrderSource();
    expect(result.groups[0]).toMatchObject({ pdfFilename: 'order.PDF', fileCount: 5 });
    expect(result.groups[0].imageFilenames).toEqual(['1.JPG', '2.jpeg', '3.PNG', '4.webp']);
  });

  it('rejects traversal, absolute paths, and client-style drive or UNC injection', async () => {
    fs.mkdirSync(root, { recursive: true });
    const revision = '0'.repeat(64);
    for (const folderName of ['..', '../系统订单 1', '..\\系统订单 1', 'C:\\Windows', '\\\\server\\share', '/tmp']) {
      await expect(readBoundSystemOrderFiles(folderName, revision)).rejects.toMatchObject({
        code: 'INVALID_SYSTEM_ORDER_FOLDER_NAME',
      });
    }
  });

  it('rejects a standard-named symlink or junction that resolves outside the bound root', async () => {
    fs.mkdirSync(root, { recursive: true });
    fs.mkdirSync(outsideRoot, { recursive: true });
    fs.writeFileSync(path.join(outsideRoot, 'outside.pdf'), 'outside');
    fs.symlinkSync(outsideRoot, path.join(root, '系统订单 9'), 'junction');

    const result = await scanSystemOrderSource();
    expect(result.invalidGroups).toEqual([
      expect.objectContaining({ name: '系统订单 9', reasonCode: 'SOURCE_FOLDER_SYMLINK_NOT_ALLOWED' }),
    ]);
    await expect(readBoundSystemOrderFiles('系统订单 9', '0'.repeat(64))).rejects.toMatchObject({
      code: 'SOURCE_FOLDER_SYMLINK_NOT_ALLOWED',
    });
  });

  it('keeps sourceRevision stable and changes it when an imported source file changes', async () => {
    fs.mkdirSync(root, { recursive: true });
    const folder = createFolder('系统订单 11', { 'order.pdf': 'pdf', '1.jpg': 'image' });
    const first = await scanSystemOrderSource();
    const second = await scanSystemOrderSource();
    expect(second.groups[0].sourceRevision).toBe(first.groups[0].sourceRevision);

    fs.appendFileSync(path.join(folder, '1.jpg'), '-changed');
    const changed = await scanSystemOrderSource();
    expect(changed.groups[0].sourceRevision).not.toBe(first.groups[0].sourceRevision);
  });

  it('does not create or modify the database and does not modify source files during scan', async () => {
    fs.mkdirSync(root, { recursive: true });
    const folder = createFolder('系统订单 12', { 'order.pdf': 'pdf', '1.jpg': 'image' });
    const sourceBefore = sourceSnapshot(folder);
    const dbBefore = databaseSnapshot();

    const result = await scanSystemOrderSource();

    expect(result.groups).toHaveLength(1);
    expect(sourceSnapshot(folder)).toEqual(sourceBefore);
    expect(databaseSnapshot()).toEqual(dbBefore);
  });
});
