import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createGateway, parseTarget, projectProduct, AUTH_FRESHNESS_MS, HOST } from '../gateway.mjs';
import { MUSE_POLICY, POLICY_REQUEST_HEADER, PRODUCT_WINDOW_MS, inProductWindow, sourceUploadTime } from '../../../lib/muse-product-policy.mjs';
import { tunnelConfig, validateCloudState } from '../cloudflare.mjs';

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = publicKey.export({ format: 'jwk' }); jwk.kid = 'fixture';
const config = { gatewayKey: 'SYNTHETIC_GATEWAY_KEY_000000000000000000', internalToken: 'SYNTHETIC_INTERNAL_KEY_11111111111111111', cfClientId: 'fixture-client', teamName: 'fixture', audience: 'fixture-aud', jwks: { keys: [jwk] } };
const jwt = (extra = {}, head = {}) => {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'fixture', ...head })).toString('base64url');
  const p = Buffer.from(JSON.stringify({ iss: 'https://fixture.cloudflareaccess.com', common_name: 'fixture-client', aud: ['fixture-aud'], exp: Date.now() / 1000 + 60, ...extra })).toString('base64url');
  return `${h}.${p}.${sign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey).toString('base64url')}`;
};
const product = { productId: 1, source: { originalName: '模拟1688商品', originalColor: '蓝', originalSpec: '大', purchasePriceRmb: 1.83,
  originalImageUrl: '/api/bot/v1/products/1/source-image', sourceOrder: 'PRIVATE_ORDER', originalLineTotalRmb: 18.3 },
current: { shortName: '直播短名', name: 'NOT_THE_TARGET', sellingPriceMyr: 7.35, referenceUnitCostMyr: 1.14, manualNameEditVerified: true },
image: { available: true, url: '/api/bot/v1/products/1/image' }, internalPath: 'PRIVATE_PATH', token: config.internalToken };
const png = Buffer.from('89504e470d0a1a0a0000', 'hex');
product.access = { policy: MUSE_POLICY, sourceUploadedAt: new Date().toISOString() };
async function fixture(t, overrides = {}, handler) {
  const calls = [];
  const upstream = http.createServer((req, res) => {
    calls.push({ url: req.url, headers: req.headers });
    res.setHeader(POLICY_REQUEST_HEADER, MUSE_POLICY);
    res.setHeader('X-JC-Source-Uploaded-At', product.access.sourceUploadedAt);
    if (handler) return handler(req, res);
    if (req.url.endsWith('/image') || req.url.endsWith('/source-image')) return res.writeHead(200, { 'Content-Type': 'image/png' }).end(png);
    const body = /\/products\/1$/.test(req.url) ? product : { items: [product], pagination: { limit: 50, offset: 0, total: 1, hasMore: false } };
    res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'private=yes' }).end(JSON.stringify(body));
  });
  await new Promise(r => upstream.listen(0, '127.0.0.1', r));
  const gateway = createGateway({ ...config, serviceTokenExpiresAt: Date.now() + 86400000, ...overrides.config }, { origin: `http://127.0.0.1:${upstream.address().port}`, ...overrides.options });
  await new Promise(r => gateway.server.listen(0, '127.0.0.1', r));
  t.after(() => { gateway.stop(); upstream.closeAllConnections(); upstream.close(); });
  const request = (path = '/api/bot/v1/products', opts = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: gateway.server.address().port, path, method: opts.method ?? 'GET', agent: false,
      headers: { Host: HOST, 'X-JC-Product-Key': config.gatewayKey, 'Cf-Access-Jwt-Assertion': jwt(), ...opts.headers } }, res => {
      const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }); req.on('error', reject); req.end();
  });
  return { request, calls, gateway, upstream };
}

test('raw target allowlist: canonical routes and pagination only', () => {
  for (const p of ['/api/bot/v1/products', '/api/bot/v1/products?limit=100&offset=0', '/api/bot/v1/product-learning-samples?offset=9007199254740991', '/api/bot/v1/products/1', '/api/bot/v1/products/1/image', '/api/bot/v1/products/1/source-image']) assert.doesNotThrow(() => parseTarget(p));
  for (const p of ['/', '/api/import', '/api/repair', '/export', '/api/products/1', '/api/bot/v1/products/0', '/api/bot/v1/products/01', '/api/bot/v1/products/-1', '/api/bot/v1/products/9007199254740992', '/api/bot/v1/products/1/extra', '/api/bot/v1/products/1?limit=1', '/api/bot/v1/products/', '/api/bot/v1/products?', '/api/bot/v1/products?limit=0', '/api/bot/v1/products?limit=101', '/api/bot/v1/products?limit=1&limit=2', '/api/bot/v1/products?offset=-1', '/api/bot/v1/products?offset=01', '/api/bot/v1/products?offset=1e2', '/api/bot/v1/products?url=http://evil', '/api/bot/v1/products?limit=1&&offset=0', '/api/bot/v1/products?%6cimit=1', '/api/bot/v1/products?limit=1?', '//api/bot/v1/products', '/api/bot/v1/../products', '/api/bot/v1/products%2f1', '/api/bot/v1/%252e%252e/products', '/api/bot/v1/products\\1', 'http://127.0.0.1:3847/api/bot/v1/products', '/api/bot/v1/products#x', '/api/bot/v1/products\r\nHost:evil']) assert.throws(() => parseTarget(p), p);
});

test('five GET routes, exact facts, field minimisation and header isolation', async t => {
  const { request, calls } = await fixture(t);
  for (const p of ['/api/bot/v1/products', '/api/bot/v1/product-learning-samples', '/api/bot/v1/products/1', '/api/bot/v1/products/1/image', '/api/bot/v1/products/1/source-image']) {
    const r = await request(p, { headers: { Authorization: 'Bearer untrusted', Cookie: 'SECRET', 'X-Forwarded-Host': 'evil', Origin: 'https://evil' } });
    assert.equal(r.status, 200); assert.equal(r.headers['cache-control'], 'private, no-store');
    assert.equal(r.headers['set-cookie'], undefined); assert.equal(r.headers['access-control-allow-origin'], undefined);
    assert.ok(!r.body.includes(config.internalToken)); assert.ok(!r.body.includes('PRIVATE_'));
  }
  assert.equal(calls.length, 5);
  for (const c of calls) {
    assert.equal(c.headers.authorization, `Bearer ${config.internalToken}`);
    assert.equal(c.headers[POLICY_REQUEST_HEADER.toLowerCase()], MUSE_POLICY);
    for (const h of ['cookie', 'x-forwarded-host', 'x-jc-product-key', 'cf-access-jwt-assertion', 'origin']) assert.equal(c.headers[h], undefined);
  }
  const p = JSON.parse((await request('/api/bot/v1/products/1')).body);
  assert.equal(p.current.shortName, '直播短名'); assert.equal(p.current.sellingPriceMyr, 7.35);
  assert.equal(p.source.purchasePriceRmb, 1.83); assert.equal(p.current.referenceUnitCostMyr, 1.14);
  assert.equal(p.current.name, undefined); assert.equal(p.source.sourceOrder, undefined);
  assert.equal(projectProduct({ ...product, current: { ...product.current, shortName: null, sellingPriceMyr: 0 } }).current.shortName, null);
});

test('missing/incorrect JWT or gateway key, JWT claims and signatures fail closed', async t => {
  const { request, calls } = await fixture(t);
  for (const headers of [ { 'X-JC-Product-Key': '' }, { 'X-JC-Product-Key': 'wrong' }, { 'Cf-Access-Jwt-Assertion': '' }, { 'Cf-Access-Jwt-Assertion': jwt() + 'invalid' },
    ...[{ aud: ['other'] }, { common_name: 'different-service' }, { iss: 'https://evil' }, { exp: 1 }, { nbf: Date.now() / 1000 + 60 }].map(c => ({ 'Cf-Access-Jwt-Assertion': jwt(c) })),
    { 'Cf-Access-Jwt-Assertion': jwt({}, { alg: 'none' }) }, { 'Cf-Access-Jwt-Assertion': jwt({}, { kid: 'missing' }) } ]) assert.equal((await request(undefined, { headers })).status, 401);
  assert.equal(calls.length, 0);
});

test('writes, unknown paths, body, host and duplicate headers never reach JC', async t => {
  const { request, calls } = await fixture(t);
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']) assert.equal((await request(undefined, { method })).status, 405);
  for (const p of ['/', '/api/import', '/api/repair', '/export', '/api/bot/v1/products/../1', '/api/bot/v1/products%2F1', '/api/bot/v1/products?limit=1&limit=2']) assert.equal((await request(p)).status, 400);
  for (const headers of [{ Host: 'evil' }, { 'Content-Length': '0' }, { 'X-JC-Product-Key': [config.gatewayKey, config.gatewayKey] }]) assert.equal((await request(undefined, { headers })).status, 400);
  assert.equal(calls.length, 0);
});

test('raw HTTP smuggling and duplicate framing are rejected before upstream', async t => {
  const { gateway, calls } = await fixture(t);
  for (const framing of ['Content-Length: 0\r\nTransfer-Encoding: chunked', 'Content-Length: 0\r\nContent-Length: 0']) {
    await new Promise((resolve, reject) => {
      const socket = net.connect(gateway.server.address().port, '127.0.0.1', () => socket.end(`GET /api/bot/v1/products HTTP/1.1\r\nHost: ${HOST}\r\n${framing}\r\n\r\n`));
      socket.on('error', error => { if (error.code !== 'ECONNRESET') reject(error); }); socket.on('data', () => {}); socket.on('close', resolve);
    });
  }
  assert.equal(calls.length, 0);
});

test('redirects, MIME spoofing, invalid JSON, schema drift, oversized responses and 404 are bounded', async t => {
  let mode = 'redirect';
  const { request } = await fixture(t, { options: { maxBytes: 4096 } }, (_req, res) => {
    if (mode === 'redirect') return res.writeHead(302, { Location: 'http://evil' }).end();
    if (mode === 'missing') return res.writeHead(404).end('private stack');
    if (mode === 'mime') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('private');
    if (mode === 'image') return res.writeHead(200, { 'Content-Type': 'image/png' }).end('<script>');
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(mode === 'big' ? 'x'.repeat(5000) : mode === 'schema' ? '{}' : 'broken');
  });
  for (mode of ['redirect', 'mime', 'schema', 'big', 'json']) {
    const r = await request(); assert.equal(r.status, 502); assert.ok(!r.body.includes('private'));
  }
  mode = 'image'; assert.equal((await request('/api/bot/v1/products/1/image')).status, 502);
  mode = 'missing'; assert.equal((await request('/api/bot/v1/products/1/source-image')).status, 404);
});

test('read and total execution timeout, including drip-fed response', async t => {
  const a = await fixture(t, { options: { readMs: 30, totalMs: 100 } }, () => {});
  assert.equal((await a.request()).status, 504);
  const b = await fixture(t, { options: { readMs: 100, totalMs: 50 } }, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const timer = setInterval(() => res.write(' '), 5); res.on('close', () => clearInterval(timer));
  });
  assert.equal((await b.request()).status, 504);
});

test('global rate limit cannot be evaded by spoofed forwarded address', async t => {
  const { request } = await fixture(t, { options: { rate: 2 } });
  assert.equal((await request()).status, 200); assert.equal((await request()).status, 200);
  assert.equal((await request(undefined, { headers: { 'CF-Connecting-IP': '1.2.3.4' } })).status, 429);
});

test('healthy session survives 15 minutes, 30 minutes and 3 hours; manual stop kills active sockets', async t => {
  let clock = Date.now(), mono = 0;
  const a = await fixture(t, { options: { now: () => clock, monotonic: () => mono } }, (_req, res) => {
    const recent = { ...product, access: { policy: MUSE_POLICY, sourceUploadedAt: new Date(clock).toISOString() } };
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ items: [recent], pagination: { limit: 50, offset: 0, total: 1, hasMore: false } }));
  });
  const began = clock;
  for (const elapsed of [0, 900001, 1800001, 10800001, 86400001]) {
    clock = began + elapsed; mono = elapsed;
    a.gateway.updateAccess({ jwks: config.jwks, serviceTokenExpiresAt: clock + 86400000 });
    assert.equal((await a.request(undefined, { headers: { 'Cf-Access-Jwt-Assertion': jwt({ exp: clock / 1000 + 60 }) } })).status, 200);
  }
  const c = await fixture(t, {}, () => {});
  const pending = c.request().then(() => 'response', () => 'closed');
  await new Promise(r => setTimeout(r, 20)); c.gateway.stop(); assert.equal(await pending, 'closed');
  assert.equal(c.upstream.listening, true);
});

test('configuration fixes origin, Access JWT enforcement and catch-all; rejects policy/DNS drift', () => {
  const c = { appId: 'app', audience: 'aud', teamName: 'team', tunnelId: 'tunnel', serviceTokenId: 'service', cfClientId: 'client' };
  const state = { apps: [], app: { type: 'self_hosted', domain: HOST, aud: 'aud', service_auth_401_redirect: true },
    policies: [{ decision: 'non_identity', include: [{ service_token: { token_id: 'service' } }] }],
    dns: [{ name: HOST, type: 'CNAME', proxied: true, content: 'tunnel.cfargotunnel.com' }],
    tunnel: { id: 'tunnel', name: 'jc-muse-products', config_src: 'local' }, connections: [],
    serviceToken: { id: 'service', client_id: 'client', expires_at: new Date(Date.now() + 3600000).toISOString() } };
  assert.doesNotThrow(() => validateCloudState(c, state));
  for (const value of [false, undefined, null, 'true', 1]) {
    const app = { ...state.app, service_auth_401_redirect: value };
    if (value === undefined) delete app.service_auth_401_redirect;
    assert.throws(() => validateCloudState(c, { ...state, app }), /UNSAFE_ACCESS_APP/);
  }
  for (const decision of ['allow', 'bypass', 'deny']) assert.throws(() => validateCloudState(c, { ...state, policies: [{ ...state.policies[0], decision }] }));
  assert.throws(() => validateCloudState(c, { ...state, policies: [...state.policies, state.policies[0]] }));
  assert.throws(() => validateCloudState(c, { ...state, policies: [{ decision: 'non_identity', include: [{ everyone: {} }] }] }));
  assert.throws(() => validateCloudState(c, { ...state, dns: [] }));
  assert.throws(() => validateCloudState(c, { ...state, connections: [{}] }));
  assert.doesNotThrow(() => validateCloudState(c, { ...state, connections: [{}] }, { running: true }));
  for (const change of [{ enabled: false }, { expires_at: new Date(0).toISOString() }, { client_id: 'revoked' }]) {
    assert.throws(() => validateCloudState(c, { ...state, serviceToken: { ...state.serviceToken, ...change } }, { running: true }));
  }
  assert.throws(() => validateCloudState(c, { ...state, apps: [{ id: 'other', domain: `${HOST}/api` }] }));
  const tc = tunnelConfig(c, 'protected-fixture.json');
  assert.equal(tc.ingress[0].service, 'http://127.0.0.1:3851'); assert.equal(tc.ingress[0].originRequest.access.required, true);
  assert.deepEqual(tc.ingress[1], { service: 'http_status:404' });
});

test('UTC upload parsing and inclusive rolling boundaries reject unreliable/future times', () => {
  const now = Date.parse('2026-10-08T12:00:00.000Z');
  assert.equal(sourceUploadTime('2026-10-08 12:00:00'), now);
  for (const age of [0, PRODUCT_WINDOW_MS]) assert.equal(inProductWindow(new Date(now - age).toISOString(), now), true);
  for (const value of [null, '', '2026-02-30 12:00:00', '2026-10-08T12:00:00+08:00', new Date(now + 1).toISOString(), new Date(now - PRODUCT_WINDOW_MS - 1).toISOString()]) {
    assert.equal(inProductWindow(value, now), false);
  }
});

test('Service Token expiry, supervision silence, and clock rollback fail closed without an upstream read', async t => {
  for (const mode of ['credential-expiry', 'silence', 'rollback', 'monotonic']) {
    let clock = Date.now(), mono = 0;
    const a = await fixture(t, { config: { serviceTokenExpiresAt: clock + 1000 }, options: { now: () => clock, monotonic: () => mono } });
    if (mode === 'credential-expiry') clock += 1000;
    if (mode === 'silence') clock += AUTH_FRESHNESS_MS;
    if (mode === 'rollback') clock -= 1;
    if (mode === 'monotonic') mono += AUTH_FRESHNESS_MS;
    assert.equal((await a.request()).status, 401); assert.equal(a.calls.length, 0);
  }
});

test('gateway rejects old upstream implementations, old direct IDs/images and mid-response ageing', async t => {
  let clock = Date.now(), mode = 'legacy';
  const a = await fixture(t, { options: { now: () => clock } }, (req, res) => {
    const uploaded = new Date(clock - PRODUCT_WINDOW_MS - (mode === 'late' ? 0 : 1)).toISOString();
    if (mode === 'legacy') res.removeHeader(POLICY_REQUEST_HEADER);
    const isImage = req.url.endsWith('image');
    res.setHeader('X-JC-Source-Uploaded-At', uploaded);
    const body = isImage ? png : JSON.stringify({ ...product, access: { policy: MUSE_POLICY, sourceUploadedAt: uploaded } });
    res.writeHead(200, { 'Content-Type': isImage ? 'image/png' : 'application/json' });
    if (mode === 'late') clock++;
    res.end(body);
  });
  for (mode of ['legacy', 'old', 'late']) for (const suffix of ['', '/image', '/source-image']) {
    const r = await a.request('/api/bot/v1/products/1' + suffix, { headers: { [POLICY_REQUEST_HEADER]: 'all-products' } });
    assert.equal(r.status, 502); assert.ok(!r.body.includes('模拟1688商品'));
  }
  for (const call of a.calls) assert.equal(call.headers[POLICY_REQUEST_HEADER.toLowerCase()], MUSE_POLICY);
});
