import { jsonError, jsonOk } from '@/lib/api-utils';
import { hasGoogleSheetsAuth } from '@/lib/google-sheets/auth';
import { startRecentSevenDayUploadJob } from '@/lib/google-sheets/recent-seven-day-job-store';
import { GOOGLE_SHEETS_UPLOAD_ALREADY_RUNNING } from '@/lib/google-sheets/upload-lock';
import { ensureAppReady } from '@/lib/startup';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  ensureAppReady();
  if (!hasGoogleSheetsAuth()) return jsonError('Google Sheets 未连接或凭证无效', 400);
  const body = await request.json().catch(() => ({})) as { planFingerprint?: unknown };
  try {
    return jsonOk(startRecentSevenDayUploadJob(String(body.planFingerprint ?? '')), 202);
  } catch (error) {
    const message = error instanceof Error ? error.message : '无法开始最近 7 天上传';
    return jsonError(message, message.includes(GOOGLE_SHEETS_UPLOAD_ALREADY_RUNNING) ? 409 : 400);
  }
}
