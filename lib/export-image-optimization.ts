import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { DATA_ROOT, relativeDataPath } from './paths';

function safeOriginalImageReference(absolutePath: string | null): string | null {
  if (!absolutePath) return null;
  try {
    const resolved = path.resolve(absolutePath);
    if (resolved.startsWith(path.resolve(DATA_ROOT))) {
      return relativeDataPath(resolved).replace(/\\/g, '/');
    }
  } catch {
    // Fall through to basename-only reference.
  }
  return path.basename(absolutePath);
}

export const EXPORT_IMAGE_POLICY_VERSION = 'v1';

export const EXPORT_IMAGE_POLICY = {
  version: EXPORT_IMAGE_POLICY_VERSION,
  maxLongEdge: 1920,
  targetBytes: 1_000_000,
  /** Soft warning threshold only — never defers READY. */
  largeImageWarningBytes: 1_500_000,
  jpegQualities: [88, 84, 80] as const,
  jpegFallbackLongEdge: 1600,
  jpegFallbackQualities: [82, 78] as const,
  jpegChromaSubsampling: '4:4:4' as const,
  jpegProgressive: true,
  mozjpeg: true,
  pngCompressionLevel: 9,
  concurrency: 3,
} as const;

export type ExportImageStatus =
  | 'READY_OPTIMIZED'
  | 'READY_ORIGINAL_FALLBACK'
  /** @deprecated Legacy Phase 5 status kept for reading old manifests. */
  | 'READY'
  | 'DEFERRED_MISSING_IMAGE'
  | 'DEFERRED_INVALID_IMAGE'
  /** @deprecated Legacy Phase 5 status kept for reading old manifests. */
  | 'DEFERRED_IMAGE_OPTIMIZATION'
  | 'BLOCKED';

export interface ExportImageManifestItem {
  exportItemSequence: number;
  productId: number;
  productCode: string;
  imageStatus: ExportImageStatus;
  originalImagePath: string | null;
  originalFilename: string | null;
  originalFormat: string | null;
  originalSha256: string | null;
  originalBytes: number | null;
  originalWidth: number | null;
  originalHeight: number | null;
  originalHasAlpha: boolean | null;
  originalOrientation: number | null;
  exportImageEntry: string | null;
  exportFilename: string | null;
  exportFormat: string | null;
  exportSha256: string | null;
  exportBytes: number | null;
  exportWidth: number | null;
  exportHeight: number | null;
  compressionApplied: boolean;
  resizeApplied: boolean;
  orientationApplied: boolean;
  formatConverted: boolean;
  qualityUsed: number | null;
  policyVersion: string;
  warningCodes: string[];
  optimizationAttempted: boolean;
  optimizationSucceeded: boolean;
  fallbackToOriginal: boolean;
  fallbackReason: string | null;
  deferredReasonCode: string | null;
  deferredReasonMessage: string | null;
}

export interface ExportImageOptimizationSummary {
  policyVersion: string;
  sharpVersion: string;
  totalItems: number;
  readyOptimizedItems: number;
  readyOriginalFallbackItems: number;
  readyItems: number;
  missingImageItems: number;
  invalidImageItems: number;
  /** Legacy alias for invalidImageItems (old Export #16 UI/readers). */
  imageOptimizationDeferredItems: number;
  blockedItems: number;
  largeImageWarnings: number;
  /** Bytes of originals that entered ZIP as READY (optimized or fallback). */
  readyOriginalTotalBytes: number;
  exportTotalBytes: number;
  bytesSaved: number;
  reductionPercent: number;
  fallbackOriginalTotalBytes: number;
  deferredOriginalTotalBytes: number;
  /** @deprecated Prefer readyOriginalTotalBytes; kept for older UI readers. */
  originalTotalBytes: number;
  processedItems: number;
  averageImageMs: number;
  totalOptimizationMs: number;
  peakConcurrency: number;
}

export interface OptimizeExportImagesResult {
  items: ExportImageManifestItem[];
  summary: ExportImageOptimizationSummary;
}

export function isExportImageReady(status: ExportImageStatus | string | null | undefined): boolean {
  return (
    status === 'READY_OPTIMIZED' ||
    status === 'READY_ORIGINAL_FALLBACK' ||
    status === 'READY'
  );
}

function sha256Buffer(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function extensionOf(filePath: string): string {
  return path.extname(filePath).toLowerCase();
}

function formatFromExt(ext: string): string {
  if (ext === '.jpg' || ext === '.jpeg') return 'jpeg';
  if (ext === '.png') return 'png';
  if (ext === '.webp') return 'webp';
  return ext.replace(/^\./, '') || 'unknown';
}

function isSupportedInput(ext: string): boolean {
  return ext === '.jpg' || ext === '.jpeg' || ext === '.png' || ext === '.webp';
}

function exportExtForOriginal(ext: string): string {
  if (ext === '.jpeg') return '.jpg';
  return ext;
}

async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<{ results: R[]; peakConcurrency: number }> {
  const results = new Array<R>(items.length);
  let next = 0;
  let active = 0;
  let peak = 0;
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const launch = () => {
      while (active < concurrency && next < items.length) {
        const index = next;
        next += 1;
        active += 1;
        peak = Math.max(peak, active);
        worker(items[index], index)
          .then((value) => {
            results[index] = value;
            active -= 1;
            if (next >= items.length && active === 0 && !settled) {
              settled = true;
              resolve();
              return;
            }
            launch();
          })
          .catch((error) => {
            if (!settled) {
              settled = true;
              reject(error);
            }
          });
      }
      if (items.length === 0 && !settled) {
        settled = true;
        resolve();
      }
    };
    launch();
  });
  return { results, peakConcurrency: peak };
}

async function encodeJpeg(
  pipeline: ReturnType<typeof sharp>,
  width: number,
  height: number,
  quality: number,
): Promise<Buffer> {
  return pipeline
    .clone()
    .rotate()
    .resize({
      width: width > 0 ? width : undefined,
      height: height > 0 ? height : undefined,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .toColorspace('srgb')
    .jpeg({
      quality,
      chromaSubsampling: EXPORT_IMAGE_POLICY.jpegChromaSubsampling,
      progressive: EXPORT_IMAGE_POLICY.jpegProgressive,
      mozjpeg: EXPORT_IMAGE_POLICY.mozjpeg,
      force: true,
    })
    .toBuffer();
}

async function encodePng(pipeline: ReturnType<typeof sharp>, maxLongEdge: number): Promise<Buffer> {
  return pipeline
    .clone()
    .rotate()
    .resize({
      width: maxLongEdge,
      height: maxLongEdge,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .png({ compressionLevel: EXPORT_IMAGE_POLICY.pngCompressionLevel, force: true })
    .toBuffer();
}

function baseManifest(
  sequence: number,
  productId: number,
  productCode: string,
  status: ExportImageStatus,
  extras: Partial<ExportImageManifestItem> = {},
): ExportImageManifestItem {
  return {
    exportItemSequence: sequence,
    productId,
    productCode,
    imageStatus: status,
    originalImagePath: null,
    originalFilename: null,
    originalFormat: null,
    originalSha256: null,
    originalBytes: null,
    originalWidth: null,
    originalHeight: null,
    originalHasAlpha: null,
    originalOrientation: null,
    exportImageEntry: null,
    exportFilename: null,
    exportFormat: null,
    exportSha256: null,
    exportBytes: null,
    exportWidth: null,
    exportHeight: null,
    compressionApplied: false,
    resizeApplied: false,
    orientationApplied: false,
    formatConverted: false,
    qualityUsed: null,
    policyVersion: EXPORT_IMAGE_POLICY_VERSION,
    warningCodes: [],
    optimizationAttempted: false,
    optimizationSucceeded: false,
    fallbackToOriginal: false,
    fallbackReason: null,
    deferredReasonCode: null,
    deferredReasonMessage: null,
    ...extras,
  };
}

function largeWarningCodes(bytes: number | null | undefined): string[] {
  if ((bytes ?? 0) > EXPORT_IMAGE_POLICY.largeImageWarningBytes) {
    return ['EXPORT_IMAGE_LARGE'];
  }
  return [];
}

async function writeOriginalFallback(input: {
  sequence: number;
  productId: number;
  productCode: string;
  sourceAbsolutePath: string;
  imagesOutputDir: string;
  originalBuffer: Buffer;
  originalSha256: string;
  originalBytes: number;
  originalFilename: string;
  ext: string;
  originalWidth: number | null;
  originalHeight: number | null;
  originalHasAlpha: boolean | null;
  originalOrientation: number | null;
  fallbackReason: string;
}): Promise<ExportImageManifestItem> {
  const {
    sequence,
    productId,
    productCode,
    sourceAbsolutePath,
    imagesOutputDir,
    originalBuffer,
    originalSha256,
    originalBytes,
    originalFilename,
    ext,
    originalWidth,
    originalHeight,
    originalHasAlpha,
    originalOrientation,
    fallbackReason,
  } = input;
  const exportExt = exportExtForOriginal(ext);
  const exportFilename = `${productCode}${exportExt}`;
  const exportPath = path.join(imagesOutputDir, exportFilename);
  for (const stale of fs.readdirSync(imagesOutputDir)) {
    if (stale.startsWith(`${productCode}.`) && stale !== exportFilename) {
      try {
        fs.unlinkSync(path.join(imagesOutputDir, stale));
      } catch {
        // Best-effort cleanup of failed optimized temps.
      }
    }
  }
  fs.writeFileSync(exportPath, originalBuffer);
  const copied = fs.readFileSync(exportPath);
  const copiedSha = sha256Buffer(copied);
  if (copiedSha !== originalSha256) {
    throw new Error('原图回退副本 SHA 与原图不一致');
  }
  await sharp(copied, { failOn: 'error' }).metadata();
  return baseManifest(sequence, productId, productCode, 'READY_ORIGINAL_FALLBACK', {
    originalImagePath: safeOriginalImageReference(sourceAbsolutePath),
    originalFilename,
    originalFormat: formatFromExt(ext),
    originalSha256,
    originalBytes,
    originalWidth,
    originalHeight,
    originalHasAlpha,
    originalOrientation,
    exportImageEntry: `images/${exportFilename}`,
    exportFilename,
    exportFormat: formatFromExt(exportExt),
    exportSha256: copiedSha,
    exportBytes: copied.length,
    exportWidth: originalWidth,
    exportHeight: originalHeight,
    warningCodes: largeWarningCodes(copied.length),
    optimizationAttempted: true,
    optimizationSucceeded: false,
    fallbackToOriginal: true,
    fallbackReason,
  });
}

export async function optimizeOneExportImage(input: {
  sequence: number;
  productId: number;
  productCode: string;
  sourceAbsolutePath: string | null;
  imagesOutputDir: string;
}): Promise<ExportImageManifestItem> {
  const { sequence, productId, productCode, sourceAbsolutePath, imagesOutputDir } = input;
  fs.mkdirSync(imagesOutputDir, { recursive: true });
  if (!sourceAbsolutePath) {
    return baseManifest(sequence, productId, productCode, 'DEFERRED_MISSING_IMAGE', {
      deferredReasonCode: 'MISSING_IMAGE',
      deferredReasonMessage: '缺少来源图片',
    });
  }
  if (!fs.existsSync(sourceAbsolutePath)) {
    return baseManifest(sequence, productId, productCode, 'DEFERRED_MISSING_IMAGE', {
      originalImagePath: safeOriginalImageReference(sourceAbsolutePath),
      originalFilename: path.basename(sourceAbsolutePath),
      deferredReasonCode: 'MISSING_IMAGE',
      deferredReasonMessage: '来源图片文件不存在',
    });
  }

  const originalBytes = fs.statSync(sourceAbsolutePath).size;
  const originalBuffer = fs.readFileSync(sourceAbsolutePath);
  const originalSha256 = sha256Buffer(originalBuffer);
  const ext = extensionOf(sourceAbsolutePath);
  const originalFilename = path.basename(sourceAbsolutePath);

  if (!isSupportedInput(ext)) {
    return baseManifest(sequence, productId, productCode, 'DEFERRED_INVALID_IMAGE', {
      originalImagePath: safeOriginalImageReference(sourceAbsolutePath),
      originalFilename,
      originalFormat: formatFromExt(ext),
      originalSha256,
      originalBytes,
      deferredReasonCode: 'UNSUPPORTED_FORMAT',
      deferredReasonMessage: `不支持的图片格式：${ext || 'unknown'}`,
    });
  }

  let meta: Awaited<ReturnType<ReturnType<typeof sharp>['metadata']>>;
  try {
    meta = await sharp(originalBuffer, { failOn: 'error' }).metadata();
  } catch (error) {
    return baseManifest(sequence, productId, productCode, 'DEFERRED_INVALID_IMAGE', {
      originalImagePath: safeOriginalImageReference(sourceAbsolutePath),
      originalFilename,
      originalFormat: formatFromExt(ext),
      originalSha256,
      originalBytes,
      deferredReasonCode: 'DECODE_FAILED',
      deferredReasonMessage: error instanceof Error ? error.message : '图片无法解码',
    });
  }

  const originalWidth = meta.width ?? null;
  const originalHeight = meta.height ?? null;
  const originalHasAlpha = Boolean(meta.hasAlpha);
  const originalOrientation = meta.orientation ?? null;
  const longEdge = Math.max(originalWidth ?? 0, originalHeight ?? 0);
  const needsOrientation = Boolean(originalOrientation && originalOrientation > 1);
  const pipeline = sharp(originalBuffer, { failOn: 'error' }).rotate();
  const originalFields = {
    originalImagePath: safeOriginalImageReference(sourceAbsolutePath),
    originalFilename,
    originalFormat: formatFromExt(ext),
    originalSha256,
    originalBytes,
    originalWidth,
    originalHeight,
    originalHasAlpha,
    originalOrientation,
  };

  const canPassthroughJpeg =
    (ext === '.jpg' || ext === '.jpeg') &&
    !originalHasAlpha &&
    longEdge > 0 &&
    longEdge <= EXPORT_IMAGE_POLICY.maxLongEdge &&
    originalBytes <= EXPORT_IMAGE_POLICY.targetBytes &&
    !needsOrientation;

  try {
    if (canPassthroughJpeg) {
      const exportFilename = `${productCode}.jpg`;
      const exportPath = path.join(imagesOutputDir, exportFilename);
      fs.writeFileSync(exportPath, originalBuffer);
      return baseManifest(sequence, productId, productCode, 'READY_OPTIMIZED', {
        ...originalFields,
        originalFormat: 'jpeg',
        exportImageEntry: `images/${exportFilename}`,
        exportFilename,
        exportFormat: 'jpeg',
        exportSha256: originalSha256,
        exportBytes: originalBytes,
        exportWidth: originalWidth,
        exportHeight: originalHeight,
        warningCodes: largeWarningCodes(originalBytes),
        optimizationAttempted: true,
        optimizationSucceeded: true,
      });
    }

    const keepPng = originalHasAlpha && (ext === '.png' || ext === '.webp');
    if (keepPng) {
      let output = await encodePng(pipeline, EXPORT_IMAGE_POLICY.maxLongEdge);
      if (output.length > EXPORT_IMAGE_POLICY.largeImageWarningBytes) {
        const tighter = await encodePng(pipeline, EXPORT_IMAGE_POLICY.jpegFallbackLongEdge);
        if (tighter.length < output.length) output = tighter;
      }
      const outMeta = await sharp(output, { failOn: 'error' }).metadata();
      const exportFilename = `${productCode}.png`;
      const exportPath = path.join(imagesOutputDir, exportFilename);
      fs.writeFileSync(exportPath, output);
      return baseManifest(sequence, productId, productCode, 'READY_OPTIMIZED', {
        ...originalFields,
        exportImageEntry: `images/${exportFilename}`,
        exportFilename,
        exportFormat: 'png',
        exportSha256: sha256Buffer(output),
        exportBytes: output.length,
        exportWidth: outMeta.width ?? null,
        exportHeight: outMeta.height ?? null,
        compressionApplied: true,
        resizeApplied: longEdge > EXPORT_IMAGE_POLICY.maxLongEdge,
        orientationApplied: needsOrientation,
        formatConverted: ext !== '.png',
        warningCodes: largeWarningCodes(output.length),
        optimizationAttempted: true,
        optimizationSucceeded: true,
      });
    }

    let chosen: { buffer: Buffer; quality: number; maxEdge: number } | null = null;
    for (const quality of EXPORT_IMAGE_POLICY.jpegQualities) {
      const buffer = await encodeJpeg(
        pipeline,
        EXPORT_IMAGE_POLICY.maxLongEdge,
        EXPORT_IMAGE_POLICY.maxLongEdge,
        quality,
      );
      chosen = { buffer, quality, maxEdge: EXPORT_IMAGE_POLICY.maxLongEdge };
      if (buffer.length <= EXPORT_IMAGE_POLICY.targetBytes) break;
    }
    if (chosen && chosen.buffer.length > EXPORT_IMAGE_POLICY.largeImageWarningBytes) {
      for (const quality of EXPORT_IMAGE_POLICY.jpegFallbackQualities) {
        const buffer = await encodeJpeg(
          pipeline,
          EXPORT_IMAGE_POLICY.jpegFallbackLongEdge,
          EXPORT_IMAGE_POLICY.jpegFallbackLongEdge,
          quality,
        );
        if (!chosen || buffer.length < chosen.buffer.length) {
          chosen = { buffer, quality, maxEdge: EXPORT_IMAGE_POLICY.jpegFallbackLongEdge };
        }
        if (buffer.length <= EXPORT_IMAGE_POLICY.targetBytes) break;
      }
    }
    if (!chosen) {
      return writeOriginalFallback({
        sequence,
        productId,
        productCode,
        sourceAbsolutePath,
        imagesOutputDir,
        originalBuffer,
        originalSha256,
        originalBytes,
        originalFilename,
        ext,
        originalWidth,
        originalHeight,
        originalHasAlpha,
        originalOrientation,
        fallbackReason: '编码器未产生输出，已安全使用原图',
      });
    }

    const outMeta = await sharp(chosen.buffer, { failOn: 'error' }).metadata();
    const exportFilename = `${productCode}.jpg`;
    const exportPath = path.join(imagesOutputDir, exportFilename);
    fs.writeFileSync(exportPath, chosen.buffer);
    return baseManifest(sequence, productId, productCode, 'READY_OPTIMIZED', {
      ...originalFields,
      exportImageEntry: `images/${exportFilename}`,
      exportFilename,
      exportFormat: 'jpeg',
      exportSha256: sha256Buffer(chosen.buffer),
      exportBytes: chosen.buffer.length,
      exportWidth: outMeta.width ?? null,
      exportHeight: outMeta.height ?? null,
      compressionApplied: true,
      resizeApplied: longEdge > chosen.maxEdge || needsOrientation,
      orientationApplied: needsOrientation,
      formatConverted: !(ext === '.jpg' || ext === '.jpeg'),
      qualityUsed: chosen.quality,
      warningCodes: largeWarningCodes(chosen.buffer.length),
      optimizationAttempted: true,
      optimizationSucceeded: true,
    });
  } catch (error) {
    try {
      return await writeOriginalFallback({
        sequence,
        productId,
        productCode,
        sourceAbsolutePath,
        imagesOutputDir,
        originalBuffer,
        originalSha256,
        originalBytes,
        originalFilename,
        ext,
        originalWidth,
        originalHeight,
        originalHasAlpha,
        originalOrientation,
        fallbackReason: error instanceof Error ? error.message : '图片优化失败，已安全使用原图',
      });
    } catch (fallbackError) {
      return baseManifest(sequence, productId, productCode, 'DEFERRED_INVALID_IMAGE', {
        ...originalFields,
        deferredReasonCode: 'FALLBACK_FAILED',
        deferredReasonMessage:
          fallbackError instanceof Error ? fallbackError.message : '原图回退失败',
        optimizationAttempted: true,
        optimizationSucceeded: false,
        fallbackToOriginal: false,
        fallbackReason: error instanceof Error ? error.message : '图片优化失败',
      });
    }
  }
}

export async function optimizeExportImages(input: {
  items: Array<{ productId: number; productCode: string; sourceAbsolutePath: string | null }>;
  imagesOutputDir: string;
  concurrency?: number;
}): Promise<OptimizeExportImagesResult> {
  const started = Date.now();
  fs.mkdirSync(input.imagesOutputDir, { recursive: true });
  const concurrency = Math.max(1, Math.min(4, input.concurrency ?? EXPORT_IMAGE_POLICY.concurrency));
  const { results, peakConcurrency } = await mapPool(input.items, concurrency, async (item, index) =>
    optimizeOneExportImage({
      sequence: index + 1,
      productId: item.productId,
      productCode: item.productCode,
      sourceAbsolutePath: item.sourceAbsolutePath,
      imagesOutputDir: input.imagesOutputDir,
    }),
  );

  const readyOptimizedItems = results.filter((item) => item.imageStatus === 'READY_OPTIMIZED').length;
  const readyOriginalFallbackItems = results.filter(
    (item) => item.imageStatus === 'READY_ORIGINAL_FALLBACK',
  ).length;
  const legacyReady = results.filter((item) => item.imageStatus === 'READY').length;
  const readyItems = readyOptimizedItems + readyOriginalFallbackItems + legacyReady;
  const missingImageItems = results.filter((item) => item.imageStatus === 'DEFERRED_MISSING_IMAGE').length;
  const invalidImageItems = results.filter(
    (item) =>
      item.imageStatus === 'DEFERRED_INVALID_IMAGE' ||
      item.imageStatus === 'DEFERRED_IMAGE_OPTIMIZATION',
  ).length;
  const blockedItems = results.filter((item) => item.imageStatus === 'BLOCKED').length;
  const largeImageWarnings = results.filter((item) => item.warningCodes.includes('EXPORT_IMAGE_LARGE')).length;

  const readyItemsList = results.filter((item) => isExportImageReady(item.imageStatus));
  const readyOriginalTotalBytes = readyItemsList.reduce((sum, item) => sum + (item.originalBytes ?? 0), 0);
  const exportTotalBytes = readyItemsList.reduce((sum, item) => sum + (item.exportBytes ?? 0), 0);
  const bytesSaved = Math.max(0, readyOriginalTotalBytes - exportTotalBytes);
  const fallbackOriginalTotalBytes = results
    .filter((item) => item.imageStatus === 'READY_ORIGINAL_FALLBACK')
    .reduce((sum, item) => sum + (item.originalBytes ?? 0), 0);
  const deferredOriginalTotalBytes = results
    .filter(
      (item) =>
        item.imageStatus === 'DEFERRED_MISSING_IMAGE' ||
        item.imageStatus === 'DEFERRED_INVALID_IMAGE' ||
        item.imageStatus === 'DEFERRED_IMAGE_OPTIMIZATION',
    )
    .reduce((sum, item) => sum + (item.originalBytes ?? 0), 0);

  const totalOptimizationMs = Date.now() - started;
  const summary: ExportImageOptimizationSummary = {
    policyVersion: EXPORT_IMAGE_POLICY_VERSION,
    sharpVersion: sharp.versions.sharp,
    totalItems: results.length,
    readyOptimizedItems,
    readyOriginalFallbackItems,
    readyItems,
    missingImageItems,
    invalidImageItems,
    imageOptimizationDeferredItems: invalidImageItems,
    blockedItems,
    largeImageWarnings,
    readyOriginalTotalBytes,
    exportTotalBytes,
    bytesSaved,
    reductionPercent:
      readyOriginalTotalBytes > 0
        ? Math.round((bytesSaved / readyOriginalTotalBytes) * 1000) / 10
        : 0,
    fallbackOriginalTotalBytes,
    deferredOriginalTotalBytes,
    originalTotalBytes: readyOriginalTotalBytes,
    processedItems: results.length,
    averageImageMs: results.length > 0 ? Math.round(totalOptimizationMs / results.length) : 0,
    totalOptimizationMs,
    peakConcurrency,
  };
  return { items: results, summary };
}

export function writeExportImageManifest(filePath: string, payload: OptimizeExportImagesResult): void {
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(
    tmp,
    `${JSON.stringify(
      {
        schemaVersion: 2,
        policyVersion: EXPORT_IMAGE_POLICY_VERSION,
        sharpVersion: payload.summary.sharpVersion,
        libvipsVersion: sharp.versions.vips,
        createdAt: new Date().toISOString(),
        summary: payload.summary,
        items: payload.items,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  fs.renameSync(tmp, filePath);
}

export function readExportImageManifest(filePath: string): {
  summary: ExportImageOptimizationSummary;
  items: ExportImageManifestItem[];
} | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as {
      summary?: ExportImageOptimizationSummary;
      items?: ExportImageManifestItem[];
    };
    if (!parsed.summary || !Array.isArray(parsed.items)) return null;
    return { summary: parsed.summary, items: parsed.items };
  } catch {
    return null;
  }
}
