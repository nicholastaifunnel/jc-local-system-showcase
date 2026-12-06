import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { ensureAppReady } from '@/lib/startup';
import { getDb } from '@/lib/db';
import { SHIPMENT_DIR, relativeDataPath } from '@/lib/paths';
import { parseShipmentExcelBuffer } from '@/lib/shipment-parser';
import { executeShipmentMatching } from '@/lib/matching';
import { COMPLETED_SHIPMENT_IMPORT_ERROR, getShipmentWorkflow } from '@/lib/shipment-workflow';
import { normalizeTracking } from '@/lib/tracking';
import { jsonError, jsonOk } from '@/lib/api-utils';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  ensureAppReady();

  const formData = await request.formData();
  const file = formData.get('file');
  const displayName = String(formData.get('displayName') ?? '').trim();

  if (!file || !(file instanceof File)) return jsonError('缺少 Excel 文件');

  const buffer = Buffer.from(await file.arrayBuffer());
  const parsed = parseShipmentExcelBuffer(buffer);
  if (!parsed.success) return jsonError(parsed.error);

  const db = getDb();
  const existing = db
    .prepare(`SELECT id FROM shipments WHERE shipment_no = ?`)
    .get(parsed.shipmentNo) as { id: number } | undefined;

  if (existing) {
    const workflow = getShipmentWorkflow(existing.id);
    if (workflow?.workflow_status === 'completed') {
      return jsonError(COMPLETED_SHIPMENT_IMPORT_ERROR, 409);
    }
    return jsonError(`集运单号 ${parsed.shipmentNo} 已存在`);
  }

  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const storedPath = path.join(SHIPMENT_DIR, `${sha256.slice(0, 16)}_${file.name}`);
  fs.writeFileSync(storedPath, buffer);

  const shipmentId = db.transaction(() => {
    const result = db
      .prepare(
        `INSERT INTO shipments (shipment_no, display_name, source_excel_path, source_excel_sha256)
         VALUES (?, ?, ?, ?)`,
      )
      .run(parsed.shipmentNo, displayName || parsed.shipmentNo, relativeDataPath(storedPath), sha256);

    const id = Number(result.lastInsertRowid);
    const insertTracking = db.prepare(
      `INSERT INTO shipment_tracking_items (shipment_id, tracking_original, tracking_normalized, item_name)
       VALUES (?, ?, ?, ?)`,
    );

    for (const item of parsed.trackingItems) {
      insertTracking.run(id, item.tracking, normalizeTracking(item.tracking), item.itemName);
    }

    return id;
  })();

  const matchSummary = executeShipmentMatching(shipmentId);

  return jsonOk({
    shipmentId,
    shipmentNo: parsed.shipmentNo,
    trackingCount: parsed.trackingItems.length,
    warnings: parsed.warnings,
    matchSummary,
  });
}
