import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PRODUCT_DATA_HEADERS, GOOGLE_SYNC_LOG_SHEET_TITLE, GOOGLE_VISIBLE_SHEET_TITLE } from '@/lib/product-data/canonical';
import {
  getGoogleSheetsAccessToken,
  getGoogleSheetsAuthMode,
  setServiceAccountTokenProviderForTests,
} from '@/lib/google-sheets/auth';
import { testGoogleSheetsConnection } from '@/lib/google-sheets/connection-test';
import { FakeGoogleSheetsAdapter } from '@/lib/google-sheets/fake-adapter';
import { GoogleSheetsApiError } from '@/lib/google-sheets/http-adapter';
import {
  assertSafeCredentialUploadName,
  deactivateServiceAccount,
  GOOGLE_SERVICE_ACCOUNT_SCOPE,
  getServiceAccountCredentialPath,
  importServiceAccountCredential,
  isRegularNonSymlinkCredentialFile,
  markServiceAccountVerified,
  MAX_SERVICE_ACCOUNT_FILE_BYTES,
  readServiceAccountCredential,
  readServiceAccountMetadata,
  recordInvalidInitialCredential,
  validateServiceAccountCredentialBytes,
} from '@/lib/google-sheets/service-account-store';
import { clearTokens, writeTokens } from '@/lib/google-sheets/token-store';

const FAKE_PRIVATE_KEY = [
  '-----BEGIN PRIVATE KEY-----',
  'THIS_IS_A_TEST_FIXTURE_NOT_A_REAL_PRIVATE_KEY',
  '-----END PRIVATE KEY-----',
].join('\n');

function credential(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'service_account',
    project_id: 'jc-service-account-test',
    private_key_id: 'fixture-key-id',
    private_key: FAKE_PRIVATE_KEY,
    client_email: 'jc-test@jc-service-account-test.iam.gserviceaccount.com',
    client_id: '123456789',
    auth_uri: 'https://accounts.google.com/o/oauth2/auth',
    token_uri: 'https://oauth2.googleapis.com/token',
    auth_provider_x509_cert_url: 'https://www.googleapis.com/oauth2/v1/certs',
    client_x509_cert_url: 'https://www.googleapis.com/robot/v1/metadata/x509/test',
    universe_domain: 'googleapis.com',
    ...overrides,
  };
}

function bytes(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value), 'utf8');
}

function connectedFake(): FakeGoogleSheetsAdapter {
  const adapter = new FakeGoogleSheetsAdapter();
  adapter.seedSpreadsheet('sheet-1', 'Service Account Test', [
    GOOGLE_VISIBLE_SHEET_TITLE,
    GOOGLE_SYNC_LOG_SHEET_TITLE,
  ]);
  const visible = adapter.getSheet('sheet-1', GOOGLE_VISIBLE_SHEET_TITLE)!;
  visible.values = [PRODUCT_DATA_HEADERS.slice()];
  return adapter;
}

let root = '';

describe('Google Sheets service account credential security', () => {
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-sa-unit-'));
    process.env.GOOGLE_SHEETS_APP_DATA_DIR = path.join(root, 'app-data');
    process.env.GOOGLE_SHEETS_SECRETS_DIR = path.join(root, 'secrets');
    delete process.env.GOOGLE_SHEETS_FAKE;
    clearTokens();
    setServiceAccountTokenProviderForTests(null);
  });

  afterEach(() => {
    clearTokens();
    setServiceAccountTokenProviderForTests(null);
    delete process.env.GOOGLE_SHEETS_APP_DATA_DIR;
    delete process.env.GOOGLE_SHEETS_SECRETS_DIR;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('accepts a valid service_account JSON and normalizes the email', () => {
    const parsed = validateServiceAccountCredentialBytes(bytes(credential({
      client_email: 'JC-Test@jc-service-account-test.iam.gserviceaccount.com',
    })));
    expect(parsed.type).toBe('service_account');
    expect(parsed.client_email).toBe('jc-test@jc-service-account-test.iam.gserviceaccount.com');
  });

  it('rejects a non-service-account credential type', () => {
    expect(() => validateServiceAccountCredentialBytes(bytes(credential({ type: 'authorized_user' }))))
      .toThrow('type 必须是 service_account');
  });

  it('rejects a missing private key', () => {
    const value = credential();
    delete value.private_key;
    expect(() => validateServiceAccountCredentialBytes(bytes(value))).toThrow('private_key');
  });

  it('rejects a malformed private key', () => {
    expect(() => validateServiceAccountCredentialBytes(bytes(credential({ private_key: 'not-pem' }))))
      .toThrow('private_key 格式无效');
  });

  it('rejects a missing client email', () => {
    const value = credential();
    delete value.client_email;
    expect(() => validateServiceAccountCredentialBytes(bytes(value))).toThrow('client_email');
  });

  it('rejects a non service-account email suffix', () => {
    expect(() => validateServiceAccountCredentialBytes(bytes(credential({ client_email: 'user@example.com' }))))
      .toThrow('iam.gserviceaccount.com');
  });

  it('rejects a non-official token endpoint', () => {
    expect(() => validateServiceAccountCredentialBytes(bytes(credential({ token_uri: 'https://example.com/token' }))))
      .toThrow('Google 官方端点');
  });

  it('rejects unsupported unknown fields', () => {
    expect(() => validateServiceAccountCredentialBytes(bytes(credential({ password: 'unexpected' }))))
      .toThrow('不支持的字段');
  });

  it('rejects invalid JSON and oversized files', () => {
    expect(() => validateServiceAccountCredentialBytes('{')).toThrow('不是合法 JSON');
    expect(() => validateServiceAccountCredentialBytes(Buffer.alloc(MAX_SERVICE_ACCOUNT_FILE_BYTES + 1)))
      .toThrow('文件过大');
  });

  it('rejects UNC, arbitrary paths and non-JSON upload names', () => {
    expect(() => assertSafeCredentialUploadName('\\\\server\\share\\credential.json')).toThrow('UNC');
    expect(() => assertSafeCredentialUploadName('C:\\Users\\name\\credential.json')).toThrow('路径');
    expect(() => assertSafeCredentialUploadName('../credential.json')).toThrow('路径');
    expect(() => assertSafeCredentialUploadName('credential.txt')).toThrow('JSON');
  });

  it('accepts only a regular non-symlink stored credential', () => {
    expect(isRegularNonSymlinkCredentialFile({ isFile: () => true, isSymbolicLink: () => false })).toBe(true);
    expect(isRegularNonSymlinkCredentialFile({ isFile: () => true, isSymbolicLink: () => true })).toBe(false);
    expect(isRegularNonSymlinkCredentialFile({ isFile: () => false, isSymbolicLink: () => false })).toBe(false);
  });

  it('atomically imports a backend-only credential and stores only sanitized metadata', () => {
    const meta = importServiceAccountCredential(bytes(credential()), 'credential.json');
    const file = getServiceAccountCredentialPath();
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.readdirSync(path.dirname(file))).toEqual(['google-sheets-service-account.json']);
    expect(meta.credentialStatus).toBe('imported');
    const metadataText = fs.readFileSync(
      path.join(process.env.GOOGLE_SHEETS_APP_DATA_DIR!, 'service-account-status.json'),
      'utf8',
    );
    expect(metadataText).not.toContain('PRIVATE KEY');
    expect(metadataText).not.toContain('private_key');
    expect(readServiceAccountCredential()?.project_id).toBe('jc-service-account-test');
  });

  it('keeps the previous valid credential when replacement validation fails', () => {
    importServiceAccountCredential(bytes(credential()), 'first.json');
    const before = crypto.createHash('sha256').update(fs.readFileSync(getServiceAccountCredentialPath())).digest('hex');
    expect(() => importServiceAccountCredential(bytes(credential({ private_key: '' })), 'bad.json')).toThrow();
    const after = crypto.createHash('sha256').update(fs.readFileSync(getServiceAccountCredentialPath())).digest('hex');
    expect(after).toBe(before);
    expect(readServiceAccountMetadata().clientEmail).toContain('jc-test@');
  });

  it('prefers only a verified active service account over stored OAuth', () => {
    writeTokens({
      accessToken: 'oauth-access',
      refreshToken: 'oauth-refresh',
      expiryDate: Date.now() + 60_000,
      scope: 'sheets',
      tokenType: 'Bearer',
      email: 'oauth@example.com',
    });
    importServiceAccountCredential(bytes(credential()), 'credential.json');
    expect(getGoogleSheetsAuthMode()).toBe('oauth');
    markServiceAccountVerified();
    expect(getGoogleSheetsAuthMode()).toBe('service_account');
  });

  it('uses exactly one service-account token provider when both auth methods exist', async () => {
    writeTokens({
      accessToken: 'oauth-must-not-be-used',
      refreshToken: 'oauth-refresh',
      expiryDate: Date.now() + 60_000,
      scope: 'sheets',
      tokenType: 'Bearer',
      email: 'oauth@example.com',
    });
    importServiceAccountCredential(bytes(credential()), 'credential.json');
    markServiceAccountVerified();
    let calls = 0;
    setServiceAccountTokenProviderForTests(async () => {
      calls += 1;
      return 'service-account-access';
    });
    await expect(getGoogleSheetsAccessToken()).resolves.toBe('service-account-access');
    expect(calls).toBe(1);
  });

  it('falls back to retained OAuth after an explicit service-account disconnect', () => {
    writeTokens({
      accessToken: 'oauth-access',
      refreshToken: 'oauth-refresh',
      expiryDate: Date.now() + 60_000,
      scope: 'sheets',
      tokenType: 'Bearer',
      email: 'oauth@example.com',
    });
    importServiceAccountCredential(bytes(credential()), 'credential.json');
    markServiceAccountVerified();
    deactivateServiceAccount();
    expect(readServiceAccountCredential()).not.toBeNull();
    expect(getGoogleSheetsAuthMode()).toBe('oauth');
  });

  it('marks only an initial failed import invalid without replacing an existing credential', () => {
    recordInvalidInitialCredential();
    expect(readServiceAccountMetadata().credentialStatus).toBe('invalid');
    importServiceAccountCredential(bytes(credential()), 'credential.json');
    recordInvalidInitialCredential();
    expect(readServiceAccountMetadata().credentialStatus).toBe('imported');
  });

  it('uses only the minimal Google Sheets scope', () => {
    expect(GOOGLE_SERVICE_ACCOUNT_SCOPE).toBe('https://www.googleapis.com/auth/spreadsheets');
    expect(GOOGLE_SERVICE_ACCOUNT_SCOPE).not.toContain('drive');
  });

  it('never serializes private key material into the sanitized metadata object', () => {
    importServiceAccountCredential(bytes(credential()), 'credential.json');
    const metadata = readServiceAccountMetadata() as unknown as Record<string, unknown>;
    expect(metadata.private_key).toBeUndefined();
    expect(JSON.stringify(metadata)).not.toContain('THIS_IS_A_TEST_FIXTURE');
  });
});

describe('Google Sheets no-trace connection test', () => {
  it('reads required tabs and restores a previously blank test cell', async () => {
    const adapter = connectedFake();
    const before = JSON.parse(JSON.stringify(adapter.getSheet('sheet-1', GOOGLE_SYNC_LOG_SHEET_TITLE)!.values));
    const result = await testGoogleSheetsConnection({
      adapter,
      spreadsheetId: 'sheet-1',
      clientEmail: 'jc-test@example.iam.gserviceaccount.com',
      authProbe: async () => undefined,
    });
    expect(result.writeTestRestored).toBe(true);
    expect(adapter.getSheet('sheet-1', GOOGLE_SYNC_LOG_SHEET_TITLE)!.values).toEqual(before);
    expect(adapter.updateRanges).toContain(`'${GOOGLE_SYNC_LOG_SHEET_TITLE}'!Z1`);
    expect(adapter.clearRanges).toContain(`'${GOOGLE_SYNC_LOG_SHEET_TITLE}'!Z1`);
  });

  it('restores an existing test cell exactly', async () => {
    const adapter = connectedFake();
    await adapter.updateValues('sheet-1', `'${GOOGLE_SYNC_LOG_SHEET_TITLE}'!Z1`, [['existing-value']]);
    await testGoogleSheetsConnection({
      adapter,
      spreadsheetId: 'sheet-1',
      clientEmail: 'jc-test@example.iam.gserviceaccount.com',
    });
    const restored = await adapter.getValues('sheet-1', `'${GOOGLE_SYNC_LOG_SHEET_TITLE}'!Z1`);
    expect(restored.values).toEqual([['existing-value']]);
  });

  it('reports the exact missing worksheet name without creating it', async () => {
    const adapter = new FakeGoogleSheetsAdapter();
    adapter.seedSpreadsheet('sheet-1', 'Missing Tabs', [GOOGLE_VISIBLE_SHEET_TITLE]);
    adapter.getSheet('sheet-1', GOOGLE_VISIBLE_SHEET_TITLE)!.values = [PRODUCT_DATA_HEADERS.slice()];
    await expect(testGoogleSheetsConnection({
      adapter,
      spreadsheetId: 'sheet-1',
      clientEmail: 'jc-test@example.iam.gserviceaccount.com',
    })).rejects.toMatchObject({
      code: 'WORKSHEET_MISSING',
      message: expect.stringContaining(GOOGLE_SYNC_LOG_SHEET_TITLE),
    });
    expect(adapter.getSheet('sheet-1', GOOGLE_SYNC_LOG_SHEET_TITLE)).toBeUndefined();
  });

  it('blocks a mismatched visible header without writing', async () => {
    const adapter = connectedFake();
    adapter.getSheet('sheet-1', GOOGLE_VISIBLE_SHEET_TITLE)!.values = [['wrong']];
    await expect(testGoogleSheetsConnection({
      adapter,
      spreadsheetId: 'sheet-1',
      clientEmail: 'jc-test@example.iam.gserviceaccount.com',
    })).rejects.toMatchObject({ code: 'HEADER_MISMATCH' });
    expect(adapter.writeCount).toBe(0);
  });

  it('shows the service account email when the sheet is not shared', async () => {
    const adapter = connectedFake();
    adapter.getSpreadsheet = async () => {
      throw new GoogleSheetsApiError('forbidden', 403, 'read');
    };
    await expect(testGoogleSheetsConnection({
      adapter,
      spreadsheetId: 'sheet-1',
      clientEmail: 'share-this@project.iam.gserviceaccount.com',
    })).rejects.toMatchObject({
      code: 'NO_ACCESS',
      message: expect.stringContaining('share-this@project.iam.gserviceaccount.com'),
    });
  });

  it('distinguishes viewer-only access from no access', async () => {
    const adapter = connectedFake();
    adapter.updateValues = async () => {
      throw new GoogleSheetsApiError('forbidden', 403, 'write');
    };
    await expect(testGoogleSheetsConnection({
      adapter,
      spreadsheetId: 'sheet-1',
      clientEmail: 'viewer@project.iam.gserviceaccount.com',
    })).rejects.toMatchObject({
      code: 'VIEWER_ONLY',
      message: expect.stringContaining('编辑者'),
    });
  });

  it('calls the explicit access-token probe before spreadsheet reads', async () => {
    const order: string[] = [];
    const adapter = connectedFake();
    const original = adapter.getSpreadsheet.bind(adapter);
    adapter.getSpreadsheet = async (spreadsheetId) => {
      order.push('read');
      return original(spreadsheetId);
    };
    await testGoogleSheetsConnection({
      adapter,
      spreadsheetId: 'sheet-1',
      clientEmail: 'probe@project.iam.gserviceaccount.com',
      authProbe: async () => { order.push('token'); },
    });
    expect(order.slice(0, 2)).toEqual(['token', 'read']);
  });
});
