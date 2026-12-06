import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOST } from '../gateway.mjs';
import { preflight, validateCloudState } from '../cloudflare.mjs';

const c = { appId: 'app', audience: 'aud', teamName: 'team', tunnelId: 'tunnel', serviceTokenId: 'service', cfClientId: 'client' };
const localForms = [{ config_src: 'local' }, { remote_config: false }, { config_src: 'local', remote_config: false }];
function state(fields) {
  return { apps: [], app: { type: 'self_hosted', domain: HOST, aud: c.audience, service_auth_401_redirect: true },
    policies: [{ decision: 'non_identity', include: [{ service_token: { token_id: c.serviceTokenId } }] }],
    dns: [{ name: HOST, type: 'CNAME', proxied: true, content: `${c.tunnelId}.cfargotunnel.com` }],
    tunnel: { id: c.tunnelId, name: 'jc-muse-products', deleted_at: null, ...fields }, connections: [],
    serviceToken: { id: c.serviceTokenId, client_id: c.cfClientId, expires_at: new Date(Date.now() + 3600000).toISOString() } };
}

test('Tunnel mode matrix: only three strictly typed local combinations pass (144 combinations)', () => {
  const absent = Symbol('absent');
  const sources = [absent, undefined, null, 'local', 'cloudflare', '', 'unknown', true, false, 0, [], {}];
  const remotes = [absent, undefined, null, false, true, 0, 1, 'false', 'true', '', [], {}];
  for (const [i, source] of sources.entries()) for (const [j, remote] of remotes.entries()) {
    const fields = {};
    if (source !== absent) fields.config_src = source;
    if (remote !== absent) fields.remote_config = remote;
    const accepted = (source === 'local' && (remote === absent || remote === false)) || (source === absent && remote === false);
    for (const running of [false, true]) {
      const verify = () => validateCloudState(c, state(fields), { running });
      const label = `source case ${i}, remote case ${j}, running ${running}`;
      if (accepted) assert.doesNotThrow(verify, label);
      else assert.throws(verify, /TUNNEL_NOT_DEDICATED_OR_ALREADY_CONNECTED/, label);
    }
  }
});

test('both conflicting field pairs and both remote-management representations are rejected', () => {
  for (const fields of [{ config_src: 'local', remote_config: true }, { config_src: 'cloudflare', remote_config: false },
    { config_src: 'cloudflare' }, { remote_config: true }, { config_src: 'cloudflare', remote_config: true }]) {
    assert.throws(() => validateCloudState(c, state(fields)), /TUNNEL_NOT_DEDICATED_OR_ALREADY_CONNECTED/);
  }
});

test('all accepted local forms retain identity, deletion, connections, Access, DNS and Service Token checks', () => {
  const corruptions = [
    s => { s.tunnel.id = 'other'; },
    s => { s.tunnel.name = 'other'; },
    s => { s.tunnel.deleted_at = '2026-01-01T00:00:00Z'; },
    s => { s.app.service_auth_401_redirect = false; },
    s => { delete s.app.service_auth_401_redirect; },
    s => { s.app.aud = 'other'; },
    s => { s.app.domain = 'other.example'; },
    s => { s.app.options_preflight_bypass = true; },
    s => { s.app.read_service_tokens_from_header = 'Authorization'; },
    s => { s.apps = [{ id: 'other', domain: `${HOST}/api` }]; },
    s => { s.policies[0].decision = 'allow'; },
    s => { s.policies.push(s.policies[0]); },
    s => { s.policies[0].include[0].service_token.token_id = 'other'; },
    s => { s.dns[0].content = 'other.cfargotunnel.com'; },
    s => { s.dns[0].proxied = false; },
    s => { s.serviceToken.id = 'other'; },
    s => { s.serviceToken.client_id = 'other'; },
    s => { s.serviceToken.enabled = false; },
    s => { s.serviceToken.expires_at = '2000-01-01T00:00:00Z'; },
  ];
  for (const fields of localForms) {
    for (const corrupt of corruptions) {
      const changed = state(fields); corrupt(changed);
      for (const running of [false, true]) assert.throws(() => validateCloudState(c, changed, { running }));
    }
    const connected = state(fields); connected.connections = [{}];
    assert.throws(() => validateCloudState(c, connected), /TUNNEL_NOT_DEDICATED_OR_ALREADY_CONNECTED/);
    assert.doesNotThrow(() => validateCloudState(c, connected, { running: true }));
  }
});

test('full preflight accepts legacy local API response and rejects conflicts without real network calls', async t => {
  const config = { ...c, accountId: 'a'.repeat(32), zoneId: 'b'.repeat(32), audience: 'c'.repeat(64),
    appId: '00000000-0000-4000-8000-000000000001', tunnelId: '00000000-0000-4000-8000-000000000002',
    serviceTokenId: '00000000-0000-4000-8000-000000000003', mode: 'fixture', approval: 'APPROVED_SYNTHETIC_EXTERNAL_CONNECTION',
    gatewayKey: 'SYNTHETIC_GATEWAY_KEY_000000000000000000', internalToken: 'SYNTHETIC_INTERNAL_KEY_11111111111111111',
    cfApiToken: 'SYNTHETIC_CF_API_ONLY', cfClientId: 'SYNTHETIC_CLIENT_ID_ONLY', cfClientSecret: 'SYNTHETIC_CLIENT_SECRET_ONLY' };
  config.tunnelCredentials = { AccountTag: config.accountId, TunnelID: config.tunnelId, TunnelSecret: 'D'.repeat(44) };
  let fields = { remote_config: false }, requests = 0;
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    requests++;
    assert.equal(options.redirect, 'error'); assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.method ?? 'GET', 'GET');
    if (target === `https://${config.teamName}.cloudflareaccess.com/cdn-cgi/access/certs`) return Response.json({ keys: [] });
    assert.equal(options.headers.Authorization, `Bearer ${config.cfApiToken}`);
    const account = `https://api.cloudflare.com/client/v4/accounts/${config.accountId}`;
    const responses = {
      [`${account}/access/apps?per_page=100`]: [],
      [`${account}/access/apps/${config.appId}`]: { ...state(fields).app, aud: config.audience },
      [`${account}/access/apps/${config.appId}/policies?per_page=100`]: [{ decision: 'non_identity', include: [{ service_token: { token_id: config.serviceTokenId } }] }],
      [`https://api.cloudflare.com/client/v4/zones/${config.zoneId}/dns_records?name=${HOST}&per_page=100`]: [{ name: HOST, type: 'CNAME', proxied: true, content: `${config.tunnelId}.cfargotunnel.com` }],
      [`${account}/cfd_tunnel/${config.tunnelId}`]: { ...state(fields).tunnel, id: config.tunnelId },
      [`${account}/cfd_tunnel/${config.tunnelId}/connections`]: [],
      [`${account}/access/service_tokens/${config.serviceTokenId}`]: { ...state(fields).serviceToken, id: config.serviceTokenId, client_id: config.cfClientId },
    };
    assert.ok(Object.hasOwn(responses, target));
    return Response.json({ success: true, result: responses[target] });
  });
  for (fields of localForms) { requests = 0; assert.deepEqual((await preflight(config)).jwks, { keys: [] }); assert.equal(requests, 8); }
  for (fields of [{}, { config_src: null, remote_config: false }, { remote_config: 'false' },
    { config_src: 'local', remote_config: true }, { config_src: 'cloudflare', remote_config: false }]) {
    await assert.rejects(preflight(config), /TUNNEL_NOT_DEDICATED_OR_ALREADY_CONNECTED/);
  }
});
