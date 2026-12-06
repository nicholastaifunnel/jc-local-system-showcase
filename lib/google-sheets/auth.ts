import { GoogleAuth } from 'google-auth-library';
import { isGoogleSheetsFakeMode } from './config';
import { getValidAccessToken as getOAuthAccessToken } from './oauth';
import {
  GOOGLE_SERVICE_ACCOUNT_SCOPE,
  hasImportedServiceAccount,
  readServiceAccountCredential,
  readServiceAccountMetadata,
} from './service-account-store';
import { hasStoredTokens, readTokens } from './token-store';

export type GoogleSheetsAuthMode = 'service_account' | 'oauth' | 'fake' | 'none';

type ServiceAccountTokenProvider = (
  credential: NonNullable<ReturnType<typeof readServiceAccountCredential>>,
) => Promise<string>;

let testTokenProvider: ServiceAccountTokenProvider | null = null;
let cachedServiceAccountClient: Awaited<ReturnType<GoogleAuth['getClient']>> | null = null;
let cachedServiceAccountKey = '';

export function setServiceAccountTokenProviderForTests(provider: ServiceAccountTokenProvider | null): void {
  testTokenProvider = provider;
  cachedServiceAccountClient = null;
  cachedServiceAccountKey = '';
}

async function acquireServiceAccountAccessToken(): Promise<string> {
  const credential = readServiceAccountCredential();
  if (!credential) throw new Error('服务账号凭证无效或不存在');
  if (testTokenProvider) return testTokenProvider(credential);
  try {
    const key = `${credential.client_email}:${credential.private_key_id}`;
    if (!cachedServiceAccountClient || cachedServiceAccountKey !== key) {
      const auth = new GoogleAuth({
        credentials: {
          client_email: credential.client_email,
          private_key: credential.private_key,
          project_id: credential.project_id,
        },
        scopes: [GOOGLE_SERVICE_ACCOUNT_SCOPE],
      });
      cachedServiceAccountClient = await auth.getClient();
      cachedServiceAccountKey = key;
    }
    const result = await cachedServiceAccountClient.getAccessToken();
    const token = typeof result === 'string' ? result : result?.token;
    if (!token) throw new Error('missing-token');
    return token;
  } catch {
    throw new Error('服务账号凭证无法取得 Google access token，请更换有效凭证');
  }
}

export function getGoogleSheetsAuthMode(options?: {
  allowUnverifiedServiceAccount?: boolean;
}): GoogleSheetsAuthMode {
  const metadata = readServiceAccountMetadata();
  const serviceAccountAvailable = hasImportedServiceAccount();
  if (serviceAccountAvailable && (
    (metadata.active && metadata.credentialStatus === 'verified')
    || options?.allowUnverifiedServiceAccount
  )) {
    return 'service_account';
  }
  if (isGoogleSheetsFakeMode()) return hasStoredTokens() ? 'fake' : 'none';
  if (hasStoredTokens()) return 'oauth';
  return 'none';
}

export function hasGoogleSheetsAuth(): boolean {
  return getGoogleSheetsAuthMode() !== 'none';
}

export async function getGoogleSheetsAccessToken(options?: {
  allowUnverifiedServiceAccount?: boolean;
  forceMode?: 'service_account' | 'oauth';
}): Promise<string> {
  const mode = options?.forceMode ?? getGoogleSheetsAuthMode({
    allowUnverifiedServiceAccount: options?.allowUnverifiedServiceAccount,
  });
  if (mode === 'service_account') return acquireServiceAccountAccessToken();
  if (mode === 'oauth' || mode === 'fake') return getOAuthAccessToken();
  throw new Error('Google 尚未连接');
}

export function getGoogleSheetsConnectedEmail(options?: {
  allowUnverifiedServiceAccount?: boolean;
  forceMode?: 'service_account' | 'oauth';
}): string | null {
  const mode = options?.forceMode ?? getGoogleSheetsAuthMode({
    allowUnverifiedServiceAccount: options?.allowUnverifiedServiceAccount,
  });
  if (mode === 'service_account') return readServiceAccountCredential()?.client_email ?? null;
  if (mode === 'oauth' || mode === 'fake') return readTokens()?.email ?? null;
  return null;
}
