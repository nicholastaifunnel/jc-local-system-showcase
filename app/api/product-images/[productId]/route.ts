import fs from 'fs';
import path from 'path';
import { ensureAppReady } from '@/lib/startup';
import { getDb } from '@/lib/db';
import { resolveDataPath } from '@/lib/paths';
import {
  COMPLETED_SHIPMENT_WRITE_ERROR,
  assertShipmentWritable,
} from '@/lib/shipment-workflow';
import { jsonError, jsonOk, parseId } from '@/lib/api-utils';
import {
  deleteProductImage,
  getActiveImageRow,
  mimeFromExt,
  uploadProductImage,
} from '@/lib/product-image-service';

export const runtime = 'nodejs';

type RouteContext = { params: Promise<{ productId: string }> };

function guardShipmentId(raw: FormDataEntryValue | string | null): Response | null {
  if (raw == null || raw === '') return null;
  const shipmentId = Number(raw);
  if (!Number.isFinite(shipmentId) || shipmentId <= 0) return jsonError('无效 shipmentId', 400);
  try {
    assertShipmentWritable(shipmentId);
    return null;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message === COMPLETED_SHIPMENT_WRITE_ERROR) return jsonError(message, 409);
    return jsonError(message);
  }
}

export async function GET(_request: Request, context: RouteContext) {
  ensureAppReady();
  const productId = parseId((await context.params).productId);
  if (!productId) return jsonError('无效 ID', 400);

  const row = getActiveImageRow(getDb(), productId);
  if (!row) return jsonError('图片不存在', 404);

  const absPath = resolveDataPath(row.stored_path);
  if (!fs.existsSync(absPath)) return jsonError('图片文件缺失', 404);

  const buffer = fs.readFileSync(absPath);
  const ext = path.extname(absPath).toLowerCase();
  const mime = mimeFromExt(ext);

  return new Response(new Uint8Array(buffer), {
    headers: {
      'Content-Type': mime,
      'Cache-Control': 'private, max-age=3600',
    },
  });
}

export async function POST(request: Request, context: RouteContext) {
  try {
    ensureAppReady();
    const productId = parseId((await context.params).productId);
    if (!productId) return jsonError('无效 ID', 400);

    const formData = await request.formData();
    const guarded = guardShipmentId(formData.get('shipmentId'));
    if (guarded) return guarded;
    const file = formData.get('image');
    if (!file || !(file instanceof File)) return jsonError('请选择图片文件');

    const buffer = Buffer.from(await file.arrayBuffer());
    const info = uploadProductImage(productId, buffer, file.name);
    return jsonOk({ success: true, ...info });
  } catch (err) {
    const message = err instanceof Error ? err.message : '图片上传失败';
    return jsonError(message, 400);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  try {
    ensureAppReady();
    const productId = parseId((await context.params).productId);
    if (!productId) return jsonError('无效 ID', 400);

    const url = new URL(request.url);
    const guarded = guardShipmentId(url.searchParams.get('shipmentId'));
    if (guarded) return guarded;

    const info = deleteProductImage(productId);
    return jsonOk({ success: true, ...info });
  } catch (err) {
    const message = err instanceof Error ? err.message : '图片删除失败';
    return jsonError(message, 400);
  }
}
