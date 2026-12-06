import { jsonError, jsonOk } from '@/lib/api-utils';
import { hasGoogleSheetsAuth } from '@/lib/google-sheets/auth';
import { previewRecentSevenDaySheetUpload } from '@/lib/google-sheets/recent-seven-day-upload';
import { ensureAppReady } from '@/lib/startup';

export const runtime = 'nodejs';

export async function POST() {
  ensureAppReady();
  if (!hasGoogleSheetsAuth()) return jsonError('Google Sheets 未连接或凭证无效', 400);
  try {
    return jsonOk(await previewRecentSevenDaySheetUpload());
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : '最近 7 天预览失败');
  }
}
