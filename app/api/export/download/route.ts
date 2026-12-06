import fs from 'fs';
import path from 'path';
import { ensureAppReady } from '@/lib/startup';
import { resolveExportDownloadPath } from '@/lib/export';
import { jsonError } from '@/lib/api-utils';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  ensureAppReady();
  const { searchParams } = new URL(request.url);
  const file = searchParams.get('file');
  if (!file) return jsonError('缺少 file 参数');

  let absPath: string;
  try {
    absPath = resolveExportDownloadPath(file);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '文件不存在';
    return jsonError(msg, 404);
  }

  const ext = path.extname(absPath).toLowerCase();
  const contentType =
    ext === '.xlsx'
      ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      : ext === '.zip'
        ? 'application/zip'
        : 'application/octet-stream';

  const buffer = fs.readFileSync(absPath);
  const filename = path.basename(absPath);

  return new Response(buffer, {
    headers: {
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  });
}
