import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createFixtureOrigin } from '../fixture.mjs';
import { projectResponse, parseTarget } from '../gateway.mjs';
import { tunnelConfig, serviceHeaders } from '../cloudflare.mjs';
import { MUSE_POLICY, POLICY_REQUEST_HEADER, PRODUCT_WINDOW_MS } from '../../../lib/muse-product-policy.mjs';

test('synthetic external-acceptance backend supports pagination and independently missing source image', async t => {
  const token = 'SYNTHETIC_INTERNAL_ONLY';
  let clock = Date.now();
  const fixture = await createFixtureOrigin(token, { now: () => clock });
  const headers = { Authorization: `Bearer ${token}`, [POLICY_REQUEST_HEADER]: MUSE_POLICY };
  t.after(() => { fixture.server.closeAllConnections(); fixture.server.close(); });
  const ids = [];
  for (const offset of [0, 2, 4]) {
    const target = `/api/bot/v1/products?limit=2&offset=${offset}`;
    const response = await fetch(fixture.origin + target, { headers });
    assert.equal(response.status, 200);
    const projected = projectResponse(await response.json(), parseTarget(target));
    ids.push(...projected.items.map(i => i.productId));
    assert.equal(projected.pagination.hasMore, offset < 4);
  }
  assert.deepEqual(ids, [1, 2, 3, 4, 5]);
  assert.equal((await fetch(fixture.origin + '/api/bot/v1/products/1/source-image', { headers })).status, 404);
  assert.equal((await fetch(fixture.origin + '/api/bot/v1/products')).status, 401);
  clock += PRODUCT_WINDOW_MS + 1;
  for (const suffix of ['', '/image', '/source-image']) assert.equal((await fetch(fixture.origin + '/api/bot/v1/products/2' + suffix, { headers })).status, 404);
  assert.equal((await (await fetch(fixture.origin + '/api/bot/v1/products', { headers })).json()).pagination.total, 0);
});

test('single-header mode retains two independent credentials', () => {
  const headers = serviceHeaders({ serviceTokenHeader: 'Authorization', cfClientId: 'fake-client', cfClientSecret: 'fake-secret' });
  assert.deepEqual(JSON.parse(headers.Authorization), { 'cf-access-client-id': 'fake-client', 'cf-access-client-secret': 'fake-secret' });
  assert.equal(headers['X-JC-Product-Key'], undefined);
});

test('installed cloudflared parses generated local config without starting any tunnel', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-muse-config-test-'));
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify(tunnelConfig({ tunnelId: '00000000-0000-4000-8000-000000000001', teamName: 'fixture', audience: '0'.repeat(64) }, path.join(dir, 'unused-fixture-credentials.json'))));
  const output = execFileSync('cloudflared', ['tunnel', '--config', file, 'ingress', 'validate'], { encoding: 'utf8', timeout: 10000, windowsHide: true });
  assert.match(output, /OK/);
});
