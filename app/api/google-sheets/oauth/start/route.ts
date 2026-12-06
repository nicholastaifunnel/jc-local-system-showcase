import { jsonError, jsonOk } from '@/lib/api-utils';
import { buildGoogleAuthorizationUrl } from '@/lib/google-sheets/oauth';
import { ensureAppReady } from '@/lib/startup';

export const runtime = 'nodejs';

export async function POST() {
  ensureAppReady();
  try {
    const { url } = buildGoogleAuthorizationUrl();
    return jsonOk({ authorizationUrl: url });
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : '无法开始 Google 授权');
  }
}
