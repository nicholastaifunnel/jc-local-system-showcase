import { jsonError, jsonOk } from '@/lib/api-utils';
import { getGoogleSheetsAccessToken, getGoogleSheetsAuthMode, hasGoogleSheetsAuth } from '@/lib/google-sheets/auth';
import { testGoogleSheetsConnection, GoogleSheetsConnectionError } from '@/lib/google-sheets/connection-test';
import { isGoogleSheetsFakeMode, readLocalSettings, writeLocalSettings } from '@/lib/google-sheets/config';
import { getGoogleSheetsAdapter } from '@/lib/google-sheets/sync-engine';
import {
  hasImportedServiceAccount,
  markServiceAccountConnectionStatus,
  markServiceAccountVerified,
  readServiceAccountCredential,
} from '@/lib/google-sheets/service-account-store';
import { ensureAppReady } from '@/lib/startup';

export const runtime = 'nodejs';

export async function POST() {
  ensureAppReady();
  const hasServiceAccount = hasImportedServiceAccount();
  if (!hasServiceAccount && !hasGoogleSheetsAuth()) return jsonError('Google 尚未连接', 400);
  const settings = readLocalSettings();
  if (!settings?.spreadsheetId) return jsonError('尚未设置目标 Google Sheets 链接', 400);
  const forceMode = hasServiceAccount ? 'service_account' as const : undefined;
  const clientEmail = hasServiceAccount
    ? readServiceAccountCredential()?.client_email ?? ''
    : null;
  try {
    const adapter = getGoogleSheetsAdapter({
      forceMode,
      allowUnverifiedServiceAccount: hasServiceAccount,
    });
    const result = await testGoogleSheetsConnection({
      adapter,
      spreadsheetId: settings.spreadsheetId,
      clientEmail: clientEmail || await adapter.getConnectedEmail() || '当前 Google 账号',
      authProbe: hasServiceAccount && !isGoogleSheetsFakeMode()
        ? async () => {
          await getGoogleSheetsAccessToken({
            forceMode: 'service_account',
            allowUnverifiedServiceAccount: true,
          });
        }
        : undefined,
    });
    if (hasServiceAccount) markServiceAccountVerified();
    const authMode = hasServiceAccount
      ? 'service_account' as const
      : getGoogleSheetsAuthMode() === 'oauth' ? 'oauth' as const : settings.authMode;
    writeLocalSettings({
      ...settings,
      spreadsheetTitle: result.spreadsheetTitle,
      connectedEmail: result.connectedEmail,
      authMode,
      updatedAt: new Date().toISOString(),
    });
    return jsonOk({ ok: true, authMode, ...result });
  } catch (error) {
    if (hasServiceAccount) {
      if (error instanceof GoogleSheetsConnectionError) {
        const status = error.code === 'NO_ACCESS'
          ? 'permission_denied'
          : error.code === 'VIEWER_ONLY'
            ? 'viewer_only'
            : error.code === 'WORKSHEET_MISSING'
              ? 'worksheet_missing'
              : error.code === 'HEADER_MISMATCH'
                ? 'header_mismatch'
                : 'test_failed';
        markServiceAccountConnectionStatus(status);
      } else {
        markServiceAccountConnectionStatus('credential_invalid');
      }
    }
    return jsonError(error instanceof Error ? error.message : '测试连接失败');
  }
}
