import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST as testConnectionRoute } from '@/app/api/google-sheets/test-connection/route';
import { setGoogleSheetsAdapterForTests } from '@/lib/google-sheets/adapter';
import { setServiceAccountTokenProviderForTests } from '@/lib/google-sheets/auth';
import { writeLocalSettings } from '@/lib/google-sheets/config';
import { FakeGoogleSheetsAdapter } from '@/lib/google-sheets/fake-adapter';
import { GoogleSheetsApiError } from '@/lib/google-sheets/http-adapter';
import {
  importServiceAccountCredential,
  readServiceAccountMetadata,
} from '@/lib/google-sheets/service-account-store';
import { PRODUCT_DATA_HEADERS, GOOGLE_SYNC_LOG_SHEET_TITLE, GOOGLE_VISIBLE_SHEET_TITLE } from '@/lib/product-data/canonical';
import { getDb, runMigrations } from '@/lib/db';
import { resetTestDatabase } from '../helpers/db-reset';

const SPREADSHEET_ID = '1ServiceAccountIntegrationSheet000000001';
const CLIENT_EMAIL = 'jc-integration@jc-integration.iam.gserviceaccount.com';
const CREDENTIAL = {
  type: 'service_account',
  project_id: 'jc-integration',
  private_key_id: 'fixture-key',
  private_key: [
    '-----BEGIN PRIVATE KEY-----',
    'INTEGRATION_FIXTURE_NOT_A_REAL_KEY',
    '-----END PRIVATE KEY-----',
  ].join('\n'),
  client_email: CLIENT_EMAIL,
  token_uri: 'https://oauth2.googleapis.com/token',
};

let root = '';
let adapter: FakeGoogleSheetsAdapter;

function seedManagedSpreadsheet(): void {
  adapter.seedSpreadsheet(SPREADSHEET_ID, 'Service Account Integration', [
    GOOGLE_VISIBLE_SHEET_TITLE,
    GOOGLE_SYNC_LOG_SHEET_TITLE,
    '用户自定义分页',
  ]);
  adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values = [
    PRODUCT_DATA_HEADERS.slice(),
    ['2026-07-01', 'ORDER-EXISTING', 'TRACKING', '短名', 1, 2, 3],
  ];
  adapter.getSheet(SPREADSHEET_ID, GOOGLE_SYNC_LOG_SHEET_TITLE)!.values = [
    ['existing-log-value'],
  ];
}

describe('Google Sheets service account connection integration', () => {
  beforeEach(() => {
    resetTestDatabase();
    runMigrations();
    // Open only the isolated integration database before exercising API handlers.
    getDb();
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-sa-integration-'));
    process.env.GOOGLE_SHEETS_APP_DATA_DIR = path.join(root, 'app-data');
    process.env.GOOGLE_SHEETS_SECRETS_DIR = path.join(root, 'secrets');
    delete process.env.GOOGLE_SHEETS_FAKE;
    importServiceAccountCredential(Buffer.from(JSON.stringify(CREDENTIAL)), 'credential.json');
    writeLocalSettings({
      spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/edit`,
      spreadsheetId: SPREADSHEET_ID,
      spreadsheetTitle: '',
      connectedEmail: CLIENT_EMAIL,
      authMode: 'service_account',
      updatedAt: new Date().toISOString(),
    });
    adapter = new FakeGoogleSheetsAdapter();
    seedManagedSpreadsheet();
    setGoogleSheetsAdapterForTests(adapter);
    setServiceAccountTokenProviderForTests(async () => 'fake-service-account-token');
  });

  afterEach(() => {
    setGoogleSheetsAdapterForTests(null);
    setServiceAccountTokenProviderForTests(null);
    delete process.env.GOOGLE_SHEETS_APP_DATA_DIR;
    delete process.env.GOOGLE_SHEETS_SECRETS_DIR;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('verifies, activates and leaves visible data and sync history unchanged', async () => {
    const visibleBefore = JSON.stringify(adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values);
    const logBefore = JSON.stringify(adapter.getSheet(SPREADSHEET_ID, GOOGLE_SYNC_LOG_SHEET_TITLE)!.values);
    const response = await testConnectionRoute();
    const body = await response.json() as { ok?: boolean; authMode?: string; writeTestRestored?: boolean };
    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      ok: true,
      authMode: 'service_account',
      writeTestRestored: true,
    });
    expect(readServiceAccountMetadata()).toMatchObject({
      credentialStatus: 'verified',
      connectionStatus: 'connected',
      active: true,
    });
    expect(JSON.stringify(adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values)).toBe(visibleBefore);
    expect(JSON.stringify(adapter.getSheet(SPREADSHEET_ID, GOOGLE_SYNC_LOG_SHEET_TITLE)!.values)).toBe(logBefore);
    expect(adapter.getSheet(SPREADSHEET_ID, '用户自定义分页')).toBeTruthy();
  });

  it('returns a share-as-editor instruction when the sheet is not accessible', async () => {
    adapter.getSpreadsheet = async () => {
      throw new GoogleSheetsApiError('forbidden', 403, 'read');
    };
    const response = await testConnectionRoute();
    const body = await response.json() as { error?: string };
    expect(response.status).toBe(400);
    expect(body.error).toContain(CLIENT_EMAIL);
    expect(body.error).toContain('编辑者');
    expect(readServiceAccountMetadata()).toMatchObject({
      connectionStatus: 'permission_denied',
      active: false,
    });
  });

  it('reports viewer-only permission without changing existing sheet values', async () => {
    const visibleBefore = JSON.stringify(adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values);
    adapter.updateValues = async () => {
      throw new GoogleSheetsApiError('forbidden', 403, 'write');
    };
    const response = await testConnectionRoute();
    const body = await response.json() as { error?: string };
    expect(response.status).toBe(400);
    expect(body.error).toContain('只有查看权限');
    expect(readServiceAccountMetadata().connectionStatus).toBe('viewer_only');
    expect(JSON.stringify(adapter.getSheet(SPREADSHEET_ID, GOOGLE_VISIBLE_SHEET_TITLE)!.values)).toBe(visibleBefore);
  });
});
