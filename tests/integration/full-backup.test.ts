import fs from 'fs';
import os from 'os';
import path from 'path';
import { createHash } from 'crypto';
import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createFullBackup,
  readFullBackupManifest,
  validateFullBackup,
  validateRestoredFullBackup,
} from '@/lib/backup';
import { closeDb, getDb, runMigrations, setSetting, getSetting } from '@/lib/db';
import {
  BACKUP_FULL_DIR,
  DATA_ROOT,
  EXPORT_DIR,
  FILES_ROOT,
  PDF_DIR,
} from '@/lib/paths';
import { resetTestDatabase } from '../helpers/db-reset';
import { createManualReceivingProduct } from '@/lib/manual-receiving';
import { deleteManualReceivingProduct, MANUAL_RECEIVING_DOC_SHA } from '@/lib/manual-receiving-deletion';
import { locateSourceImageAssets } from '@/lib/source-image-reconciliation';

function sha256(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

function write(relativePath: string, content: string): string {
  const target = path.join(DATA_ROOT, ...relativePath.split('/'));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
  return target;
}

function seedRecoverableFixture() {
  const pdf = 'files/pdfs/order.pdf';
  const image = 'files/images/product.jpg';
  const sourceImage = 'files/source-images/1/source.png';
  const sourceManifest = 'files/source-images/1/manifest.json';
  const shipmentExcel = 'files/shipments/sea.xlsx';
  const exportBase = 'exports/SEA-001/2026-09-11T00-00-00-000Z';
  const exportExcel = `${exportBase}/Live_Import.xlsx`;
  const exportZip = `${exportBase}/Live_Import.zip`;
  const exportSummary = `${exportBase}/summary.json`;
  const exportManifest = `${exportBase}/export-image-manifest.json`;

  const pdfContent = 'synthetic pdf';
  const imageContent = 'synthetic product image';
  const shipmentContent = 'synthetic shipment excel';
  write(pdf, pdfContent);
  write(image, imageContent);
  const sourceImageContent = 'synthetic source image';
  write(sourceImage, sourceImageContent);
  write(shipmentExcel, shipmentContent);
  write(exportExcel, 'synthetic export excel');
  write(exportZip, 'synthetic export zip');
  write(exportSummary, '{"fixture":true}');
  write(exportManifest, '{"fixture":true}');

  const db = getDb();
  const documentId = Number(db.prepare(
    `INSERT INTO source_documents (original_filename, stored_path, sha256, parse_status, order_count)
     VALUES ('order.pdf', ?, ?, 'success', 1)`,
  ).run(pdf, sha256(pdfContent)).lastInsertRowid);
  write(sourceManifest, JSON.stringify({
    version: 1,
    documentId,
    pdfSha256: sha256(pdfContent),
    sourceSubfolder: 'fixture',
    assets: [{
      filename: 'source.png',
      storedPath: sourceImage,
      sha256: sha256(sourceImageContent),
      size: Buffer.byteLength(sourceImageContent),
      productSequence: 1,
    }],
  }));
  const orderId = Number(db.prepare(
    `INSERT INTO orders (document_id, order_no_original, order_no_normalized)
     VALUES (?, 'FIXTURE-ORDER', 'FIXTURE-ORDER')`,
  ).run(documentId).lastInsertRowid);
  const productId = Number(db.prepare(
    `INSERT INTO products (order_id, document_id, pdf_item_index, original_name, original_quantity, current_quantity)
     VALUES (?, ?, 1, 'Fixture Product', 1, 1)`,
  ).run(orderId, documentId).lastInsertRowid);
  db.prepare(
    `INSERT INTO product_images (product_id, stored_path, original_filename, sha256)
     VALUES (?, ?, 'product.jpg', ?)`,
  ).run(productId, image, sha256(imageContent));
  const shipmentId = Number(db.prepare(
    `INSERT INTO shipments (shipment_no, source_excel_path, source_excel_sha256)
     VALUES ('SEA-001', ?, ?)`,
  ).run(shipmentExcel, sha256(shipmentContent)).lastInsertRowid);
  db.prepare(
    `INSERT INTO export_runs (shipment_id, item_count, excel_path, zip_path, summary_json)
     VALUES (?, 1, ?, ?, ?)`,
  ).run(shipmentId, exportExcel, exportZip, JSON.stringify({ summaryPath: exportSummary }));

  return { pdf, image, sourceImage, sourceManifest, shipmentExcel, exportExcel, exportZip, exportSummary, exportManifest };
}

function publishedBackups(): string[] {
  if (!fs.existsSync(BACKUP_FULL_DIR)) return [];
  return fs.readdirSync(BACKUP_FULL_DIR).filter((name) => !name.startsWith('.'));
}

describe('version 2 full backup and isolated restore', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
    for (const target of [FILES_ROOT, EXPORT_DIR, BACKUP_FULL_DIR]) {
      fs.rmSync(target, { recursive: true, force: true });
      fs.mkdirSync(target, { recursive: true });
    }
  });

  it('restores the database and every declared asset into an independent TEMP data root', async () => {
    const fixture = seedRecoverableFixture();
    const backupPath = await createFullBackup();
    const manifest = await validateFullBackup(backupPath);

    expect(manifest.version).toBe(2);
    expect(manifest.layout).toBe('data-root-relative-v1');
    expect(manifest.verification.databaseReferencesChecked).toBe(5);
    expect(manifest.roots.map((root) => root.sourcePath)).toEqual([
      'files/pdfs', 'files/shipments', 'files/images', 'files/source-images', 'exports',
    ]);
    expect(manifest.files.map((file) => file.sourcePath)).toEqual(expect.arrayContaining(Object.values(fixture)));

    const restoreParent = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-full-restore-'));
    const restoredDataRoot = path.join(restoreParent, 'restored-data');
    fs.cpSync(path.join(backupPath, 'data'), restoredDataRoot, { recursive: true });

    closeDb();
    fs.rmSync(FILES_ROOT, { recursive: true, force: true });
    fs.rmSync(EXPORT_DIR, { recursive: true, force: true });
    const report = await validateRestoredFullBackup(restoredDataRoot, manifest);
    expect(report).toEqual({ databaseReferencesChecked: 5, fileCount: manifest.files.length + 1 });

    const restored = new Database(path.join(restoredDataRoot, 'jc-local.db'), { readonly: true, fileMustExist: true });
    restored.pragma('query_only = ON');
    expect(restored.pragma('integrity_check')).toEqual([{ integrity_check: 'ok' }]);
    expect(restored.pragma('foreign_key_check')).toEqual([]);
    expect(restored.prepare(`SELECT order_no_normalized FROM orders`).get()).toEqual({ order_no_normalized: 'FIXTURE-ORDER' });
    const sourceDocument = restored.prepare(`SELECT id, sha256 FROM source_documents WHERE original_filename = 'order.pdf'`).get() as {
      id: number;
      sha256: string;
    };
    restored.close();
    for (const relativePath of Object.values(fixture)) {
      expect(fs.readFileSync(path.join(restoredDataRoot, ...relativePath.split('/'))).length).toBeGreaterThan(0);
    }
    fs.cpSync(
      path.join(restoredDataRoot, 'files', 'source-images'),
      path.join(FILES_ROOT, 'source-images'),
      { recursive: true },
    );
    const located = locateSourceImageAssets({
      documentId: sourceDocument.id,
      folderName: 'fixture',
      pdfSha256: sourceDocument.sha256,
      sourceRoots: [],
    });
    expect(located.source).toBe('manifest');
    expect(located.assets).toHaveLength(1);
  });

  it('records empty roots and excludes backups from its own archive', async () => {
    fs.mkdirSync(path.join(BACKUP_FULL_DIR, 'historical-backup'), { recursive: true });
    fs.writeFileSync(path.join(BACKUP_FULL_DIR, 'historical-backup', 'do-not-copy.txt'), 'history');
    const backupPath = await createFullBackup();
    const manifest = await validateFullBackup(backupPath);
    expect(manifest.files).toEqual([]);
    for (const root of manifest.roots) expect(fs.statSync(path.join(backupPath, ...root.archivePath.split('/'))).isDirectory()).toBe(true);
    expect(fs.existsSync(path.join(backupPath, 'data', 'backups'))).toBe(false);
  });

  it('backs up and independently restores the canonical manual Receiving placeholder without a fictional file', async () => {
    const shipmentId = Number(getDb().prepare(
      `INSERT INTO shipments (shipment_no, display_name) VALUES ('MANUAL-BACKUP', '手工点货备份')`,
    ).run().lastInsertRowid);
    const created = createManualReceivingProduct({
      shipmentId,
      shortName: '手工商品',
      quantity: 2,
      priceMode: 'unit',
      amount: 3.5,
    });
    const backupPath = await createFullBackup();
    const manifest = await validateFullBackup(backupPath);
    expect(manifest.verification.databaseReferencesChecked).toBe(0);
    expect(manifest.files.some((file) => file.sourcePath === '__manual__')).toBe(false);

    const restoredDataRoot = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jc-manual-restore-')), 'data');
    fs.cpSync(path.join(backupPath, 'data'), restoredDataRoot, { recursive: true });
    await expect(validateRestoredFullBackup(restoredDataRoot, manifest)).resolves.toBeTruthy();
    const restored = new Database(path.join(restoredDataRoot, 'jc-local.db'), { readonly: true, fileMustExist: true });
    expect(restored.prepare(`SELECT short_name FROM products WHERE id = ?`).get(created.productId)).toEqual({ short_name: '手工商品' });
    expect(restored.prepare(`SELECT stored_path FROM source_documents WHERE sha256 = ?`).get(MANUAL_RECEIVING_DOC_SHA)).toEqual({ stored_path: '__manual__' });
    restored.close();
    expect(fs.existsSync(path.join(restoredDataRoot, '__manual__'))).toBe(false);
  });

  it('accepts the intentionally retained manual placeholder after all manual products are deleted', async () => {
    const shipmentId = Number(getDb().prepare(
      `INSERT INTO shipments (shipment_no, display_name) VALUES ('MANUAL-DELETED', '已删手工点货')`,
    ).run().lastInsertRowid);
    const created = createManualReceivingProduct({
      shipmentId,
      shortName: '稍后删除',
      quantity: 1,
      priceMode: 'unit',
      amount: 1,
    });
    deleteManualReceivingProduct(created.productId, shipmentId);
    expect(getDb().prepare(`SELECT COUNT(*) AS count FROM source_documents WHERE sha256 = ?`).get(MANUAL_RECEIVING_DOC_SHA)).toEqual({ count: 1 });
    const backupPath = await createFullBackup();
    const manifest = await validateFullBackup(backupPath);
    const restoredDataRoot = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jc-manual-empty-restore-')), 'data');
    fs.cpSync(path.join(backupPath, 'data'), restoredDataRoot, { recursive: true });
    await expect(validateRestoredFullBackup(restoredDataRoot, manifest)).resolves.toBeTruthy();
    const restored = new Database(path.join(restoredDataRoot, 'jc-local.db'), { readonly: true, fileMustExist: true });
    expect(restored.prepare(`SELECT COUNT(*) AS count FROM products WHERE source_type = 'manual_receiving'`).get()).toEqual({ count: 0 });
    expect(restored.prepare(`SELECT COUNT(*) AS count FROM source_documents WHERE sha256 = ?`).get(MANUAL_RECEIVING_DOC_SHA)).toEqual({ count: 1 });
    restored.close();
  });

  it('rejects a missing database-referenced asset and leaves prior backups untouched', async () => {
    const validOld = path.join(BACKUP_FULL_DIR, 'full-legacy-valid');
    fs.mkdirSync(validOld, { recursive: true });
    fs.writeFileSync(path.join(validOld, 'jc-local.db'), 'legacy');
    getDb().prepare(
      `INSERT INTO source_documents (original_filename, stored_path, sha256)
       VALUES ('missing.pdf', 'files/pdfs/missing.pdf', 'missing-hash')`,
    ).run();
    await expect(createFullBackup()).rejects.toThrow('必要文件缺失');
    expect(fs.readFileSync(path.join(validOld, 'jc-local.db'), 'utf8')).toBe('legacy');
    expect(publishedBackups()).toEqual(['full-legacy-valid']);
    expect(fs.readdirSync(BACKUP_FULL_DIR).some((name) => name.endsWith('.partial'))).toBe(false);
  });

  it('does not publish when a source file changes during copying', async () => {
    const target = write('files/pdfs/changing.pdf', 'before');
    let changed = false;
    await expect(createFullBackup({
      afterFileCopied: (sourcePath) => {
        if (!changed && sourcePath === 'files/pdfs/changing.pdf') {
          changed = true;
          fs.writeFileSync(target, 'after and different length');
        }
      },
    })).rejects.toThrow('发生变化');
    expect(publishedBackups()).toEqual([]);
  });

  it.each(['EACCES', 'ENOSPC'])('does not publish or change timestamps after simulated %s failure', async (code) => {
    seedRecoverableFixture();
    setSetting('last_db_backup_at', '2026-09-01T00:00:00.000Z');
    await expect(createFullBackup({
      beforePublish: () => { throw Object.assign(new Error('simulated failure'), { code }); },
    })).rejects.toMatchObject({ code });
    expect(getSetting('last_db_backup_at', '')).toBe('2026-09-01T00:00:00.000Z');
    expect(publishedBackups()).toEqual([]);
    expect(fs.readdirSync(BACKUP_FULL_DIR).some((name) => name.endsWith('.partial'))).toBe(false);
  });

  it.each([
    ['source document', `UPDATE source_documents SET sha256 = 'wrong-pdf-hash'`],
    ['active product image', `UPDATE product_images SET sha256 = 'wrong-image-hash'`],
    ['shipment Excel', `UPDATE shipments SET source_excel_sha256 = 'wrong-shipment-hash'`],
    ['source document with an empty hash', `UPDATE source_documents SET sha256 = ''`],
    ['active product image with an empty hash', `UPDATE product_images SET sha256 = ''`],
    ['shipment Excel with an empty hash', `UPDATE shipments SET source_excel_sha256 = ''`],
  ])('rejects a %s whose DB-recorded content hash disagrees with the file', async (_label, sql) => {
    seedRecoverableFixture();
    const earlier = await createFullBackup();
    const earlierManifest = fs.readFileSync(path.join(earlier, 'backup-manifest.json'));
    setSetting('last_db_backup_at', '2026-09-01T00:00:00.000Z');
    getDb().prepare(sql).run();
    await expect(createFullBackup()).rejects.toThrow('SHA256 不一致');
    expect(fs.readFileSync(path.join(earlier, 'backup-manifest.json'))).toEqual(earlierManifest);
    expect(publishedBackups()).toEqual([path.basename(earlier)]);
    expect(getSetting('last_db_backup_at', '')).toBe('2026-09-01T00:00:00.000Z');
    expect(fs.readdirSync(BACKUP_FULL_DIR).some((name) => name.endsWith('.partial'))).toBe(false);
  });

  it('rejects a restored DB/file pair whose DB hash metadata no longer matches', async () => {
    seedRecoverableFixture();
    const backupPath = await createFullBackup();
    const manifest = await validateFullBackup(backupPath);
    const restoredDataRoot = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jc-hash-restore-')), 'data');
    fs.cpSync(path.join(backupPath, 'data'), restoredDataRoot, { recursive: true });
    const restored = new Database(path.join(restoredDataRoot, 'jc-local.db'));
    restored.prepare(`UPDATE source_documents SET sha256 = 'wrong-after-restore'`).run();
    restored.close();
    const restoredDbBytes = fs.readFileSync(path.join(restoredDataRoot, 'jc-local.db'));
    manifest.database.size = restoredDbBytes.length;
    manifest.database.sha256 = createHash('sha256').update(restoredDbBytes).digest('hex');
    await expect(validateRestoredFullBackup(restoredDataRoot, manifest)).rejects.toThrow('SHA256 不一致');
  });

  it.each([
    ['PDF identity', (value: Record<string, unknown>) => { value.pdfSha256 = 'wrong-pdf-hash'; }],
    ['document identity', (value: Record<string, unknown>) => { value.documentId = 999; }],
    ['manifest version', (value: Record<string, unknown>) => { value.version = 999; }],
  ])('rejects a source-image manifest with mismatched %s before publication', async (_label, mutate) => {
    const fixture = seedRecoverableFixture();
    const manifest = JSON.parse(fs.readFileSync(path.join(DATA_ROOT, ...fixture.sourceManifest.split('/')), 'utf8')) as Record<string, unknown>;
    mutate(manifest);
    fs.writeFileSync(path.join(DATA_ROOT, ...fixture.sourceManifest.split('/')), JSON.stringify(manifest));
    await expect(createFullBackup()).rejects.toThrow('源图 manifest 文档身份无效');
    expect(publishedBackups()).toEqual([]);
    expect(fs.readdirSync(BACKUP_FULL_DIR).some((name) => name.endsWith('.partial'))).toBe(false);
  });

  it('rejects restored source-image provenance whose manifest identity disagrees with the restored DB', async () => {
    const fixture = seedRecoverableFixture();
    const backupPath = await createFullBackup();
    const manifest = await validateFullBackup(backupPath);
    const restoredDataRoot = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jc-source-manifest-restore-')), 'data');
    fs.cpSync(path.join(backupPath, 'data'), restoredDataRoot, { recursive: true });
    const restoredManifestPath = path.join(restoredDataRoot, ...fixture.sourceManifest.split('/'));
    const restoredSourceManifest = JSON.parse(fs.readFileSync(restoredManifestPath, 'utf8')) as Record<string, unknown>;
    restoredSourceManifest.pdfSha256 = 'wrong-after-restore';
    fs.writeFileSync(restoredManifestPath, JSON.stringify(restoredSourceManifest));
    const manifestEntry = manifest.files.find((file) => file.sourcePath === fixture.sourceManifest)!;
    const bytes = fs.readFileSync(restoredManifestPath);
    manifestEntry.size = bytes.length;
    manifestEntry.sha256 = createHash('sha256').update(bytes).digest('hex');
    await expect(validateRestoredFullBackup(restoredDataRoot, manifest)).rejects.toThrow('源图 manifest 文档身份无效');
  });

  it('rejects traversal paths in a restored manifest', async () => {
    seedRecoverableFixture();
    const backupPath = await createFullBackup();
    const manifest = await validateFullBackup(backupPath);
    const restoredDataRoot = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jc-traversal-restore-')), 'data');
    fs.cpSync(path.join(backupPath, 'data'), restoredDataRoot, { recursive: true });
    manifest.files[0]!.sourcePath = '../outside.txt';
    await expect(validateRestoredFullBackup(restoredDataRoot, manifest)).rejects.toThrow('路径越界');
  });

  it('rejects a symlink or junction ancestor while validating a full backup', async () => {
    seedRecoverableFixture();
    const backupPath = await createFullBackup();
    await validateFullBackup(backupPath);
    const archivePdfRoot = path.join(backupPath, 'data', 'files', 'pdfs');
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-full-outside-'));
    fs.writeFileSync(path.join(outside, 'order.pdf'), 'synthetic pdf');
    fs.rmSync(archivePdfRoot, { recursive: true, force: true });
    fs.symlinkSync(outside, archivePdfRoot, process.platform === 'win32' ? 'junction' : 'dir');

    await expect(validateFullBackup(backupPath)).rejects.toThrow('符号链接或 junction');
  });

  it('rejects a symlink or junction ancestor while validating restored data', async () => {
    seedRecoverableFixture();
    const backupPath = await createFullBackup();
    const manifest = await validateFullBackup(backupPath);
    const restoredDataRoot = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jc-symlink-restore-')), 'data');
    fs.cpSync(path.join(backupPath, 'data'), restoredDataRoot, { recursive: true });
    const restoredPdfRoot = path.join(restoredDataRoot, 'files', 'pdfs');
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-restored-outside-'));
    fs.writeFileSync(path.join(outside, 'order.pdf'), 'synthetic pdf');
    fs.rmSync(restoredPdfRoot, { recursive: true, force: true });
    fs.symlinkSync(outside, restoredPdfRoot, process.platform === 'win32' ? 'junction' : 'dir');

    await expect(validateRestoredFullBackup(restoredDataRoot, manifest)).rejects.toThrow('符号链接或 junction');
  });

  it('rejects an ancestor junction before reading the backup manifest', async () => {
    seedRecoverableFixture();
    const backupPath = await createFullBackup();
    const aliasParent = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-manifest-junction-'));
    const junction = path.join(aliasParent, 'external');
    fs.symlinkSync(path.dirname(backupPath), junction, process.platform === 'win32' ? 'junction' : 'dir');
    const aliasedBackupPath = path.join(junction, path.basename(backupPath));
    const aliasedManifestPath = path.join(aliasedBackupPath, 'backup-manifest.json');
    const realManifestPath = path.join(backupPath, 'backup-manifest.json');
    const manifestBytes = fs.readFileSync(realManifestPath);
    const readFileSpy = vi.spyOn(fs, 'readFileSync');
    try {
      expect(() => readFullBackupManifest(aliasedBackupPath)).toThrow('符号链接或 junction');
      expect(readFileSpy).not.toHaveBeenCalledWith(aliasedManifestPath, 'utf8');
    } finally {
      readFileSpy.mockRestore();
    }
    expect(fs.readFileSync(realManifestPath)).toEqual(manifestBytes);
  });

  it('rejects an ancestor junction before opening or mutating restored data', async () => {
    seedRecoverableFixture();
    const backupPath = await createFullBackup();
    const manifest = await validateFullBackup(backupPath);
    const restoreParent = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-restore-junction-target-'));
    const restoredDataRoot = path.join(restoreParent, 'data');
    fs.cpSync(path.join(backupPath, 'data'), restoredDataRoot, { recursive: true });
    const aliasParent = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-restore-junction-'));
    const junction = path.join(aliasParent, 'external');
    fs.symlinkSync(restoreParent, junction, process.platform === 'win32' ? 'junction' : 'dir');
    const aliasedDataRoot = path.join(junction, 'data');
    const restoredDatabasePath = path.join(restoredDataRoot, 'jc-local.db');
    const databaseBytes = fs.readFileSync(restoredDatabasePath);
    const pragmaSpy = vi.spyOn(Database.prototype, 'pragma');
    try {
      await expect(validateRestoredFullBackup(aliasedDataRoot, manifest)).rejects.toThrow('符号链接或 junction');
      expect(pragmaSpy).not.toHaveBeenCalled();
    } finally {
      pragmaSpy.mockRestore();
    }
    expect(fs.readFileSync(restoredDatabasePath)).toEqual(databaseBytes);
  });

  it('uses unique names for backups created in the same second', async () => {
    const now = () => new Date('2026-09-11T01:02:03.000Z');
    const first = await createFullBackup({ now, id: () => 'first' });
    const second = await createFullBackup({ now, id: () => 'second' });
    expect(first).not.toBe(second);
    expect(await validateFullBackup(first)).toBeTruthy();
    expect(await validateFullBackup(second)).toBeTruthy();
  });

  it('does not delete a pre-existing partial directory when a generated name collides', async () => {
    const now = () => new Date('2026-09-11T01:02:03.000Z');
    const existing = path.join(BACKUP_FULL_DIR, '.full-2026-09-11T01-02-03-000Z-collision.partial');
    fs.mkdirSync(existing, { recursive: true });
    fs.writeFileSync(path.join(existing, 'owner-marker.txt'), 'not-owned-by-this-run');
    await expect(createFullBackup({ now, id: () => 'collision' })).rejects.toThrow();
    expect(fs.readFileSync(path.join(existing, 'owner-marker.txt'), 'utf8')).toBe('not-owned-by-this-run');
  });

  it('rejects path traversal in database references', async () => {
    getDb().prepare(
      `INSERT INTO source_documents (original_filename, stored_path, sha256)
       VALUES ('escape.pdf', '../escape.pdf', 'escape-hash')`,
    ).run();
    await expect(createFullBackup()).rejects.toThrow('路径越界');
    expect(publishedBackups()).toEqual([]);
  });

  it('rejects a symlink or junction in an included asset root', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-full-outside-'));
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside');
    fs.mkdirSync(PDF_DIR, { recursive: true });
    fs.symlinkSync(outside, path.join(PDF_DIR, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(createFullBackup()).rejects.toThrow('符号链接或 junction');
    expect(publishedBackups()).toEqual([]);
  });

  it('keeps legacy folders distinguishable and detects a corrupted v2 file', async () => {
    const legacy = path.join(BACKUP_FULL_DIR, 'full-legacy');
    fs.mkdirSync(legacy, { recursive: true });
    expect(readFullBackupManifest(legacy)).toBeNull();
    await expect(validateFullBackup(legacy)).rejects.toThrow('旧格式');

    seedRecoverableFixture();
    const current = await createFullBackup();
    const manifest = readFullBackupManifest(current)!;
    fs.appendFileSync(path.join(current, ...manifest.files[0].archivePath.split('/')), 'corrupt');
    await expect(validateFullBackup(current)).rejects.toThrow('文件校验失败');
  });

  it('never accepts a .partial directory as a published v2 backup', async () => {
    const current = await createFullBackup();
    const partial = path.join(BACKUP_FULL_DIR, '.copied-valid-content.partial');
    fs.cpSync(current, partial, { recursive: true });
    expect(() => readFullBackupManifest(partial)).toThrow('partial');
    await expect(validateFullBackup(partial)).rejects.toThrow('partial');
  });
});
