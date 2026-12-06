import fs from 'fs';
import path from 'path';
import { getDb } from '@/lib/db';
import { DATA_ROOT, EXPORT_DIR } from '@/lib/paths';
import { isWithin } from './paths';
import type { ExportRunOption } from './types';

export interface ExportSnapshotItem {
  id: number;
  productCode: string;
  hasImage: boolean;
  snapshotJson: string;
}

export interface ExportSource {
  exportRunId: number;
  shipmentId: number;
  shipmentNo: string;
  exportedAt: string;
  itemCount: number;
  excelPath: string;
  zipPath: string;
  summaryPath: string;
  summaryJson: string;
  items: ExportSnapshotItem[];
}

function resolveArtifact(relativePath: string): string {
  const normalized = String(relativePath ?? '').replace(/\\/g, '/');
  if (!normalized.startsWith('exports/') || normalized.includes('..')) {
    throw new Error('Export artifact 路径不合法。');
  }
  const resolved = path.resolve(DATA_ROOT, normalized);
  if (!isWithin(EXPORT_DIR, resolved)) throw new Error('Export artifact 超出正式导出目录。');
  return resolved;
}

export function listCompletedExportRuns(): ExportRunOption[] {
  const rows = getDb()
    .prepare(
      `SELECT er.id, er.shipment_id, s.shipment_no, er.exported_at, er.item_count,
              er.excel_path, er.zip_path
       FROM export_runs er
       JOIN shipments s ON s.id = er.shipment_id
       ORDER BY er.id DESC`,
    )
    .all() as Array<{
    id: number;
    shipment_id: number;
    shipment_no: string;
    exported_at: string;
    item_count: number;
    excel_path: string;
    zip_path: string;
  }>;

  return rows.map((row) => {
    let excelExists = false;
    let zipExists = false;
    let summaryExists = false;
    try {
      const excelPath = resolveArtifact(row.excel_path);
      const zipPath = resolveArtifact(row.zip_path);
      const summaryPath = path.join(path.dirname(excelPath), 'export-summary.json');
      excelExists = fs.existsSync(excelPath) && fs.statSync(excelPath).isFile();
      zipExists = fs.existsSync(zipPath) && fs.statSync(zipPath).isFile();
      summaryExists = isWithin(EXPORT_DIR, summaryPath) && fs.existsSync(summaryPath);
    } catch {
      // Invalid historical paths are listed as unavailable, never followed.
    }
    return {
      exportRunId: row.id,
      shipmentId: row.shipment_id,
      shipmentNo: row.shipment_no,
      exportedAt: row.exported_at,
      itemCount: row.item_count,
      excelExists,
      zipExists,
      summaryExists,
      artifactReady: excelExists && zipExists && summaryExists,
    };
  });
}

export function readExportSource(exportRunId: number): ExportSource {
  const db = getDb();
  const run = db
    .prepare(
      `SELECT er.id, er.shipment_id, s.shipment_no, er.exported_at, er.item_count,
              er.excel_path, er.zip_path, er.summary_json
       FROM export_runs er
       JOIN shipments s ON s.id = er.shipment_id
       WHERE er.id = ?`,
    )
    .get(exportRunId) as
    | {
        id: number;
        shipment_id: number;
        shipment_no: string;
        exported_at: string;
        item_count: number;
        excel_path: string;
        zip_path: string;
        summary_json: string;
      }
    | undefined;
  if (!run) throw new Error('找不到指定的 Formal Export run。');

  const items = db
    .prepare(
      `SELECT id, product_code, has_image, snapshot_json
       FROM export_items WHERE export_run_id = ? ORDER BY id`,
    )
    .all(exportRunId) as Array<{
    id: number;
    product_code: string;
    has_image: number;
    snapshot_json: string;
  }>;
  if (items.length !== run.item_count) throw new Error('Export snapshot 商品数量与 run 不一致。');

  const excelPath = resolveArtifact(run.excel_path);
  const zipPath = resolveArtifact(run.zip_path);
  const summaryPath = path.join(path.dirname(excelPath), 'export-summary.json');
  if (!isWithin(EXPORT_DIR, summaryPath)) throw new Error('Export summary 路径不合法。');
  for (const filePath of [excelPath, zipPath, summaryPath]) {
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      throw new Error(`Formal Export artifact 不完整：${path.basename(filePath)}`);
    }
  }
  if (path.dirname(excelPath) !== path.dirname(zipPath)) {
    throw new Error('Excel 与 ZIP 不属于同一个 Export artifact 目录。');
  }

  return {
    exportRunId: run.id,
    shipmentId: run.shipment_id,
    shipmentNo: run.shipment_no,
    exportedAt: run.exported_at,
    itemCount: run.item_count,
    excelPath,
    zipPath,
    summaryPath,
    summaryJson: run.summary_json,
    items: items.map((item) => ({
      id: item.id,
      productCode: item.product_code,
      hasImage: item.has_image === 1,
      snapshotJson: item.snapshot_json,
    })),
  };
}
