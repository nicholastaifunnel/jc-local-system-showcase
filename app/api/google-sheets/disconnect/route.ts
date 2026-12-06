import { jsonOk } from '@/lib/api-utils';
import { disconnectGoogleAccount } from '@/lib/google-sheets/oauth';
import { deactivateServiceAccount } from '@/lib/google-sheets/service-account-store';
import { ensureAppReady } from '@/lib/startup';

export const runtime = 'nodejs';

export async function POST() {
  ensureAppReady();
  disconnectGoogleAccount();
  deactivateServiceAccount();
  return jsonOk({
    disconnected: true,
    message: '已断开 Google 连接（凭证文件和 Google Sheet 资料均未删除）',
  });
}
