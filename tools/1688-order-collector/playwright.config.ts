import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';

const dataRoot = process.env.COLLECTOR_E2E_DATA_ROOT ??
  fs.mkdtempSync(path.join(os.tmpdir(), 'collector-playwright-'));
const systemOrderRoot = process.env.COLLECTOR_E2E_SYSTEM_ORDER_ROOT ??
  path.join(dataRoot, 'system-orders');
process.env.COLLECTOR_E2E_DATA_ROOT = dataRoot;
process.env.COLLECTOR_E2E_SYSTEM_ORDER_ROOT = systemOrderRoot;

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 45_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:3859',
    trace: 'off',
    screenshot: 'off',
    video: 'off'
  },
  webServer: [
    {
      command: 'tsx src/fake-cli.ts',
      port: 3868,
      reuseExistingServer: false,
      env: { FAKE_1688_PORT: '3868' }
    },
    {
      command: 'tsx src/collector-cli.ts',
      port: 3859,
      reuseExistingServer: false,
      env: {
        '1688_COLLECTOR_PORT': '3859',
        COLLECTOR_DATA_ROOT: dataRoot,
        SYSTEM_ORDER_ROOT: systemOrderRoot,
        COLLECTOR_1688_BASE_URL: 'http://127.0.0.1:3868',
        COLLECTOR_ORDER_LIST_URL: 'http://127.0.0.1:3868/order/buyer_order_list.htm',
        COLLECTOR_HEADLESS: '1',
        COLLECTOR_DISABLE_SHELL_OPEN: '1',
        COLLECTOR_TEST_MODE: '1',
        COLLECTOR_BUILD_COMMIT: 'test-build',
        COLLECTOR_POLL_INTERVAL_MS: '20',
        COLLECTOR_ORDER_LIST_TIMEOUT_MS: '1000',
        COLLECTOR_PAGE_SIZE_TIMEOUT_MS: '3000',
        COLLECTOR_PAGE_NAVIGATION_TIMEOUT_MS: '1000',
        COLLECTOR_ORDER_DETAIL_TIMEOUT_MS: '1000',
        COLLECTOR_SNAPSHOT_TIMEOUT_MS: '1000',
        COLLECTOR_PRINT_PAGE_TIMEOUT_MS: '1000',
        COLLECTOR_IMAGE_DOWNLOAD_TIMEOUT_MS: '2000'
      }
    }
  ]
});
