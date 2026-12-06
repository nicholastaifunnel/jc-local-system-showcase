import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/google-sheets/service-account/route';

const PRIVATE_KEY = [
  '-----BEGIN PRIVATE KEY-----',
  'ROUTE_TEST_FIXTURE_NOT_A_REAL_KEY',
  '-----END PRIVATE KEY-----',
].join('\n');

function fixture() {
  return {
    type: 'service_account',
    project_id: 'route-test',
    private_key_id: 'route-key',
    private_key: PRIVATE_KEY,
    client_email: 'route-test@route-test.iam.gserviceaccount.com',
    token_uri: 'https://oauth2.googleapis.com/token',
  };
}

let root = '';

describe('service account credential upload API', () => {
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-sa-route-'));
    process.env.GOOGLE_SHEETS_APP_DATA_DIR = path.join(root, 'app-data');
    process.env.GOOGLE_SHEETS_SECRETS_DIR = path.join(root, 'secrets');
  });

  afterEach(() => {
    delete process.env.GOOGLE_SHEETS_APP_DATA_DIR;
    delete process.env.GOOGLE_SHEETS_SECRETS_DIR;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('accepts browser multipart content and never returns the private key', async () => {
    const form = new FormData();
    form.append('credential', new Blob([JSON.stringify(fixture())], { type: 'application/json' }), 'credential.json');
    const response = await POST(new Request('http://localhost/api/google-sheets/service-account', {
      method: 'POST',
      body: form,
    }));
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(text).toContain('route-test@route-test.iam.gserviceaccount.com');
    expect(text).not.toContain('PRIVATE KEY');
    expect(text).not.toContain('private_key');
    expect(text).not.toContain('ROUTE_TEST_FIXTURE');
  });

  it('rejects a frontend path string instead of accepting arbitrary filesystem paths', async () => {
    const response = await POST(new Request('http://localhost/api/google-sheets/service-account', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'C:\\Users\\HP\\Downloads\\credential.json' }),
    }));
    const body = await response.json() as { error?: string };
    expect(response.status).toBe(415);
    expect(body.error).toContain('不接受路径');
    expect(fs.existsSync(path.join(root, 'secrets', 'google-sheets-service-account.json'))).toBe(false);
  });
});
