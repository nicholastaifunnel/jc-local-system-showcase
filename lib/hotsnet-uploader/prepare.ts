import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import {
  isExportImageReady,
  readExportImageManifest,
  type ExportImageManifestItem,
} from '@/lib/export-image-optimization';
import { assertExportRunId, assertSafeId, createLocalId } from './ids';
import { readExportSource } from './export-source';
import {
  HOTSNET_ENGINE_ROOT,
  HOTSNET_PREPARED_ROOT,
  HOTSNET_RUNTIME_ROOT,
  ensureHotsnetRuntimeDirs,
  isWithin,
  resolveWithin,
} from './paths';
import type { PreparedManifestItem, PrepareDocument, PreflightSummary } from './types';
import {
  buildPreflightSummaryFromItems,
  normalizePreflightSummary,
  preparedItemPreflightStatus,
  readyItemsForPrepare,
} from './preflight-policy';

const SUPPORTED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

function sha256(input: Buffer | string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function sha256File(filePath: string): string {
  return sha256(fs.readFileSync(filePath));
}

function csvEscape(value: unknown): string {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function writeManifest(filePath: string, items: PreparedManifestItem[]): void {
  const headers = [
    'productCode',
    'imagePath',
    'status',
    'errorMessage',
    'exportRunId',
    'sourceArtifact',
    'sourceImageEntry',
  ];
  const lines = [headers.join(',')];
  for (const item of items) {
    lines.push(headers.map((header) => csvEscape(item[header as keyof PreparedManifestItem])).join(','));
  }
  fs.writeFileSync(filePath, `${lines.join('\n')}\n`, 'utf8');
}

function exactExcelCode(row: Record<string, unknown>): string {
  const specification = String(row['规格'] ?? '').trim();
  const separator = specification.indexOf(':');
  if (separator <= 0) throw new Error('Live_Import.xlsx 存在无法读取商品编号的规格行。');
  const code = specification.slice(0, separator).trim();
  const productName = String(row['产品名字'] ?? '').trim();
  if (!productName.startsWith(`${code} `) && productName !== code) {
    throw new Error(`Live_Import.xlsx 商品名字与规格编号不一致：${code}`);
  }
  return code;
}

function assertSafeZipName(name: string): string {
  const normalized = name.replace(/\\/g, '/');
  if (
    !normalized ||
    normalized.startsWith('/') ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.split('/').some((segment) => segment === '..')
  ) {
    throw new Error(`ZIP 包含不安全路径：${name}`);
  }
  return normalized;
}

type EnginePreflightItem = { preflightCategory?: string; errorMessage?: string };

function runEnginePreflight(manifestPath: string): { summary: PreflightSummary; items: EnginePreflightItem[] } {
  if (!isWithin(HOTSNET_PREPARED_ROOT, manifestPath)) throw new Error('Manifest 不在允许目录。');
  const imageDirectory = resolveWithin(path.dirname(manifestPath), 'images');
  const result = spawnSync(
    process.execPath,
    ['src/cli.mjs', 'preflight', '--manifest', manifestPath, '--image-dir', imageDirectory, '--json'],
    {
      cwd: HOTSNET_ENGINE_ROOT,
      shell: false,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 60_000,
    },
  );
  if (result.status !== 0) {
    throw new Error(`Uploader Preflight 失败：${String(result.stderr || result.stdout).trim()}`);
  }
  const parsed = JSON.parse(result.stdout) as { summary: PreflightSummary; items: EnginePreflightItem[] };
  return { ...parsed, summary: normalizePreflightSummary(parsed.summary) };
}

function productNameFromSnapshot(snapshotJson: string, productCode: string): string {
  try {
    const snapshot = JSON.parse(snapshotJson) as { shortName?: unknown; originalName?: unknown };
    return String(snapshot.shortName || snapshot.originalName || productCode).trim();
  } catch {
    return productCode;
  }
}

function loadExportImageManifestMap(
  artifactDir: string,
): Map<string, ExportImageManifestItem> | null {
  const manifestPath = path.join(artifactDir, 'export-image-manifest.json');
  if (!fs.existsSync(manifestPath)) return null;
  const parsed = readExportImageManifest(manifestPath);
  if (!parsed) return null;
  return new Map(parsed.items.map((item) => [item.productCode, item]));
}

export async function prepareExportUpload(rawExportRunId: unknown): Promise<PrepareDocument> {
  const exportRunId = assertExportRunId(rawExportRunId);
  const source = readExportSource(exportRunId);
  ensureHotsnetRuntimeDirs();
  const prepareId = createLocalId('prepare');
  const prepareDirectory = resolveWithin(HOTSNET_PREPARED_ROOT, prepareId);
  fs.mkdirSync(prepareDirectory, { recursive: false });
  const imagesDirectory = resolveWithin(prepareDirectory, 'images');
  fs.mkdirSync(imagesDirectory, { recursive: false });
  const manifestPath = resolveWithin(prepareDirectory, 'manifest.csv');
  const documentPath = resolveWithin(prepareDirectory, 'prepare.json');
  const artifactDir = path.dirname(source.zipPath);
  const exportImageByCode = loadExportImageManifestMap(artifactDir);

  try {
    const workbook = XLSX.read(fs.readFileSync(source.excelPath), { type: 'buffer' });
    const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
    const excelRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(firstSheet, { defval: null });
    const excelCodes = excelRows.map(exactExcelCode);
    const snapshotCodes = source.items.map((item) => item.productCode);
    if (
      excelCodes.length !== snapshotCodes.length ||
      excelCodes.some((code, index) => code !== snapshotCodes[index])
    ) {
      throw new Error('Live_Import.xlsx 与 Export snapshot 商品编号或顺序不一致。');
    }
    if (new Set(snapshotCodes).size !== snapshotCodes.length) {
      throw new Error('Export snapshot 存在重复商品编号。');
    }

    const zip = await JSZip.loadAsync(fs.readFileSync(source.zipPath));
    const imageEntries = new Map<string, Array<{ name: string; entry: JSZip.JSZipObject }>>();
    for (const entry of Object.values(zip.files)) {
      const originalName = assertSafeZipName(entry.unsafeOriginalName || entry.name);
      const normalizedName = assertSafeZipName(entry.name);
      if (entry.dir) continue;
      const match = /^images\/([^/]+)(\.[^./]+)$/i.exec(normalizedName);
      if (!match) continue;
      const extension = match[2].toLowerCase();
      const code = match[1];
      const candidates = imageEntries.get(code) ?? [];
      candidates.push({ name: originalName, entry });
      imageEntries.set(code, candidates);
      if (!SUPPORTED_EXTENSIONS.has(extension)) {
        // Retain the candidate so engine Preflight reports its unsupported format.
      }
    }

    const items: PreparedManifestItem[] = [];
    for (const snapshot of source.items) {
      const exportImage = exportImageByCode?.get(snapshot.productCode) ?? null;
      const candidates = imageEntries.get(snapshot.productCode) ?? [];
      let imagePath = '';
      let sourceImageEntry = '';
      let errorMessage = '';
      let exportImageSha256: string | undefined;
      let exportImagePolicyVersion: string | undefined;

      if (exportImage?.imageStatus === 'DEFERRED_MISSING_IMAGE') {
        errorMessage = exportImage.deferredReasonMessage || '同一 Export artifact 中缺少商品图片';
      } else if (
        exportImage?.imageStatus === 'DEFERRED_INVALID_IMAGE' ||
        exportImage?.imageStatus === 'DEFERRED_IMAGE_OPTIMIZATION'
      ) {
        errorMessage =
          exportImage.deferredReasonMessage ||
          '原始图片无效或无法解码，本次不会进入 Dry Run 或上传。';
      } else if (exportImage?.imageStatus === 'BLOCKED') {
        errorMessage = exportImage.deferredReasonMessage || 'Export 图片映射被阻断';
      } else if (exportImage && isExportImageReady(exportImage.imageStatus)) {
        const expectedEntry = (exportImage.exportImageEntry || '').replace(/\\/g, '/');
        const preferred =
          candidates.find((candidate) => candidate.name.replace(/\\/g, '/') === expectedEntry) ??
          candidates[0];
        if (!preferred || candidates.length !== 1) {
          if (candidates.length > 1) {
            errorMessage = '同一商品编号在 ZIP 中存在多张候选图片';
            sourceImageEntry = candidates.map((candidate) => candidate.name).join(' | ');
            for (const candidate of candidates) {
              const extension = path.extname(candidate.name).toLowerCase();
              const target = resolveWithin(imagesDirectory, `${snapshot.productCode}${extension}`);
              fs.writeFileSync(target, await candidate.entry.async('nodebuffer'));
            }
          } else {
            errorMessage = 'Export 优化图片在 ZIP 中不存在';
          }
        } else {
          sourceImageEntry = preferred.name;
          const extension = path.extname(sourceImageEntry).toLowerCase();
          const target = resolveWithin(imagesDirectory, `${snapshot.productCode}${extension}`);
          if (!isWithin(prepareDirectory, target)) throw new Error('图片解压路径超出 prepare 目录。');
          const bytes = await preferred.entry.async('nodebuffer');
          const actualSha = sha256(bytes);
          if (exportImage.exportSha256 && actualSha !== exportImage.exportSha256) {
            errorMessage = 'Export 优化图片 SHA-256 与 manifest 不一致';
          } else {
            fs.writeFileSync(target, bytes);
            imagePath = target;
            exportImageSha256 = actualSha;
            exportImagePolicyVersion = exportImage.policyVersion;
          }
        }
      } else if (candidates.length === 0) {
        errorMessage = '同一 Export artifact 中缺少商品图片';
      } else if (candidates.length > 1) {
        errorMessage = '同一商品编号在 ZIP 中存在多张候选图片';
        sourceImageEntry = candidates.map((candidate) => candidate.name).join(' | ');
        for (const candidate of candidates) {
          const extension = path.extname(candidate.name).toLowerCase();
          const target = resolveWithin(imagesDirectory, `${snapshot.productCode}${extension}`);
          fs.writeFileSync(target, await candidate.entry.async('nodebuffer'));
        }
      } else {
        // Legacy Export：无 image optimization manifest，直接使用 ZIP 内图片。
        sourceImageEntry = candidates[0].name;
        const extension = path.extname(sourceImageEntry).toLowerCase();
        const target = resolveWithin(imagesDirectory, `${snapshot.productCode}${extension}`);
        if (!isWithin(prepareDirectory, target)) throw new Error('图片解压路径超出 prepare 目录。');
        fs.writeFileSync(target, await candidates[0].entry.async('nodebuffer'));
        imagePath = target;
      }

      items.push({
        productCode: snapshot.productCode,
        productName: productNameFromSnapshot(snapshot.snapshotJson, snapshot.productCode),
        imagePath,
        status: 'PENDING',
        errorMessage,
        exportRunId,
        sourceArtifact: path.relative(path.dirname(source.zipPath), source.zipPath).replace(/\\/g, '/'),
        sourceImageEntry,
        exportImageSha256,
        exportImagePolicyVersion,
      });
    }
    writeManifest(manifestPath, items);
    const enginePreflight = runEnginePreflight(manifestPath);
    for (const [index, item] of items.entries()) {
      const exportImage = exportImageByCode?.get(item.productCode) ?? null;
      const engineItem = enginePreflight.items[index];
      const category = engineItem?.preflightCategory ?? '';
      if (exportImage?.imageStatus === 'DEFERRED_INVALID_IMAGE') {
        item.preflightStatus = 'INVALID_IMAGE';
        item.status = 'DEFERRED_INVALID_IMAGE';
        item.errorMessage =
          exportImage.deferredReasonMessage ||
          '原始图片无效或无法解码，本次不会进入 Dry Run 或上传。';
        item.imagePath = '';
        continue;
      }
      if (exportImage?.imageStatus === 'DEFERRED_IMAGE_OPTIMIZATION') {
        // Legacy Export #16 and earlier: keep excluding optimization deferred items.
        item.preflightStatus = 'IMAGE_OPTIMIZATION_DEFERRED';
        item.status = 'DEFERRED_IMAGE_OPTIMIZATION';
        item.errorMessage =
          exportImage.deferredReasonMessage ||
          '该商品图片无法在安全限制内完成优化，本次不会进入 Dry Run 或上传。';
        item.imagePath = '';
        continue;
      }
      if (exportImage?.imageStatus === 'DEFERRED_MISSING_IMAGE') {
        item.preflightStatus = 'MISSING_IMAGE';
        item.status = 'DEFERRED_MISSING_IMAGE';
        item.errorMessage = exportImage.deferredReasonMessage || item.errorMessage || '缺少商品图片';
        item.imagePath = '';
        continue;
      }
      if (item.errorMessage && /SHA-256|不一致/.test(item.errorMessage)) {
        item.preflightStatus = 'BLOCKED';
        item.status = 'BLOCKED';
        continue;
      }
      item.errorMessage = engineItem?.errorMessage || item.errorMessage;
      if (!category && !item.errorMessage) {
        item.preflightStatus = 'READY';
        item.status = 'PENDING';
      } else if (category === 'MISSING_IMAGE' || (!item.imagePath && /缺少|缺图|不存在/.test(item.errorMessage))) {
        item.preflightStatus = 'MISSING_IMAGE';
        item.status = 'DEFERRED_MISSING_IMAGE';
      } else {
        item.preflightStatus = 'BLOCKED';
        item.status = 'BLOCKED';
      }
    }
    writeManifest(manifestPath, items);
    const summaryBuffer = fs.readFileSync(source.summaryPath);
    const preflight = exportImageByCode
      ? buildPreflightSummaryFromItems(items)
      : normalizePreflightSummary(enginePreflight.summary);
    const document: PrepareDocument = {
      schemaVersion: 2,
      prepareId,
      state: 'READY',
      createdAt: new Date().toISOString(),
      exportRunId,
      shipmentNo: source.shipmentNo,
      exportedAt: source.exportedAt,
      manifestPath,
      artifactPaths: {
        excel: source.excelPath,
        zip: source.zipPath,
        summary: source.summaryPath,
      },
      artifactHashes: {
        excelSha256: sha256File(source.excelPath),
        zipSha256: sha256File(source.zipPath),
        summarySha256: sha256(summaryBuffer),
        snapshotSha256: sha256(source.items.map((item) => item.snapshotJson).join('\n')),
      },
      preflight,
      items,
    };
    fs.writeFileSync(documentPath, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
    return document;
  } catch (error) {
    const failed: PrepareDocument = {
      schemaVersion: 2,
      prepareId,
      state: 'FAILED',
      createdAt: new Date().toISOString(),
      exportRunId,
      shipmentNo: source.shipmentNo,
      exportedAt: source.exportedAt,
      manifestPath,
      artifactPaths: { excel: source.excelPath, zip: source.zipPath, summary: source.summaryPath },
      artifactHashes: { excelSha256: '', zipSha256: '', summarySha256: '', snapshotSha256: '' },
      preflight: {
        total: source.itemCount,
        uploadable: 0,
        missingImage: 0,
        duplicateProductCode: 0,
        invalidFormat: 0,
        invalidProductCode: 0,
        multipleImages: 0,
        totalItems: source.itemCount,
        readyItems: 0,
        missingImageItems: 0,
        imageOptimizationDeferredItems: 0,
        blockedItems: source.itemCount,
      },
      items: [],
      errorMessage: error instanceof Error ? error.message : String(error),
    };
    fs.writeFileSync(documentPath, `${JSON.stringify(failed, null, 2)}\n`, 'utf8');
    throw error;
  }
}

export function readPrepare(rawPrepareId: unknown): PrepareDocument {
  const prepareId = assertSafeId(rawPrepareId, 'prepareId');
  const documentPath = resolveWithin(HOTSNET_PREPARED_ROOT, prepareId, 'prepare.json');
  if (!fs.existsSync(documentPath)) throw new Error('找不到准备记录。');
  const prepared = JSON.parse(fs.readFileSync(documentPath, 'utf8')) as PrepareDocument;
  prepared.preflight = normalizePreflightSummary(prepared.preflight);
  return prepared;
}

export function rerunPreparedPreflight(rawPrepareId: unknown): PreflightSummary {
  const prepared = readPrepare(rawPrepareId);
  if (prepared.state !== 'READY') throw new Error('准备记录未完成。');
  // Prefer persisted item statuses (includes deferred optimization) over raw engine recount.
  if (prepared.items.length > 0) {
    return buildPreflightSummaryFromItems(prepared.items);
  }
  return runEnginePreflight(prepared.manifestPath).summary;
}

export function writeBatchManifest(
  prepared: PrepareDocument,
  runId: string,
  productCodes: string[],
): string {
  const allowed = new Map(readyItemsForPrepare(prepared.items).map((item) => [item.productCode, item]));
  const items = productCodes.map((code) => {
    const item = allowed.get(code);
    if (!item) throw new Error(`商品不是当前 prepareId 的 READY 商品：${code}`);
    return item;
  });
  const batchDirectory = resolveWithin(HOTSNET_PREPARED_ROOT, prepared.prepareId, 'batches');
  fs.mkdirSync(batchDirectory, { recursive: true });
  const manifestPath = resolveWithin(batchDirectory, `${assertSafeId(runId, 'runId')}.csv`);
  writeManifest(manifestPath, items);
  return manifestPath;
}

export function readyProductCodes(prepared: PrepareDocument): string[] {
  return readyItemsForPrepare(prepared.items).map((item) => item.productCode);
}

export function isPreparedItemReady(item: PreparedManifestItem): boolean {
  return preparedItemPreflightStatus(item) === 'READY';
}

export function getHotsnetRuntimeRoot(): string {
  ensureHotsnetRuntimeDirs();
  return HOTSNET_RUNTIME_ROOT;
}
