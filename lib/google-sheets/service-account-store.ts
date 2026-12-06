import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { ensureGoogleSheetsAppDataDir, getGoogleSheetsAppDataDir } from './config';

export const MAX_SERVICE_ACCOUNT_FILE_BYTES = 64 * 1024;
export const GOOGLE_SERVICE_ACCOUNT_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const GOOGLE_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const CREDENTIAL_FILENAME = 'google-sheets-service-account.json';
const METADATA_FILENAME = 'service-account-status.json';

const ALLOWED_KEYS = new Set([
  'type',
  'project_id',
  'private_key_id',
  'private_key',
  'client_email',
  'client_id',
  'auth_uri',
  'token_uri',
  'auth_provider_x509_cert_url',
  'client_x509_cert_url',
  'universe_domain',
]);

export interface GoogleServiceAccountCredential {
  type: 'service_account';
  project_id: string;
  private_key_id: string;
  private_key: string;
  client_email: string;
  token_uri: string;
  client_id?: string;
  auth_uri?: string;
  auth_provider_x509_cert_url?: string;
  client_x509_cert_url?: string;
  universe_domain?: string;
}

export type ServiceAccountCredentialStatus = 'not_imported' | 'imported' | 'verified' | 'invalid';
export type ServiceAccountConnectionStatus =
  | 'untested'
  | 'connected'
  | 'permission_denied'
  | 'viewer_only'
  | 'worksheet_missing'
  | 'header_mismatch'
  | 'test_failed'
  | 'credential_invalid';

export interface ServiceAccountMetadata {
  credentialStatus: ServiceAccountCredentialStatus;
  connectionStatus: ServiceAccountConnectionStatus;
  clientEmail: string | null;
  projectId: string | null;
  active: boolean;
  importedAt: string | null;
  verifiedAt: string | null;
  updatedAt: string;
}

function defaultSecretsDir(): string {
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA?.trim();
    if (local) return path.join(local, 'JC Local System', 'secrets');
  }
  return path.join(os.homedir(), '.jc-local-system', 'secrets');
}

export function getGoogleSheetsSecretsDir(): string {
  const override = process.env.GOOGLE_SHEETS_SECRETS_DIR?.trim();
  return override ? path.resolve(override) : defaultSecretsDir();
}

export function getServiceAccountCredentialPath(): string {
  return path.join(getGoogleSheetsSecretsDir(), CREDENTIAL_FILENAME);
}

export function getServiceAccountMetadataPath(): string {
  return path.join(getGoogleSheetsAppDataDir(), METADATA_FILENAME);
}

function safeChmod(target: string, mode: number): void {
  try {
    fs.chmodSync(target, mode);
  } catch {
    // Windows ACL behavior varies. The file remains under the current user's LocalAppData.
  }
}

function restrictWindowsAcl(target: string, directory: boolean): void {
  if (process.platform !== 'win32' || process.env.GOOGLE_SHEETS_SECRETS_DIR?.trim()) return;
  const username = process.env.USERNAME?.trim();
  if (!username) return;
  const domain = process.env.USERDOMAIN?.trim();
  const principal = domain ? `${domain}\\${username}` : username;
  const permission = directory ? `${principal}:(OI)(CI)F` : `${principal}:F`;
  try {
    spawnSync('icacls.exe', [target, '/inheritance:r', '/grant:r', permission], {
      windowsHide: true,
      stdio: 'ignore',
      timeout: 10_000,
    });
  } catch {
    // Best effort: LocalAppData placement plus mode 0600 still avoids repo/DB exposure.
  }
}

function ensurePrivateDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  safeChmod(dir, 0o700);
  restrictWindowsAcl(dir, true);
}

function atomicWrite(file: string, contents: string, mode = 0o600): void {
  const dir = path.dirname(file);
  ensurePrivateDir(dir);
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, contents, { encoding: 'utf8', mode, flag: 'wx' });
    safeChmod(tmp, mode);
    fs.renameSync(tmp, file);
    safeChmod(file, mode);
    restrictWindowsAcl(file, false);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}

function nonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`服务账号凭证缺少 ${field}`);
  }
  return value.trim();
}

export function assertSafeCredentialUploadName(filename: string): void {
  const value = filename.trim();
  if (!value || value.length > 255) throw new Error('凭证文件名无效');
  if (value.startsWith('\\\\') || value.startsWith('//')) throw new Error('不接受 UNC 凭证路径');
  if (/[\\/:]/.test(value) || value === '.' || value === '..') {
    throw new Error('只接受浏览器上传的 JSON 文件，不接受路径');
  }
  if (!value.toLowerCase().endsWith('.json')) throw new Error('请选择 Google 下载的 JSON 凭证文件');
}

export function validateServiceAccountCredentialBytes(
  input: Uint8Array | Buffer | string,
): GoogleServiceAccountCredential {
  const buffer = typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.from(input);
  if (buffer.byteLength === 0) throw new Error('服务账号凭证文件为空');
  if (buffer.byteLength > MAX_SERVICE_ACCOUNT_FILE_BYTES) {
    throw new Error(`服务账号凭证文件过大（上限 ${MAX_SERVICE_ACCOUNT_FILE_BYTES / 1024} KB）`);
  }
  let parsed: Record<string, unknown>;
  try {
    const value = JSON.parse(buffer.toString('utf8')) as unknown;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not-object');
    parsed = value as Record<string, unknown>;
  } catch {
    throw new Error('服务账号凭证不是合法 JSON');
  }
  for (const key of Object.keys(parsed)) {
    if (!ALLOWED_KEYS.has(key)) throw new Error(`服务账号凭证包含不支持的字段：${key}`);
  }
  if (parsed.type !== 'service_account') throw new Error('凭证 type 必须是 service_account');
  const projectId = nonEmptyString(parsed.project_id, 'project_id');
  const privateKeyId = nonEmptyString(parsed.private_key_id, 'private_key_id');
  const privateKey = nonEmptyString(parsed.private_key, 'private_key');
  if (!privateKey.includes('-----BEGIN PRIVATE KEY-----') || !privateKey.includes('-----END PRIVATE KEY-----')) {
    throw new Error('服务账号 private_key 格式无效');
  }
  const clientEmail = nonEmptyString(parsed.client_email, 'client_email').toLowerCase();
  if (!clientEmail.endsWith('.iam.gserviceaccount.com')) {
    throw new Error('服务账号 client_email 必须以 iam.gserviceaccount.com 结尾');
  }
  const tokenUri = nonEmptyString(parsed.token_uri, 'token_uri');
  if (tokenUri !== GOOGLE_TOKEN_URI) throw new Error('服务账号 token_uri 不是 Google 官方端点');
  return {
    ...parsed,
    type: 'service_account',
    project_id: projectId,
    private_key_id: privateKeyId,
    private_key: privateKey,
    client_email: clientEmail,
    token_uri: tokenUri,
  } as GoogleServiceAccountCredential;
}

function defaultMetadata(): ServiceAccountMetadata {
  return {
    credentialStatus: 'not_imported',
    connectionStatus: 'untested',
    clientEmail: null,
    projectId: null,
    active: false,
    importedAt: null,
    verifiedAt: null,
    updatedAt: new Date().toISOString(),
  };
}

export function readServiceAccountMetadata(): ServiceAccountMetadata {
  const file = getServiceAccountMetadataPath();
  if (!fs.existsSync(file)) return defaultMetadata();
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<ServiceAccountMetadata>;
    return {
      ...defaultMetadata(),
      ...parsed,
      clientEmail: typeof parsed.clientEmail === 'string' ? parsed.clientEmail : null,
      projectId: typeof parsed.projectId === 'string' ? parsed.projectId : null,
      active: parsed.active === true,
    };
  } catch {
    return { ...defaultMetadata(), credentialStatus: 'invalid', connectionStatus: 'credential_invalid' };
  }
}

export function writeServiceAccountMetadata(metadata: ServiceAccountMetadata): void {
  ensureGoogleSheetsAppDataDir();
  atomicWrite(getServiceAccountMetadataPath(), `${JSON.stringify(metadata, null, 2)}\n`);
}

export function readServiceAccountCredential(): GoogleServiceAccountCredential | null {
  const file = getServiceAccountCredentialPath();
  if (!fs.existsSync(file)) return null;
  try {
    const stat = fs.lstatSync(file);
    if (!isRegularNonSymlinkCredentialFile(stat)) return null;
    return validateServiceAccountCredentialBytes(fs.readFileSync(file));
  } catch {
    return null;
  }
}

export function isRegularNonSymlinkCredentialFile(
  stat: Pick<fs.Stats, 'isFile' | 'isSymbolicLink'>,
): boolean {
  return stat.isFile() && !stat.isSymbolicLink();
}

export function importServiceAccountCredential(
  input: Uint8Array | Buffer,
  filename: string,
  now = new Date(),
): ServiceAccountMetadata {
  assertSafeCredentialUploadName(filename);
  const credential = validateServiceAccountCredentialBytes(input);
  const serialized = `${JSON.stringify(credential, null, 2)}\n`;
  // Validate the exact serialized bytes before replacing a previously working credential.
  validateServiceAccountCredentialBytes(serialized);
  atomicWrite(getServiceAccountCredentialPath(), serialized);
  const timestamp = now.toISOString();
  const metadata: ServiceAccountMetadata = {
    credentialStatus: 'imported',
    connectionStatus: 'untested',
    clientEmail: credential.client_email,
    projectId: credential.project_id,
    active: false,
    importedAt: timestamp,
    verifiedAt: null,
    updatedAt: timestamp,
  };
  writeServiceAccountMetadata(metadata);
  return metadata;
}

export function recordInvalidInitialCredential(): void {
  if (fs.existsSync(getServiceAccountCredentialPath())) return;
  const now = new Date().toISOString();
  writeServiceAccountMetadata({
    ...defaultMetadata(),
    credentialStatus: 'invalid',
    connectionStatus: 'credential_invalid',
    updatedAt: now,
  });
}

export function markServiceAccountVerified(now = new Date()): ServiceAccountMetadata {
  const credential = readServiceAccountCredential();
  if (!credential) throw new Error('服务账号凭证无效或不存在');
  const previous = readServiceAccountMetadata();
  const timestamp = now.toISOString();
  const next: ServiceAccountMetadata = {
    ...previous,
    credentialStatus: 'verified',
    connectionStatus: 'connected',
    clientEmail: credential.client_email,
    projectId: credential.project_id,
    active: true,
    verifiedAt: timestamp,
    updatedAt: timestamp,
  };
  writeServiceAccountMetadata(next);
  return next;
}

export function markServiceAccountConnectionStatus(
  connectionStatus: ServiceAccountConnectionStatus,
): ServiceAccountMetadata {
  const previous = readServiceAccountMetadata();
  const next: ServiceAccountMetadata = {
    ...previous,
    credentialStatus: connectionStatus === 'credential_invalid' ? 'invalid' : previous.credentialStatus,
    connectionStatus,
    active: connectionStatus === 'connected' && previous.credentialStatus === 'verified',
    updatedAt: new Date().toISOString(),
  };
  writeServiceAccountMetadata(next);
  return next;
}

export function deactivateServiceAccount(): ServiceAccountMetadata {
  const previous = readServiceAccountMetadata();
  const next: ServiceAccountMetadata = {
    ...previous,
    active: false,
    connectionStatus: 'untested',
    updatedAt: new Date().toISOString(),
  };
  writeServiceAccountMetadata(next);
  return next;
}

export function hasImportedServiceAccount(): boolean {
  return readServiceAccountCredential() !== null;
}
