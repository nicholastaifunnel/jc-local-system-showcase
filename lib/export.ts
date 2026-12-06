import * as XLSX from 'xlsx';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import JSZip from 'jszip';
import { getDb } from './db';
import { EXPORT_DIR, relativeDataPath, resolveDataPath } from './paths';
import { findDuplicateCodes } from './product-code';
import { logger } from './logger';
import { composeLiveDisplayName } from './live-display-name';
import { activeProductShapePredicate } from './active-product-shape';
import { isMissingSellingPrice, roundMoneyMyr } from './selling-price';
import {
  isExportImageReady,
  optimizeExportImages,
  writeExportImageManifest,
  type ExportImageOptimizationSummary,
} from './export-image-optimization';

export const LIVE_COLUMNS = ['产品名字', '产品数量', '本钱价', '卖价', '规格'] as const;

export interface ExportItem {
  productId: number;
  productCode: string;
  shortName: string;
  liveNameSuffix: string;
  originalName: string;
  quantity: number;
  unitCostMyr: number;
  sellingPriceMyr: number | null;
  imagePath: string | null;
}

export interface ExportPreview {
  eligibleCount: number;
  withImageCount: number;
  missingImageCount: number;
  missingSellingPriceCount: number;
  missingSellingPriceCodes: string[];
  duplicateCodes: string[];
  items: ExportItem[];
}

export interface ExportRunResult {
  excelPath: string;
  zipPath: string;
  itemCount: number;
  exportDir: string;
  excelDownloadUrl: string;
  zipDownloadUrl: string;
  exportDirRelative: string;
  imageOptimization?: ExportImageOptimizationSummary;
}

export function makeExportTimestamp(): string {
  const now = new Date();
  const iso = now.toISOString().replace(/[:.]/g, '-');
  // Include milliseconds to avoid same-second collision under atomic rename.
  return `${iso.slice(0, 19).replace('T', '_')}_${String(now.getMilliseconds()).padStart(3, '0')}`;
}

export function getExportPreview(shipmentId: number): ExportPreview {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT rr.product_id, rr.product_code, rr.received_quantity,
              p.short_name, p.live_name_suffix, p.original_name,
              COALESCE(rr.reference_unit_cost_myr, p.reference_unit_cost_myr) as unit_cost_myr,
              p.selling_price_myr as selling_price_myr,
              pi.stored_path as image_path
       FROM receiving_records rr
       JOIN products p ON p.id = rr.product_id
       JOIN shipment_product_links spl
         ON spl.shipment_id = rr.shipment_id AND spl.product_id = rr.product_id
       LEFT JOIN product_images pi ON pi.product_id = p.id AND pi.active = 1 AND pi.status = 'active'
       WHERE rr.shipment_id = ?
         AND rr.is_hidden = 0
         AND spl.is_manually_hidden = 0
         AND spl.restock_status = 'none'
         AND rr.status = 'confirmed'
         AND rr.product_code IS NOT NULL AND rr.product_code != ''
         AND ${activeProductShapePredicate('p')}`,
    )
    .all(shipmentId) as Array<{
    product_id: number;
    product_code: string;
    received_quantity: number;
    short_name: string;
    live_name_suffix: string;
    original_name: string;
    unit_cost_myr: number | null;
    selling_price_myr: number | null;
    image_path: string | null;
  }>;

  const codes = rows.map((r) => r.product_code);
  const dups = findDuplicateCodes(codes);

  const items: ExportItem[] = rows.map((r) => ({
    productId: r.product_id,
    productCode: r.product_code,
    shortName: composeLiveDisplayName(r.short_name || r.original_name, r.live_name_suffix),
    liveNameSuffix: r.live_name_suffix,
    originalName: r.original_name,
    quantity: r.received_quantity,
    unitCostMyr: r.unit_cost_myr ?? 0,
    sellingPriceMyr: r.selling_price_myr ?? null,
    imagePath: r.image_path,
  }));

  const missingSelling = items.filter((i) => isMissingSellingPrice(i.sellingPriceMyr));

  return {
    eligibleCount: items.length,
    withImageCount: items.filter((i) => i.imagePath).length,
    missingImageCount: items.filter((i) => !i.imagePath).length,
    missingSellingPriceCount: missingSelling.length,
    missingSellingPriceCodes: missingSelling.map((i) => i.productCode),
    duplicateCodes: [...dups.keys()],
    items,
  };
}

export function buildLiveRow(item: ExportItem) {
  const costPrice = roundMoneyMyr(item.unitCostMyr);
  // NULL selling price → blank Excel cell (not 0, not cost, not text).
  const sellingPrice = isMissingSellingPrice(item.sellingPriceMyr)
    ? null
    : roundMoneyMyr(item.sellingPriceMyr as number);
  return {
    产品名字: `${item.productCode} ${item.shortName}`.trim(),
    产品数量: item.quantity,
    本钱价: costPrice,
    卖价: sellingPrice,
    规格: `${item.productCode}:${item.quantity}`,
  };
}

function writeWorkbook(excelPath: string, rows: ReturnType<typeof buildLiveRow>[]) {
  // Replace null selling prices with undefined so SheetJS leaves D-column cells blank
  // (not 0, not text, not cost).
  const sheetRows = rows.map((row) => ({
    ...row,
    卖价: row.卖价 === null ? undefined : row.卖价,
  }));
  const ws = XLSX.utils.json_to_sheet(sheetRows, { header: [...LIVE_COLUMNS] });
  // Ensure header column D exists even when every selling price is blank.
  if (!ws['D1']) {
    ws['D1'] = { t: 's', v: '卖价' };
  }
  for (let i = 0; i < sheetRows.length; i += 1) {
    const addr = `D${i + 2}`;
    if (rows[i].卖价 === null) {
      delete ws[addr];
    }
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Live_Import');
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  fs.writeFileSync(excelPath, buffer);
}

function removeDirSafe(dir: string): void {
  try {
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup of unfinished staging directories.
  }
}

export async function runExport(shipmentId: number, shipmentNo: string): Promise<ExportRunResult> {
  const preview = getExportPreview(shipmentId);
  if (preview.duplicateCodes.length > 0) {
    throw new Error(`存在重复商品编号: ${preview.duplicateCodes.join(', ')}`);
  }
  if (preview.eligibleCount === 0) {
    throw new Error('没有可导出的已确认商品');
  }
  // missingSellingPriceCount is warning-only; never blocks Formal Export.

  const timestamp = makeExportTimestamp();
  const exportDir = path.join(EXPORT_DIR, shipmentNo, timestamp);
  const stagingDir = `${exportDir}.building`;
  removeDirSafe(stagingDir);
  const imagesDir = path.join(stagingDir, 'images');
  fs.mkdirSync(imagesDir, { recursive: true });

  try {
    // Freeze snapshots from preview at run create time (not re-queried later).
    const rows = preview.items.map(buildLiveRow);
    const excelPath = path.join(stagingDir, 'Live_Import.xlsx');
    writeWorkbook(excelPath, rows);

    const optimization = await optimizeExportImages({
      imagesOutputDir: imagesDir,
      items: preview.items.map((item) => ({
        productId: item.productId,
        productCode: item.productCode,
        sourceAbsolutePath: item.imagePath ? resolveDataPath(item.imagePath) : null,
      })),
    });
    writeExportImageManifest(path.join(stagingDir, 'export-image-manifest.json'), optimization);

    const readyByCode = new Map(
      optimization.items
        .filter((item) => isExportImageReady(item.imageStatus))
        .map((item) => [item.productCode, item]),
    );

    const summary = {
      shipmentId,
      shipmentNo,
      exportedAt: new Date().toISOString(),
      itemCount: preview.items.length,
      withImage: preview.withImageCount,
      missingImage: preview.missingImageCount,
      imageOptimization: optimization.summary,
      readyImageItems: optimization.summary.readyItems,
      readyOptimizedItems: optimization.summary.readyOptimizedItems,
      readyOriginalFallbackItems: optimization.summary.readyOriginalFallbackItems,
      missingImageItems: optimization.summary.missingImageItems,
      invalidImageItems: optimization.summary.invalidImageItems,
      imageOptimizationDeferredItems: optimization.summary.invalidImageItems,
      largeImageWarnings: optimization.summary.largeImageWarnings,
    };
    const summaryPath = path.join(stagingDir, 'export-summary.json');
    const summaryTmp = `${summaryPath}.tmp`;
    fs.writeFileSync(summaryTmp, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    fs.renameSync(summaryTmp, summaryPath);

    const zipName = `JC_EXPORT_${shipmentNo}_${timestamp}.zip`;
    const zipPath = path.join(stagingDir, zipName);
    await createZip(stagingDir, zipPath, [zipName]);
    await assertZipMatchesReadyImages(zipPath, optimization.items);

    // Atomic publish: rename staging → final only after artifacts are complete.
    fs.mkdirSync(path.dirname(exportDir), { recursive: true });
    if (fs.existsSync(exportDir)) {
      throw new Error(`Export 目录已存在，拒绝覆盖: ${exportDir}`);
    }
    fs.renameSync(stagingDir, exportDir);

    const finalExcelPath = path.join(exportDir, 'Live_Import.xlsx');
    const finalZipPath = path.join(exportDir, zipName);

    const db = getDb();
    const txn = db.transaction(() => {
      const run = db
        .prepare(
          `INSERT INTO export_runs (shipment_id, item_count, excel_path, zip_path, summary_json)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(
          shipmentId,
          preview.items.length,
          relativeDataPath(finalExcelPath),
          relativeDataPath(finalZipPath),
          JSON.stringify(summary),
        );

      const insertItem = db.prepare(
        `INSERT INTO export_items (
           export_run_id, product_id, product_code, short_name, quantity,
           unit_cost_myr, selling_price_myr_snapshot, has_image, snapshot_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const item of preview.items) {
        const ready = readyByCode.get(item.productCode);
        insertItem.run(
          run.lastInsertRowid,
          item.productId,
          item.productCode,
          item.shortName,
          item.quantity,
          item.unitCostMyr,
          item.sellingPriceMyr,
          ready ? 1 : 0,
          JSON.stringify(item),
        );
      }
    });
    txn();

    const excelRel = relativeDataPath(finalExcelPath);
    const zipRel = relativeDataPath(finalZipPath);

    logger.info('Export completed', {
      shipmentId,
      itemCount: preview.items.length,
      readyImages: optimization.summary.readyItems,
      deferredOptimization: optimization.summary.imageOptimizationDeferredItems,
    });
    return {
      excelPath: finalExcelPath,
      zipPath: finalZipPath,
      itemCount: preview.items.length,
      exportDir,
      excelDownloadUrl: `/api/export/download?file=${encodeURIComponent(excelRel)}`,
      zipDownloadUrl: `/api/export/download?file=${encodeURIComponent(zipRel)}`,
      exportDirRelative: relativeDataPath(exportDir),
      imageOptimization: optimization.summary,
    };
  } catch (error) {
    removeDirSafe(stagingDir);
    throw error;
  }
}

async function createZip(sourceDir: string, zipPath: string, excludeNames: string[] = []): Promise<void> {
  const zip = new JSZip();
  const exclude = new Set(excludeNames);
  const seenNames = new Set<string>();

  const addDir = (dir: string, folder: JSZip, relativePrefix = '') => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (exclude.has(entry.name) && dir === sourceDir) continue;
      const fullPath = path.join(dir, entry.name);
      const relativeName = relativePrefix ? `${relativePrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        const sub = folder.folder(entry.name);
        if (sub) addDir(fullPath, sub, relativeName);
      } else {
        const normalized = relativeName.replace(/\\/g, '/');
        if (
          normalized.startsWith('/') ||
          normalized.includes('..') ||
          /^[A-Za-z]:/.test(normalized)
        ) {
          throw new Error(`ZIP 包含不安全路径：${normalized}`);
        }
        if (seenNames.has(normalized)) {
          throw new Error(`ZIP 包含重复 entry：${normalized}`);
        }
        seenNames.add(normalized);
        folder.file(entry.name, fs.readFileSync(fullPath));
      }
    }
  };

  addDir(sourceDir, zip);
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const tmp = `${zipPath}.tmp`;
  fs.writeFileSync(tmp, buffer);
  fs.renameSync(tmp, zipPath);
}

async function assertZipMatchesReadyImages(
  zipPath: string,
  items: Array<{
    productCode: string;
    imageStatus: string;
    exportImageEntry: string | null;
    exportSha256: string | null;
  }>,
): Promise<void> {
  const zip = await JSZip.loadAsync(fs.readFileSync(zipPath));
  const imageNames = Object.values(zip.files)
    .filter((entry) => !entry.dir && /^images\//i.test(entry.name.replace(/\\/g, '/')))
    .map((entry) => entry.name.replace(/\\/g, '/'));
  if (new Set(imageNames).size !== imageNames.length) {
    throw new Error('ZIP 图片 entry 名称重复');
  }
  const ready = items.filter((item) => isExportImageReady(item.imageStatus));
  if (imageNames.length !== ready.length) {
    throw new Error(`ZIP READY 图片数量不一致：zip=${imageNames.length}, ready=${ready.length}`);
  }
  for (const item of ready) {
    const entryName = (item.exportImageEntry || '').replace(/\\/g, '/');
    const entry = zip.file(entryName);
    if (!entry) throw new Error(`ZIP 缺少 READY 图片：${entryName}`);
    const bytes = await entry.async('nodebuffer');
    const actual = crypto.createHash('sha256').update(bytes).digest('hex');
    if (!item.exportSha256 || actual !== item.exportSha256) {
      throw new Error(`ZIP 图片 SHA 与 manifest 不一致：${item.productCode}`);
    }
  }
}

export function resolveExportDownloadPath(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, '/');
  if (normalized.includes('..') || !normalized.startsWith('exports/')) {
    throw new Error('非法下载路径');
  }
  const abs = resolveDataPath(normalized);
  if (!abs.startsWith(EXPORT_DIR)) {
    throw new Error('非法下载路径');
  }
  if (!fs.existsSync(abs)) {
    throw new Error('文件不存在');
  }
  return abs;
}

export function resolveExportDataPath(relativePath: string): string {
  return resolveExportDownloadPath(relativePath);
}
