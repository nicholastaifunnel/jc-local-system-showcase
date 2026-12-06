import { ensureAppReady } from '@/lib/startup';
import { getDb } from '@/lib/db';
import { runExport } from '@/lib/export';
import { jsonError, jsonOk } from '@/lib/api-utils';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  ensureAppReady();

  const body = (await request.json()) as { shipmentId?: number };
  const shipmentId = body.shipmentId;

  if (!shipmentId || !Number.isFinite(shipmentId)) {
    return jsonError('缺少 shipmentId');
  }

  const db = getDb();
  const shipment = db
    .prepare(`SELECT id, shipment_no FROM shipments WHERE id = ?`)
    .get(shipmentId) as { id: number; shipment_no: string } | undefined;

  if (!shipment) return jsonError('海运单不存在', 404);

  try {
    const result = await runExport(shipmentId, shipment.shipment_no);
    return jsonOk({
      itemCount: result.itemCount,
      excelPath: result.excelPath,
      zipPath: result.zipPath,
      exportDir: result.exportDir,
      excelDownloadUrl: result.excelDownloadUrl,
      zipDownloadUrl: result.zipDownloadUrl,
      exportDirRelative: result.exportDirRelative,
      imageOptimization: result.imageOptimization ?? null,
    });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : String(err));
  }
}
