import { ensureAppReady } from '@/lib/startup';
import { parseShipmentExcelBuffer } from '@/lib/shipment-parser';
import { jsonError, jsonOk } from '@/lib/api-utils';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  ensureAppReady();

  const formData = await request.formData();
  const file = formData.get('file');

  if (!file || !(file instanceof File)) return jsonError('缺少 Excel 文件');

  const buffer = Buffer.from(await file.arrayBuffer());
  const result = parseShipmentExcelBuffer(buffer);

  if (!result.success) return jsonError(result.error);

  return jsonOk({
    shipmentNo: result.shipmentNo,
    trackingCount: result.trackingItems.length,
    trackingItems: result.trackingItems,
    warnings: result.warnings,
    filename: file.name,
  });
}
