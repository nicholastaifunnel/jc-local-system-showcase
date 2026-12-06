import { ensureAppReady } from '@/lib/startup';
import { createManualReceivingProduct, computeManualUnitCost } from '@/lib/manual-receiving';
import { uploadProductImage } from '@/lib/product-image-service';
import {
  COMPLETED_SHIPMENT_WRITE_ERROR,
  assertShipmentWritable,
} from '@/lib/shipment-workflow';
import { jsonError, jsonOk } from '@/lib/api-utils';

export const runtime = 'nodejs';

function parseAddBody(form: FormData | Record<string, unknown>) {
  const get = (key: string) => {
    if (form instanceof FormData) return form.get(key);
    return form[key];
  };

  const shipmentId = Number(get('shipmentId'));
  const shortName = String(get('shortName') ?? '').trim();
  const quantity = Number(get('quantity'));
  const priceMode = String(get('priceMode') ?? 'unit') as 'unit' | 'total';
  const amount = Number(get('amount'));
  const notesRaw = get('notes');
  const notes = notesRaw != null && String(notesRaw).trim() ? String(notesRaw).trim() : undefined;

  if (!Number.isFinite(shipmentId) || shipmentId <= 0) throw new Error('请选择海运批次');
  if (!shortName) throw new Error('直播短名不能为空');
  if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('数量必须大于 0');
  if (!Number.isFinite(amount) || amount < 0) throw new Error('金额无效');
  if (priceMode !== 'unit' && priceMode !== 'total') throw new Error('价格模式无效');

  return { shipmentId, shortName, quantity, priceMode, amount, notes };
}

export async function POST(request: Request) {
  ensureAppReady();

  const contentType = request.headers.get('content-type') ?? '';
  let imageFile: File | null = null;

  try {
    let input;
    if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData();
      input = parseAddBody(formData);
      const file = formData.get('image');
      if (file instanceof File && file.size > 0) imageFile = file;
    } else {
      input = parseAddBody((await request.json()) as Record<string, unknown>);
    }

    try {
      assertShipmentWritable(input.shipmentId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === COMPLETED_SHIPMENT_WRITE_ERROR) return jsonError(message, 409);
      throw err;
    }

    const result = createManualReceivingProduct(input);

    let image = null;
    if (imageFile) {
      const buffer = Buffer.from(await imageFile.arrayBuffer());
      image = uploadProductImage(result.productId, buffer, imageFile.name);
    }

    const unitCost = computeManualUnitCost(input.quantity, input.priceMode, input.amount);

    return jsonOk({
      ...result,
      unitCost,
      image,
    });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : String(err));
  }
}
