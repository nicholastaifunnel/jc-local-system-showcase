import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { closeDb, getDb, runMigrations } from '@/lib/db';
import { DATA_ROOT, relativeDataPath } from '@/lib/paths';
import {
  EXPORT_IMAGE_POLICY_VERSION,
  type ExportImageManifestItem,
  type ExportImageOptimizationSummary,
} from '@/lib/export-image-optimization';

export interface HotsnetExportFixtureOptions {
  codes: string[];
  excelCodes?: string[];
  missingCodes?: string[];
  multipleCodes?: string[];
  unsupportedCodes?: string[];
  /** Codes marked DEFERRED_INVALID_IMAGE in export-image-manifest.json and omitted from ZIP. */
  optimizationDeferredCodes?: string[];
  /** Legacy alias used by older tests — same as optimizationDeferredCodes. */
  invalidImageCodes?: string[];
  /** When true (or when deferred/invalid codes are set), write export-image-manifest.json. */
  withImageOptimizationManifest?: boolean;
  includeTraversal?: boolean;
  inactiveProducts?: boolean;
  existingShipment?: { id: number; shipmentNo: string };
}

function sha256(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function sha256Buffer(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export async function createHotsnetExportFixture(options: HotsnetExportFixtureOptions) {
  runMigrations();
  const db = getDb();
  const token = crypto.randomBytes(4).toString('hex');
  const document = db
    .prepare(
      `INSERT INTO source_documents
       (original_filename, stored_path, sha256, parse_status, order_count, parser_version)
       VALUES (?, ?, ?, 'success', 1, 'fixture')`,
    )
    .run(`hotsnet-${token}.pdf`, `files/pdfs/hotsnet-${token}.pdf`, `hotsnet-${token}`);
  const documentId = Number(document.lastInsertRowid);
  const order = db
    .prepare(
      `INSERT INTO orders
       (document_id, order_no_original, order_no_normalized, original_total_rmb, exchange_rate_snapshot)
       VALUES (?, ?, ?, 10, 1.6)`,
    )
    .run(documentId, `ORDER-${token}`, `ORDER-${token}`);
  const orderId = Number(order.lastInsertRowid);
  const shipmentNo = options.existingShipment?.shipmentNo ?? `HOTSNET-${token}`;
  const shipmentId = options.existingShipment?.id ?? Number(
    db.prepare(`INSERT INTO shipments (shipment_no, display_name, next_product_code) VALUES (?, ?, 'H001')`)
      .run(shipmentNo, `Hotsnet Fixture ${token}`).lastInsertRowid,
  );

  const missingSet = new Set(options.missingCodes ?? []);
  const optDeferredSet = new Set([
    ...(options.optimizationDeferredCodes ?? []),
    ...(options.invalidImageCodes ?? []),
  ]);
  const writeImageManifest =
    Boolean(options.withImageOptimizationManifest) || optDeferredSet.size > 0;

  const snapshots: Array<{ productId: number; productCode: string; snapshotJson: string; hasImage: number }> = [];
  for (let index = 0; index < options.codes.length; index += 1) {
    const code = options.codes[index];
    const product = db
      .prepare(
        `INSERT INTO products
         (order_id, document_id, pdf_item_index, original_name, original_quantity,
          original_unit_price_rmb, original_line_total_rmb, short_name, short_name_status,
          current_quantity, source_type, active)
         VALUES (?, ?, ?, ?, 1, 10, 10, ?, 'completed', 1, 'import', ?)`,
      )
      .run(orderId, documentId, index + 1, `Fixture ${code}`, `Fixture ${code}`, options.inactiveProducts ? 0 : 1);
    const productId = Number(product.lastInsertRowid);
    const hasImage = missingSet.has(code) || optDeferredSet.has(code) ? 0 : 1;
    const snapshotJson = JSON.stringify({
      productId,
      productCode: code,
      shortName: `Fixture ${code}`,
      liveNameSuffix: '',
      originalName: `Fixture ${code}`,
      quantity: 1,
      unitCostMyr: 1,
      sellingPriceMyr: 2,
      imagePath: missingSet.has(code) ? null : `files/images/${productId}.jpg`,
    });
    snapshots.push({ productId, productCode: code, snapshotJson, hasImage });
  }

  const stamp = `2026-07-19_${token}`;
  const exportDirectory = path.join(DATA_ROOT, 'exports', shipmentNo, stamp);
  fs.mkdirSync(exportDirectory, { recursive: true });
  const excelPath = path.join(exportDirectory, 'Live_Import.xlsx');
  const summaryPath = path.join(exportDirectory, 'export-summary.json');
  const imageManifestPath = path.join(exportDirectory, 'export-image-manifest.json');
  const zipPath = path.join(exportDirectory, `JC_EXPORT_${shipmentNo}_${stamp}.zip`);
  const excelCodes = options.excelCodes ?? options.codes;
  const worksheet = XLSX.utils.json_to_sheet(
    excelCodes.map((code) => ({
      产品名字: `${code} Fixture ${code}`,
      产品数量: 1,
      本钱价: 1,
      卖价: 2,
      规格: `${code}:1`,
    })),
  );
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Live_Import');
  XLSX.writeFile(workbook, excelPath);

  const zip = new JSZip();
  zip.file('Live_Import.xlsx', fs.readFileSync(excelPath));

  const imageManifestItems: ExportImageManifestItem[] = [];
  let exportTotalBytes = 0;
  let originalTotalBytes = 0;

  for (let index = 0; index < options.codes.length; index += 1) {
    const code = options.codes[index];
    const snapshot = snapshots[index];
    if (missingSet.has(code)) {
      imageManifestItems.push({
        exportItemSequence: index + 1,
        productId: snapshot.productId,
        productCode: code,
        imageStatus: 'DEFERRED_MISSING_IMAGE',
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
        deferredReasonCode: 'MISSING_IMAGE',
        deferredReasonMessage: '缺少来源图片',
      });
      continue;
    }
    if (optDeferredSet.has(code)) {
      originalTotalBytes += 5_000_000;
      imageManifestItems.push({
        exportItemSequence: index + 1,
        productId: snapshot.productId,
        productCode: code,
        imageStatus: 'DEFERRED_INVALID_IMAGE',
        originalImagePath: `files/images/${snapshot.productId}.jpg`,
        originalFilename: `${snapshot.productId}.jpg`,
        originalFormat: 'jpeg',
        originalSha256: sha256Buffer(Buffer.from(`corrupt-${code}`)),
        originalBytes: 5_000_000,
        originalWidth: 4000,
        originalHeight: 4000,
        originalHasAlpha: false,
        originalOrientation: 1,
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
        optimizationAttempted: true,
        optimizationSucceeded: false,
        fallbackToOriginal: false,
        fallbackReason: null,
        deferredReasonCode: 'DECODE_FAILED',
        deferredReasonMessage: '原始图片无效或无法解码，本次不会进入 Dry Run 或上传。',
      });
      continue;
    }
    if (options.unsupportedCodes?.includes(code)) {
      zip.file(`images/${code}.gif`, Buffer.from(`gif-${code}`));
      continue;
    }
    const imageBytes = Buffer.from(`jpg-${code}`);
    zip.file(`images/${code}.jpg`, imageBytes);
    if (options.multipleCodes?.includes(code)) {
      zip.file(`images/${code}.png`, Buffer.from(`png-${code}`));
    }
    originalTotalBytes += imageBytes.length;
    exportTotalBytes += imageBytes.length;
    imageManifestItems.push({
      exportItemSequence: index + 1,
      productId: snapshot.productId,
      productCode: code,
      imageStatus: 'READY_OPTIMIZED',
      originalImagePath: `files/images/${snapshot.productId}.jpg`,
      originalFilename: `${snapshot.productId}.jpg`,
      originalFormat: 'jpeg',
      originalSha256: sha256Buffer(imageBytes),
      originalBytes: imageBytes.length,
      originalWidth: 800,
      originalHeight: 800,
      originalHasAlpha: false,
      originalOrientation: 1,
      exportImageEntry: `images/${code}.jpg`,
      exportFilename: `${code}.jpg`,
      exportFormat: 'jpeg',
      exportSha256: sha256Buffer(imageBytes),
      exportBytes: imageBytes.length,
      exportWidth: 800,
      exportHeight: 800,
      compressionApplied: false,
      resizeApplied: false,
      orientationApplied: false,
      formatConverted: false,
      qualityUsed: null,
      policyVersion: EXPORT_IMAGE_POLICY_VERSION,
      warningCodes: [],
      optimizationAttempted: true,
      optimizationSucceeded: true,
      fallbackToOriginal: false,
      fallbackReason: null,
      deferredReasonCode: null,
      deferredReasonMessage: null,
    });
  }
  if (options.includeTraversal) zip.file('../escape.jpg', Buffer.from('unsafe'));

  const readyItems = imageManifestItems.filter((item) =>
    ['READY', 'READY_OPTIMIZED', 'READY_ORIGINAL_FALLBACK'].includes(item.imageStatus),
  ).length;
  const missingImageItems = imageManifestItems.filter(
    (item) => item.imageStatus === 'DEFERRED_MISSING_IMAGE',
  ).length;
  const invalidImageItems = imageManifestItems.filter(
    (item) =>
      item.imageStatus === 'DEFERRED_INVALID_IMAGE' ||
      item.imageStatus === 'DEFERRED_IMAGE_OPTIMIZATION',
  ).length;
  const readyOptimizedItems = imageManifestItems.filter(
    (item) => item.imageStatus === 'READY_OPTIMIZED' || item.imageStatus === 'READY',
  ).length;
  const readyOriginalFallbackItems = imageManifestItems.filter(
    (item) => item.imageStatus === 'READY_ORIGINAL_FALLBACK',
  ).length;
  const imageSummary: ExportImageOptimizationSummary = {
    policyVersion: EXPORT_IMAGE_POLICY_VERSION,
    sharpVersion: 'fixture',
    totalItems: options.codes.length,
    readyOptimizedItems,
    readyOriginalFallbackItems,
    readyItems,
    missingImageItems,
    invalidImageItems,
    imageOptimizationDeferredItems: invalidImageItems,
    blockedItems: 0,
    largeImageWarnings: 0,
    readyOriginalTotalBytes: exportTotalBytes,
    exportTotalBytes,
    bytesSaved: Math.max(0, originalTotalBytes - exportTotalBytes),
    reductionPercent:
      originalTotalBytes > 0
        ? Math.round(((originalTotalBytes - exportTotalBytes) / originalTotalBytes) * 1000) / 10
        : 0,
    fallbackOriginalTotalBytes: 0,
    deferredOriginalTotalBytes: 0,
    originalTotalBytes: exportTotalBytes,
    processedItems: options.codes.length,
    averageImageMs: 1,
    totalOptimizationMs: 1,
    peakConcurrency: 1,
  };

  const summary = {
    shipmentId,
    shipmentNo,
    exportedAt: new Date().toISOString(),
    itemCount: options.codes.length,
    withImage: snapshots.filter((item) => item.hasImage === 1).length,
    missingImage: snapshots.filter((item) => item.hasImage === 0).length,
    ...(writeImageManifest
      ? {
          imageOptimization: imageSummary,
          readyImageItems: readyItems,
          missingImageItems,
          imageOptimizationDeferredItems: invalidImageItems,
          invalidImageItems,
        }
      : {}),
  };
  fs.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  zip.file('export-summary.json', fs.readFileSync(summaryPath));

  if (writeImageManifest) {
    fs.writeFileSync(
      imageManifestPath,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          policyVersion: EXPORT_IMAGE_POLICY_VERSION,
          sharpVersion: 'fixture',
          libvipsVersion: 'fixture',
          createdAt: new Date().toISOString(),
          summary: imageSummary,
          items: imageManifestItems,
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
    zip.file('export-image-manifest.json', fs.readFileSync(imageManifestPath));
  }

  fs.writeFileSync(zipPath, await zip.generateAsync({ type: 'nodebuffer' }));

  const run = db
    .prepare(
      `INSERT INTO export_runs
       (shipment_id, item_count, excel_path, zip_path, summary_json)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(
      shipmentId,
      options.codes.length,
      relativeDataPath(excelPath),
      relativeDataPath(zipPath),
      JSON.stringify(summary),
    );
  const exportRunId = Number(run.lastInsertRowid);
  const insertItem = db.prepare(
    `INSERT INTO export_items
     (export_run_id, product_id, product_code, short_name, quantity, unit_cost_myr,
      selling_price_myr_snapshot, has_image, snapshot_json)
     VALUES (?, ?, ?, ?, 1, 1, 2, ?, ?)`,
  );
  for (const snapshot of snapshots) {
    insertItem.run(
      exportRunId,
      snapshot.productId,
      snapshot.productCode,
      `Fixture ${snapshot.productCode}`,
      snapshot.hasImage,
      snapshot.snapshotJson,
    );
  }
  closeDb();
  return {
    exportRunId,
    shipmentNo,
    exportDirectory,
    excelPath,
    zipPath,
    summaryPath,
    imageManifestPath: writeImageManifest ? imageManifestPath : null,
    hashes: { excel: sha256(excelPath), zip: sha256(zipPath), summary: sha256(summaryPath) },
  };
}

export function fileSha256(filePath: string): string {
  return sha256(filePath);
}
