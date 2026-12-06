import { jsonError, jsonOk } from '@/lib/api-utils';
import { parseGoogleSpreadsheetUrl } from '@/lib/google-sheets/spreadsheet-url';
import { writeLocalSettings, readLocalSettings, clearLocalSettings } from '@/lib/google-sheets/config';
import { getGoogleSheetsAuthMode, getGoogleSheetsConnectedEmail, hasGoogleSheetsAuth } from '@/lib/google-sheets/auth';
import { hasImportedServiceAccount } from '@/lib/google-sheets/service-account-store';
import { ensureAppReady } from '@/lib/startup';

export const runtime = 'nodejs';

export async function GET() {
  ensureAppReady();
  return jsonOk({ settings: readLocalSettings() });
}

export async function PUT(request: Request) {
  ensureAppReady();
  if (!hasGoogleSheetsAuth() && !hasImportedServiceAccount()) {
    return jsonError('请先导入服务账号凭证或连接 Google 账号', 400);
  }
  let body: { spreadsheetUrl?: unknown };
  try {
    body = await request.json() as { spreadsheetUrl?: unknown };
  } catch {
    return jsonError('请求内容无效');
  }
  try {
    const parsed = parseGoogleSpreadsheetUrl(body.spreadsheetUrl);
    const previous = readLocalSettings();
    const mode = getGoogleSheetsAuthMode({ allowUnverifiedServiceAccount: true });
    const settings = {
      spreadsheetUrl: parsed.canonicalUrl,
      spreadsheetId: parsed.spreadsheetId,
      spreadsheetTitle: previous?.spreadsheetId === parsed.spreadsheetId ? previous.spreadsheetTitle : '',
      connectedEmail: getGoogleSheetsConnectedEmail({ allowUnverifiedServiceAccount: true }) ?? '',
      authMode: mode === 'service_account' ? 'service_account' as const : 'oauth' as const,
      updatedAt: new Date().toISOString(),
    };
    writeLocalSettings(settings);
    return jsonOk({ settings });
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : '保存 Google Sheets 设置失败');
  }
}

export async function DELETE() {
  ensureAppReady();
  clearLocalSettings();
  return jsonOk({ cleared: true });
}
