import { ensureAppReady } from '@/lib/startup';
import { importSubfolderAsync } from '@/lib/import-service';
import { jsonError, jsonOk } from '@/lib/api-utils';
import { logger } from '@/lib/logger';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  let subfolderName = '';

  try {
    ensureAppReady();

    const formData = await request.formData();
    subfolderName = String(formData.get('subfolderName') ?? '').trim();
    const importRunIdRaw = String(formData.get('importRunId') ?? '').trim();
    const importRunId = importRunIdRaw ? Number(importRunIdRaw) : undefined;
    const pdfFile = formData.get('pdf');

    if (!subfolderName) return jsonError('缺少子文件夹名称');
    if (!pdfFile || !(pdfFile instanceof File)) return jsonError('缺少 PDF 文件');

    const pdfBuffer = Buffer.from(await pdfFile.arrayBuffer());
    const images: Array<{ filename: string; buffer: Buffer }> = [];

    for (const entry of formData.getAll('images')) {
      if (entry instanceof File) {
        images.push({
          filename: entry.name,
          buffer: Buffer.from(await entry.arrayBuffer()),
        });
      }
    }

    const result = await importSubfolderAsync({
      subfolderName,
      pdfBuffer,
      pdfFilename: pdfFile.name,
      images,
      importRunId: Number.isFinite(importRunId) ? importRunId : undefined,
    });

    return jsonOk(result);
  } catch (err) {
    const details = err instanceof Error ? err.message : String(err);
    logger.error('Subfolder import API failed', { subfolderName, details, err });
    return jsonError('商品导入失败', 500, details);
  }
}
