import fs from 'fs';
import os from 'os';
import path from 'path';
import { defineConfig, devices } from '@playwright/test';

const testDataRoot = process.env.JC_LOCAL_DATA_ROOT?.trim()
  ? path.resolve(process.env.JC_LOCAL_DATA_ROOT)
  : fs.mkdtempSync(path.join(os.tmpdir(), 'jc-playwright-'));
process.env.JC_LOCAL_DATA_ROOT = testDataRoot;
process.env.TEST_DB_PATH = process.env.TEST_DB_PATH?.trim()
  ? path.resolve(process.env.TEST_DB_PATH)
  : path.join(testDataRoot, 'isolated-e2e.db');
process.env.TEST_STORAGE_PATH = process.env.TEST_STORAGE_PATH?.trim()
  ? path.resolve(process.env.TEST_STORAGE_PATH)
  : path.join(testDataRoot, 'files');
process.env.JC_SYSTEM_ORDER_IMPORT_ROOT = process.env.JC_SYSTEM_ORDER_IMPORT_ROOT?.trim()
  ? path.resolve(process.env.JC_SYSTEM_ORDER_IMPORT_ROOT)
  : path.join(testDataRoot, 'system-orders');
process.env.HOTSNET_RUNTIME_ROOT = process.env.HOTSNET_RUNTIME_ROOT?.trim()
  ? path.resolve(process.env.HOTSNET_RUNTIME_ROOT)
  : path.join(testDataRoot, 'runtime', 'hotsnet-image-uploader');
process.env.HOTSNET_UPLOADER_FAKE = '1';
process.env.HOTSNET_FAKE_ITEM_DELAY_MS = '80';
process.env.GOOGLE_SHEETS_FAKE = '1';
process.env.GOOGLE_SHEETS_APP_DATA_DIR = process.env.GOOGLE_SHEETS_APP_DATA_DIR?.trim()
  ? path.resolve(process.env.GOOGLE_SHEETS_APP_DATA_DIR)
  : path.join(testDataRoot, 'google-sheets');
process.env.GOOGLE_SHEETS_SECRETS_DIR = process.env.GOOGLE_SHEETS_SECRETS_DIR?.trim()
  ? path.resolve(process.env.GOOGLE_SHEETS_SECRETS_DIR)
  : path.join(testDataRoot, 'google-sheets-secrets');
process.env.GOOGLE_SHEETS_CLIENT_ID = process.env.GOOGLE_SHEETS_CLIENT_ID?.trim() || 'playwright-fake-client';
process.env.GOOGLE_SHEETS_CLIENT_SECRET = process.env.GOOGLE_SHEETS_CLIENT_SECRET?.trim() || 'playwright-fake-secret';
process.env.GOOGLE_SHEETS_REDIRECT_URI = process.env.GOOGLE_SHEETS_REDIRECT_URI?.trim()
  || 'http://localhost:3848/api/google-sheets/oauth/callback';
const webServerEnv: Record<string, string> = {};
for (const [key, value] of Object.entries(process.env)) {
  if (value !== undefined) webServerEnv[key] = value;
}

const PORT = process.env.PLAYWRIGHT_PORT ?? '3848';
const baseURL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: 'list',
  globalSetup: './tests/e2e/global-setup.ts',
  timeout: 60000,
  use: {
    baseURL,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: `npx next start -p ${PORT} --hostname 127.0.0.1`,
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 120000,
    env: webServerEnv,
  },
});
