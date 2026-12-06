import { execFile } from 'child_process';
import { promisify } from 'util';
import { ensureAppReady } from '@/lib/startup';
import { resolveExportDataPath } from '@/lib/export';
import { jsonError, jsonOk } from '@/lib/api-utils';

export const runtime = 'nodejs';

const execFileAsync = promisify(execFile);

export async function POST(request: Request) {
  ensureAppReady();
  const body = (await request.json()) as { exportDir?: string };
  if (!body.exportDir) return jsonError('缺少 exportDir');

  let absDir: string;
  try {
    absDir = resolveExportDataPath(body.exportDir.replace(/\\/g, '/').replace(/\/$/, ''));
  } catch (err) {
    const msg = err instanceof Error ? err.message : '目录不存在';
    return jsonError(msg, 404);
  }

  try {
    await execFileAsync('explorer.exe', [absDir]);
    return jsonOk({ opened: true });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : '无法打开文件夹');
  }
}
