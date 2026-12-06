import http from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { MUSE_POLICY, POLICY_REQUEST_HEADER, inProductWindow } from '../../lib/muse-product-policy.mjs';
import { createProbeObserver } from './probe-diagnostics.mjs';
import { jwtVerifier } from './jwt-verifier.mjs';
export { jwtVerifier } from './jwt-verifier.mjs';

// Renewable supervision freshness, NOT a limit on connection duration.
export const AUTH_FRESHNESS_MS = 60000;
export const ORIGIN = 'http://127.0.0.1:3847';
export const HOST = 'jc-bot.ntfunneldesign.com';
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', Connection: 'close' };
const hash = (s) => createHash('sha256').update(s).digest();
export const sameSecret = (a, b) => typeof a === 'string' && typeof b === 'string' && timingSafeEqual(hash(a), hash(b));
export function checkSecrets(config) {
  for (const value of [config.gatewayKey, config.internalToken]) {
    if (typeof value !== 'string' || !/^[\x21-\x7e]{32,256}$/.test(value) || /[,]/.test(value)) throw Error('INVALID_CREDENTIALS');
  }
  if (sameSecret(config.gatewayKey, config.internalToken)) throw Error('SEPARATE_CREDENTIALS_REQUIRED');
}

// Parse the raw request target BEFORE any URL normalisation. No encoded spelling is needed.
export function parseTarget(raw) {
  if (typeof raw !== 'string' || raw.length > 512 || !/^\/[A-Za-z0-9/?=&-]+$/.test(raw)) throw Error('INVALID_TARGET');
  const [path, query, extra] = raw.split('?');
  const list = ['/api/bot/v1/products', '/api/bot/v1/product-learning-samples'].includes(path);
  const match = /^\/api\/bot\/v1\/products\/([1-9][0-9]*)(\/(image|source-image))?$/.exec(path);
  if ((!list && !match) || extra !== undefined || (match && (!Number.isSafeInteger(Number(match[1])) || query !== undefined))) throw Error('INVALID_TARGET');
  const params = {};
  if (query !== undefined) {
    if (!query) throw Error('INVALID_TARGET');
    for (const pair of query.split('&')) {
      const m = /^(limit|offset)=(0|[1-9][0-9]*)$/.exec(pair);
      if (!m || Object.hasOwn(params, m[1])) throw Error('INVALID_TARGET');
      const n = Number(m[2]);
      if (!Number.isSafeInteger(n) || (m[1] === 'limit' && (n < 1 || n > 100))) throw Error('INVALID_TARGET');
      params[m[1]] = n;
    }
  }
  return { target: raw, list, image: Boolean(match?.[3]), id: match ? Number(match[1]) : null, limit: params.limit ?? 50, offset: params.offset ?? 0 };
}

const text = (v) => { if (v !== null && (typeof v !== 'string' || v.length > 4000)) throw Error('INVALID_SCHEMA'); return v; };
const number = (v) => { if (v !== null && (typeof v !== 'number' || !Number.isFinite(v))) throw Error('INVALID_SCHEMA'); return v; };
export function projectProduct(p, now = Date.now()) {
  if (p?.access?.policy !== MUSE_POLICY || !inProductWindow(p.access.sourceUploadedAt, now)) throw Error('PRODUCT_OUTSIDE_WINDOW');
  if (!Number.isSafeInteger(p?.productId) || p.productId < 1 || typeof p.current?.manualNameEditVerified !== 'boolean'
      || typeof p.image?.available !== 'boolean') throw Error('INVALID_SCHEMA');
  const base = `/api/bot/v1/products/${p.productId}`;
  if (p.source.originalImageUrl !== null && p.source.originalImageUrl !== `${base}/source-image`) throw Error('INVALID_SCHEMA');
  if (p.image.url !== (p.image.available ? `${base}/image` : null)) throw Error('INVALID_SCHEMA');
  return {
    productId: p.productId,
    access: { policy: MUSE_POLICY, sourceUploadedAt: p.access.sourceUploadedAt },
    source: { originalName: text(p.source.originalName), originalColor: text(p.source.originalColor), originalSpec: text(p.source.originalSpec),
      purchasePriceRmb: number(p.source.purchasePriceRmb), originalImageUrl: p.source.originalImageUrl },
    current: { shortName: text(p.current.shortName), sellingPriceMyr: number(p.current.sellingPriceMyr),
      referenceUnitCostMyr: number(p.current.referenceUnitCostMyr), manualNameEditVerified: p.current.manualNameEditVerified },
    image: { available: p.image.available, url: p.image.url },
    fieldSources: {
      originalName: 'JC verified original import: original_name', originalColor: 'JC verified original import: original_color',
      originalSpec: 'JC verified original import: original_spec', purchasePriceRmb: 'JC verified original import: original_unit_price_rmb (RMB)',
      shortName: 'JC current short_name; null means unavailable; no fallback', sellingPriceMyr: 'JC current selling_price_myr (MYR); unchanged',
      referenceUnitCostMyr: 'JC current reference_unit_cost_myr (MYR)', manualNameEditVerified: 'JC matching current manual-edit audit revision',
      image: 'JC current active image binding', originalImageUrl: 'JC verified persisted source-image manifest; null if unavailable',
    },
  };
}

export function projectResponse(value, route, now = Date.now()) {
  if (!route.list) {
    const result = projectProduct(value, now);
    if (result.productId !== route.id) throw Error('INVALID_SCHEMA');
    return result;
  }
  const p = value?.pagination;
  if (!Array.isArray(value?.items) || value.items.length > route.limit || !p || p.limit !== route.limit || p.offset !== route.offset
    || !Number.isSafeInteger(p.total) || p.total < 0 || typeof p.hasMore !== 'boolean'
    || p.hasMore !== (p.offset + value.items.length < p.total)) throw Error('INVALID_SCHEMA');
  return { items: value.items.map(p => projectProduct(p, now)), pagination: { limit: p.limit, offset: p.offset, total: p.total, hasMore: p.hasMore } };
}

export function validImage(bytes, mime) {
  return (mime === 'image/png' && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    || (mime === 'image/jpeg' && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
    || (mime === 'image/webp' && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP');
}

// Only module-level tests can inject a synthetic upstream; the process entry fixes ORIGIN.
export function createGateway(config, { origin = ORIGIN, now = Date.now, monotonic = () => performance.now(),
  maxBytes = 8 * 1024 * 1024, totalMs = 10000, readMs = 3000, connectMs = 2000, rate = 120, initialAccessAgeMs = 0 } = {}) {
  checkSecrets(config);
  let validJwt, serviceTokenExpiresAt, refreshedAt, refreshedMono;
  const updateAccess = (access, ageMs = 0) => {
    if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs >= AUTH_FRESHNESS_MS) throw Error('EXPIRED_ACCESS_SNAPSHOT');
    if (!Number.isFinite(access.serviceTokenExpiresAt) || access.serviceTokenExpiresAt <= now()) throw Error('INVALID_SERVICE_TOKEN');
    validJwt = jwtVerifier({ ...config, jwks: access.jwks });
    serviceTokenExpiresAt = access.serviceTokenExpiresAt;
    // Receiving an old result must not restart its original freshness budget.
    refreshedAt = now() - ageMs; refreshedMono = monotonic() - ageMs;
  };
  updateAccess(config, initialAccessAgeMs);
  let closed = false, tokens = rate, refill = monotonic(), inflight = 0;
  const sockets = new Set(), upstreams = new Set();
  const probeObserver = createProbeObserver({ now:monotonic });
  const authorized = () => !closed && now() < serviceTokenExpiresAt && now() >= refreshedAt
    && now() - refreshedAt < AUTH_FRESHNESS_MS && monotonic() - refreshedMono < AUTH_FRESHNESS_MS;
  const server = http.createServer({ maxHeaderSize: 16384, requestTimeout: 5000, headersTimeout: 5000, connectionsCheckingInterval: 500 }, (req, res) => {
    const observing = probeObserver.matches(req);
    const verification = { gatewayKeyVerification:'NOT_REACHED', jwtVerification:'NOT_REACHED' };
    const reply = (status, body, mime = 'application/json') => {
      if (observing) probeObserver.record(verification);
      if (!res.destroyed) res.writeHead(status, { ...headers, 'Content-Type': mime }).end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    if (!authorized()) return reply(401, { error: 'ACCESS_UNAVAILABLE' });
    tokens = Math.min(rate, tokens + Math.max(0, monotonic() - refill) * rate / 60000); refill = monotonic();
    if (tokens < 1 || inflight >= 4) return reply(429, { error: 'RATE_LIMITED' });
    tokens--;
    if (req.method !== 'GET') return reply(405, { error: 'GET_ONLY' });
    const seen = new Set();
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i].toLowerCase();
      if (seen.has(name)) return reply(400, { error: 'DUPLICATE_HEADER' });
      seen.add(name);
    }
    if (req.headers['transfer-encoding'] || req.headers['content-length'] || req.headers.expect || req.headers.upgrade) return reply(400, { error: 'BODY_NOT_ALLOWED' });
    if (![HOST, '127.0.0.1:3851'].includes(req.headers.host)) return reply(400, { error: 'INVALID_HOST' });
    const keyValid = sameSecret(req.headers['x-jc-product-key'], config.gatewayKey);
    verification.gatewayKeyVerification = keyValid ? 'PASS' : 'FAIL';
    // Preserve the original short-circuit order: failed Key never evaluates JWT.
    let jwtValid = false;
    if (keyValid) {
      const detail = validJwt.inspect(req.headers['cf-access-jwt-assertion'], now());
      jwtValid = detail.accepted;
      verification.jwtVerification = jwtValid ? 'PASS' : 'FAIL';
      if (observing) verification.jwtDiagnostic = detail;
    }
    if (!keyValid || !jwtValid) return reply(401, { error: 'UNAUTHORIZED' });
    let route;
    try { route = parseTarget(req.url); } catch { return reply(400, { error: 'INVALID_TARGET' }); }
    inflight++;
    let done = false;
    const finish = (status, body, mime) => {
      if (done) return;
      done = true; inflight--; clearTimeout(totalTimer); clearTimeout(connectTimer);
      upstreams.delete(upstream); upstream.destroy();
      if (!authorized() || !validJwt(req.headers['cf-access-jwt-assertion'], now())) reply(401, { error: 'ACCESS_UNAVAILABLE' }); else reply(status, body, mime);
    };
    // No user header, Host, Cookie, URL, proxy or redirect can control this request.
    const upstream = http.get(`${origin}${route.target}`, { agent: false, headers: {
      Authorization: `Bearer ${config.internalToken}`, Accept: route.image ? 'image/png, image/jpeg, image/webp' : 'application/json',
      'Accept-Encoding': 'identity', Connection: 'close', [POLICY_REQUEST_HEADER]: MUSE_POLICY,
    } }, (response) => {
      if (response.statusCode !== 200) return finish(response.statusCode === 404 ? 404 : 502, { error: response.statusCode === 404 ? 'NOT_FOUND' : 'UPSTREAM_REJECTED' });
      if (response.headers[POLICY_REQUEST_HEADER.toLowerCase()] !== MUSE_POLICY) return finish(502, { error: 'PRODUCT_POLICY_REQUIRED' });
      const mime = String(response.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      if (response.headers['content-encoding'] || (route.image ? !['image/png', 'image/jpeg', 'image/webp'].includes(mime) : mime !== 'application/json')) return finish(502, { error: 'INVALID_RESPONSE' });
      let size = 0;
      const chunks = [];
      response.on('data', chunk => {
        size += chunk.length;
        if (size > maxBytes || !authorized()) finish(502, { error: 'RESPONSE_LIMIT' }); else chunks.push(chunk);
      });
      response.on('error', () => finish(502, { error: 'UPSTREAM_UNAVAILABLE' }));
      response.on('end', () => {
        if (done) return;
        try {
          const body = Buffer.concat(chunks);
          if (route.image) {
            if (!validImage(body, mime) || !inProductWindow(response.headers['x-jc-source-uploaded-at'], now())) throw Error('INVALID_IMAGE');
            finish(200, body, mime);
          } else finish(200, projectResponse(JSON.parse(body.toString('utf8')), route, now()));
        } catch { finish(502, { error: 'INVALID_RESPONSE' }); }
      });
    });
    upstreams.add(upstream);
    const totalTimer = setTimeout(() => finish(504, { error: 'UPSTREAM_TIMEOUT' }), totalMs);
    const connectTimer = setTimeout(() => finish(504, { error: 'UPSTREAM_TIMEOUT' }), connectMs);
    upstream.on('socket', s => s.once('connect', () => clearTimeout(connectTimer)));
    upstream.setTimeout(readMs, () => finish(504, { error: 'UPSTREAM_TIMEOUT' }));
    upstream.on('error', () => finish(502, { error: 'UPSTREAM_UNAVAILABLE' }));
    res.on('close', () => { if (!done) finish(499, { error: 'CLOSED' }); });
  });
  server.maxConnections = 32;
  server.maxRequestsPerSocket = 1;
  server.on('connection', socket => { sockets.add(socket); socket.setTimeout(12000, () => socket.destroy()); socket.on('close', () => sockets.delete(socket)); });
  server.on('clientError', (_error, socket) => socket.destroy());
  server.on('checkContinue', (_req, res) => res.writeHead(400, headers).end());
  server.on('upgrade', (_req, socket) => socket.destroy());
  server.on('connect', (_req, socket) => socket.destroy());
  const stop = () => {
    closed = true;
    for (const request of upstreams) request.destroy();
    for (const socket of sockets) socket.destroy();
    server.close();
  };
  return { server, stop, updateAccess, authorized, armProbe:nonce=>probeObserver.arm(nonce),
    probeSnapshot:()=>({gatewayListener:server.listening?'READY':'NOT_READY',...probeObserver.snapshot()}) };
}
