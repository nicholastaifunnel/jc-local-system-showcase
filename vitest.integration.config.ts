import fs from 'fs';
import os from 'os';
import path from 'path';
import { defineConfig } from 'vitest/config';

const testDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-vitest-int-'));
process.env.JC_LOCAL_DATA_ROOT = testDataRoot;
process.env.TEST_DB_PATH = path.join(testDataRoot, 'isolated-integration.db');
process.env.TEST_STORAGE_PATH = path.join(testDataRoot, 'files');
process.env.JC_SYSTEM_ORDER_IMPORT_ROOT = path.join(testDataRoot, 'system-orders');
process.env.HOTSNET_RUNTIME_ROOT = path.join(testDataRoot, 'runtime', 'hotsnet-image-uploader');
process.env.HOTSNET_UPLOADER_FAKE = '1';
process.env.GOOGLE_SHEETS_APP_DATA_DIR = path.join(testDataRoot, 'google-sheets');
process.env.GOOGLE_SHEETS_SECRETS_DIR = path.join(testDataRoot, 'google-sheets-secrets');

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/integration/**/*.test.ts'],
    globals: false,
    testTimeout: 30000,
    fileParallelism: false,
    globalSetup: ['tests/helpers/production-integrity.ts'],
    env: {
      JC_LOCAL_DATA_ROOT: testDataRoot,
      TEST_DB_PATH: process.env.TEST_DB_PATH,
      TEST_STORAGE_PATH: process.env.TEST_STORAGE_PATH,
      JC_SYSTEM_ORDER_IMPORT_ROOT: process.env.JC_SYSTEM_ORDER_IMPORT_ROOT,
      HOTSNET_RUNTIME_ROOT: process.env.HOTSNET_RUNTIME_ROOT,
      HOTSNET_UPLOADER_FAKE: '1',
      GOOGLE_SHEETS_APP_DATA_DIR: process.env.GOOGLE_SHEETS_APP_DATA_DIR,
      GOOGLE_SHEETS_SECRETS_DIR: process.env.GOOGLE_SHEETS_SECRETS_DIR,
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
});
