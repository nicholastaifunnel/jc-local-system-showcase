import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { generateKeyPairSync, sign, webcrypto } from 'node:crypto';
import { jwtVerifier } from '../jwt-verifier.mjs';
import { jwtDiagnostic, emptyJwtDiagnostic } from '../jwt-diagnostics.mjs';
import { createGateway, HOST } from '../gateway.mjs';

// All key material and JWTs are generated in memory. No real configuration,
// credential files, Cloudflare endpoint, fixed gateway port, or 3847 is used.
const NOW = Date.parse('2026-10-09T00:00:00.000Z');
const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const rotatedPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'synthetic-key', alg: 'RS256', use: 'sig' };
const rotatedJwk = { ...rotatedPair.publicKey.export({ format: 'jwk' }), kid: jwk.kid, alg: 'RS256', use: 'sig' };
const config = {
  teamName: 'synthetic-offline-team', audience: 'SYNTHETIC_AUDIENCE_ONLY',
  cfClientId: 'SYNTHETIC_SERVICE_CLIENT.access', jwks: { keys: [jwk] },
  gatewayKey: 'SYNTHETIC_GATEWAY_KEY_0000000000000000',
  internalToken: 'SYNTHETIC_INTERNAL_KEY_111111111111111', serviceTokenExpiresAt: NOW + 600000,
};
const claims = () => ({ iss: `https://${config.teamName}.cloudflareaccess.com`,
  common_name: config.cfClientId, aud: [config.audience], exp: NOW / 1000 + 60 });
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
function token(body = {}, head = {}, privateKey = pair.privateKey) {
  const h = encode({ alg: 'RS256', kid: jwk.kid, ...head });
  const p = encode({ ...claims(), ...body });
  return `${h}.${p}.${sign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey).toString('base64url')}`;
}
const checkOrder = ['presence', 'format', 'parse', 'algorithm', 'kid', 'keyImport',
  'issuer', 'clientId', 'audience', 'expiry', 'notBefore', 'signature'];
const verifier = jwtVerifier(config);
function rejected(value, reason, failedCheck, now = NOW, check = verifier) {
  const result = check.inspect(value, now);
  assert.equal(result.accepted, false);
  assert.equal(check(value, now), false);
  assert.equal(result.reason, reason);
  assert.equal(result.checks.signature, failedCheck === 'signature' ? 'FAIL' : 'NOT_REACHED');
  if (failedCheck) {
    assert.equal(result.checks[failedCheck], 'FAIL');
    for (const name of checkOrder.slice(checkOrder.indexOf(failedCheck) + 1)) {
      if (name === 'keyImport') continue; // Eager constructor work, not a later request check.
      assert.equal(result.checks[name], 'NOT_REACHED', `${name} must not be reported as executed`);
    }
  }
  assert.deepEqual(Object.keys(result).sort(), ['accepted', 'audClaimType', 'checks', 'exactAudienceMatch', 'expectedAudienceType', 'reason']);
  assert.deepEqual(Object.keys(result.checks).sort(), [...checkOrder].sort());
  for (const state of Object.values(result.checks)) assert.ok(['PASS', 'FAIL', 'NOT_REACHED', 'UNKNOWN'].includes(state));
  return result;
}

test('JWT valid synthetic RS256 token passes every required check; absent nbf is NOT_REACHED', () => {
  const result = verifier.inspect(token(), NOW);
  assert.equal(verifier(token(), NOW), true);
  assert.equal(result.accepted, true);
  assert.equal(result.reason, 'PASS');
  for (const name of checkOrder) assert.equal(result.checks[name], name === 'notBefore' ? 'NOT_REACHED' : 'PASS');
  assert.equal(verifier.inspect(token({ nbf: NOW / 1000 }), NOW).checks.notBefore, 'PASS');
});

test('JWT missing, non-string, oversized, and malformed segments reject before parsing', () => {
  for (const missing of [undefined, null, '']) rejected(missing, 'JWT_MISSING', 'presence');
  for (const malformed of [42, {}, [], 'abc', 'a.b', 'a.b.c.d', 'a..c', 'a.b.+', 'a.b.c=', 'a'.repeat(12001)]) {
    rejected(malformed, 'JWT_FORMAT_INVALID', 'format');
  }
});

test('JWT non-JSON header and payload are distinct parse failures', () => {
  const invalidJson = Buffer.from('{').toString('base64url');
  rejected(`${invalidJson}.${encode(claims())}.abc`, 'JWT_PARSE_FAILED', 'parse');
  rejected(`${encode({ alg: 'RS256', kid: jwk.kid })}.${invalidJson}.abc`, 'JWT_PARSE_FAILED', 'parse');
});

test('JWT parsed null objects fail closed with a safe exception code, not a fabricated signature result', () => {
  for (const value of [`${encode(null)}.${encode(claims())}.abc`, `${encode({ alg: 'RS256', kid: jwk.kid })}.${encode(null)}.abc`]) {
    const result = verifier.inspect(value, NOW);
    assert.equal(result.accepted, false);
    assert.equal(result.reason, 'JWT_CHECK_EXCEPTION');
    assert.equal(result.checks.parse, 'PASS');
    assert.equal(result.checks.signature, 'NOT_REACHED');
  }
});

test('JWT diagnostic projection copies only fixed enums and preserves UNKNOWN versus NOT_REACHED', () => {
  for (const state of ['UNKNOWN', 'NOT_REACHED']) {
    const baseline = emptyJwtDiagnostic(state);
    const projected = jwtDiagnostic({ ...baseline, token: 'SYNTHETIC_SECRET_CANARY',
      rawHeaders: ['Authorization', 'SYNTHETIC_SECRET_CANARY'], claims: { common_name: config.cfClientId },
      checks: { ...baseline.checks, injected: 'SYNTHETIC_SECRET_CANARY' } });
    assert.deepEqual(projected, baseline);
    assert.doesNotMatch(JSON.stringify(projected), /SYNTHETIC|rawHeaders|Authorization|common_name|injected/);
  }
  const baseline = emptyJwtDiagnostic();
  for (const changed of [{ ...baseline, accepted: true }, { ...baseline, reason: 'SYNTHETIC_SECRET_CANARY' },
    { ...baseline, checks: { ...baseline.checks, signature: 'SYNTHETIC_SECRET_CANARY' } }]) {
    assert.throws(() => jwtDiagnostic(changed), /^Error: INVALID_JWT_DIAGNOSTIC$/);
  }
});

test('JWT preserves RS256 and truthy crit rejection without running later conditions', () => {
  for (const head of [{ alg: 'none' }, { alg: 'HS256' }, { alg: 'rs256' }, { alg: null }, { crit: [] }, { crit: ['exp'] }, { crit: true }]) {
    rejected(token({}, head), 'JWT_ALGORITHM_REJECTED', 'algorithm');
  }
  // This is the existing rule (!head.crit), not a newly broadened JOSE policy.
  assert.equal(verifier(token({}, { crit: false }), NOW), true);
});

test('JWT unknown or differently typed kid is rejected and disallowed JWK types are filtered', () => {
  for (const kid of ['unknown-key', 1, null]) rejected(token({}, { kid }), 'JWT_KID_NOT_FOUND', 'kid');
  for (const key of [{ ...jwk, alg: 'HS256' }, { ...jwk, use: 'enc' }, { ...jwk, kty: 'EC' }]) {
    rejected(token(), 'JWT_KID_NOT_FOUND', 'kid', NOW, jwtVerifier({ ...config, jwks: { keys: [key] } }));
  }
});

test('JWT public key import failure throws only a safe code and a safe diagnostic', () => {
  let caught;
  try { jwtVerifier({ ...config, jwks: { keys: [{ kty: 'RSA', kid: 'invalid-synthetic-key', n: {}, e: 'AQAB' }] } }); }
  catch (error) { caught = error; }
  assert.ok(caught);
  assert.equal(caught.message, 'JWT_KEY_IMPORT_FAILED');
  assert.equal(caught.jwtDiagnostic.accepted, false);
  assert.equal(caught.jwtDiagnostic.reason, 'JWT_KEY_IMPORT_FAILED');
  assert.equal(caught.jwtDiagnostic.checks.keyImport, 'FAIL');
  assert.equal(caught.jwtDiagnostic.checks.signature, 'NOT_REACHED');
  assert.doesNotMatch(JSON.stringify(caught.jwtDiagnostic), /invalid-synthetic-key|AQAB/);
});

test('JWT exact issuer, strict AUD string or array membership and Client ID identity remain mandatory', () => {
  for (const iss of ['https://other.cloudflareaccess.com', `https://${config.teamName}.cloudflareaccess.com/`, null]) {
    rejected(token({ iss }), 'JWT_ISSUER_MISMATCH', 'issuer');
  }
  for (const common_name of ['SYNTHETIC_SERVICE_CLIENT', config.cfClientId.toLowerCase(), '00000000-0000-4000-8000-000000000000', 'synthetic-service-name', null]) {
    rejected(token({ common_name }), 'JWT_CLIENT_ID_MISMATCH', 'clientId');
  }
  for (const aud of ['different-audience', [], ['different-audience'], null, [42], [config.audience, 42]]) {
    rejected(token({ aud }), 'JWT_AUDIENCE_MISMATCH', 'audience');
  }
  assert.equal(verifier(token({ aud: ['another-synthetic-app', config.audience] }), NOW), true);
  assert.equal(verifier(token({ aud: config.audience }), NOW), true);
});

test('JWT expiration uses seconds against a millisecond clock, rejecting exact expiry and 1 ms later', () => {
  const exp = NOW / 1000;
  assert.equal(verifier(token({ exp }), NOW - 1), true);
  rejected(token({ exp }), 'JWT_EXPIRED', 'expiry', NOW);
  rejected(token({ exp }), 'JWT_EXPIRED', 'expiry', NOW + 1);
  rejected(token({ exp: exp - 1 }), 'JWT_EXPIRED', 'expiry', NOW);
  for (const value of ['9999999999', null, {}, true]) rejected(token({ exp: value }), 'JWT_FORMAT_INVALID', 'expiry');
});

test('JWT nbf uses seconds with inclusive validity at its exact millisecond boundary', () => {
  const nbf = NOW / 1000;
  rejected(token({ nbf }), 'JWT_NOT_YET_VALID', 'notBefore', NOW - 1);
  assert.equal(verifier(token({ nbf }), NOW), true);
  assert.equal(verifier(token({ nbf }), NOW + 1), true);
  // Millisecond nbf cannot accidentally be treated as seconds since epoch now.
  rejected(token({ nbf: NOW }), 'JWT_NOT_YET_VALID', 'notBefore');
  for (const value of ['1', null, {}, true]) rejected(token({ nbf: value }), 'JWT_FORMAT_INVALID', 'notBefore');
});

test('JWT altered signature is rejected only after signature verification is reached', () => {
  const segments = token().split('.');
  const bytes = Buffer.from(segments[2], 'base64url'); bytes[0] ^= 1;
  segments[2] = bytes.toString('base64url');
  rejected(segments.join('.'), 'JWT_SIGNATURE_INVALID', 'signature');
  rejected(token({}, {}, rotatedPair.privateKey), 'JWT_SIGNATURE_INVALID', 'signature');
});

test('JWT unexpected comparison exception rejects safely without a raw error or false signature FAIL', () => {
  const clock = { valueOf() { throw Error('SYNTHETIC_EXCEPTION_CANARY'); } };
  const result = verifier.inspect(token(), clock);
  assert.equal(result.accepted, false);
  assert.equal(result.reason, 'JWT_CHECK_EXCEPTION');
  assert.equal(result.checks.signature, 'NOT_REACHED');
  assert.equal(verifier(token(), clock), false);
  assert.doesNotMatch(JSON.stringify(result), /SYNTHETIC_EXCEPTION_CANARY|stack|Error/);
});

test('JWT rebuilt verifier uses new JWKS even when kid is reused and retains exact Client ID', () => {
  const rotated = jwtVerifier({ ...config, jwks: { keys: [rotatedJwk] } });
  const newToken = token({}, {}, rotatedPair.privateKey);
  rejected(newToken, 'JWT_SIGNATURE_INVALID', 'signature');
  assert.equal(rotated(newToken, NOW), true);
  rejected(token(), 'JWT_SIGNATURE_INVALID', 'signature', NOW, rotated);
  rejected(token({ common_name: 'other-synthetic-client.access' }, {}, rotatedPair.privateKey), 'JWT_CLIENT_ID_MISMATCH', 'clientId', NOW, rotated);
});

// Independent cryptographic implementation: WebCrypto verifies the signature;
// this comparison separately insists on the designated Service Token Client ID.
async function independentCheck(value, now) {
  try {
    const [h, p, s] = value.split('.');
    const header = JSON.parse(Buffer.from(h, 'base64url'));
    const body = JSON.parse(Buffer.from(p, 'base64url'));
    const key = await webcrypto.subtle.importKey('jwk', jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const validSignature = await webcrypto.subtle.verify('RSASSA-PKCS1-v1_5', key,
      Buffer.from(s, 'base64url'), Buffer.from(`${h}.${p}`));
    return Boolean(validSignature && header.alg === 'RS256' && !header.crit && header.kid === jwk.kid
      && body.iss === `https://${config.teamName}.cloudflareaccess.com`
      && (typeof body.aud === 'string' ? body.aud === config.audience
        : Array.isArray(body.aud) && body.aud.length > 0 && body.aud.every(item => typeof item === 'string') && body.aud.some(item => item === config.audience))
      && body.common_name === config.cfClientId && Number.isFinite(body.exp) && body.exp * 1000 > now
      && (!Object.hasOwn(body, 'nbf') || Number.isFinite(body.nbf) && body.nbf * 1000 <= now));
  } catch { return false; }
}

test('JWT independent WebCrypto check agrees on signature and separately enforces Service Token identity', async () => {
  const examples = [token(), token({ aud: config.audience }), token({ aud: [config.audience, 42] }), token({ common_name: 'another-client.access' }), token({ iss: 'other-issuer' }),
    token({ aud: ['other-aud'] }), token({ exp: NOW / 1000 }), token({ nbf: NOW / 1000 + 1 }),
    token({}, {}, rotatedPair.privateKey)];
  for (const value of examples) assert.equal(verifier(value, NOW), await independentCheck(value, NOW));
  assert.equal(await independentCheck(token({ common_name: 'another-client.access' }), NOW), false);
});

test('JWT synthetic configuration and safe result survive real JSON IPC without field shifts or types changing', async () => {
  const moduleUrl = new URL('../jwt-verifier.mjs', import.meta.url).href;
  const program = `import { jwtVerifier } from ${JSON.stringify(moduleUrl)};
    process.once('message', message => {
      try {
        const check = jwtVerifier(message.config);
        process.send({ diagnostic: check.inspect(message.token, message.now),
          stringsPreserved: ['teamName','audience','cfClientId'].every(k => typeof message.config[k] === 'string'),
          clockIsNumber: typeof message.now === 'number' }, () => process.disconnect());
      } catch { process.send({ failed: true }, () => process.disconnect()); }
    });`;
  const child = spawn(process.execPath, ['--input-type=module', '--eval', program],
    { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
  try {
    const output = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('SYNTHETIC_IPC_TIMEOUT')), 10000);
      child.once('message', value => { clearTimeout(timer); resolve(value); });
      child.once('error', () => { clearTimeout(timer); reject(Error('SYNTHETIC_IPC_START_FAILED')); });
      child.send({ config, token: token(), now: NOW });
    });
    assert.equal(output.stringsPreserved, true);
    assert.equal(output.clockIsNumber, true);
    assert.equal(output.diagnostic.accepted, true);
    assert.equal(output.diagnostic.reason, 'PASS');
    assert.doesNotMatch(JSON.stringify(output), /SYNTHETIC_SERVICE_CLIENT|SYNTHETIC_AUDIENCE|SYNTHETIC_GATEWAY_KEY/);
  } finally { child.kill(); }
});

async function gatewayFixture(t) {
  const forbiddenUpstream = http.createServer((_req, res) => { upstreamReads++; res.writeHead(500).end(); });
  let upstreamReads = 0;
  await new Promise(resolve => forbiddenUpstream.listen(0, '127.0.0.1', resolve));
  const gateway = createGateway(config, {
    origin: `http://127.0.0.1:${forbiddenUpstream.address().port}`, now: () => NOW, monotonic: () => 0,
  });
  await new Promise(resolve => gateway.server.listen(0, '127.0.0.1', resolve));
  t.after(() => { gateway.stop(); forbiddenUpstream.close(); });
  let sequence = 0;
  const request = (jwt, gatewayKey = config.gatewayKey) => new Promise((resolve, reject) => {
    const nonce = (++sequence).toString(16).padStart(32, '0'); gateway.armProbe(nonce);
    const headers = { Host: HOST, 'X-JC-Product-Key': gatewayKey, 'X-JC-Probe-Nonce': nonce };
    if (jwt !== undefined) headers['Cf-Access-Jwt-Assertion'] = jwt;
    const req = http.get({ host: '127.0.0.1', port: gateway.server.address().port,
      path: '/__jc_access_probe__', headers, agent: false }, res => {
      let body = ''; res.setEncoding('utf8'); res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body, snapshot: gateway.probeSnapshot() }));
    });
    req.once('error', () => reject(Error('SYNTHETIC_GATEWAY_REQUEST_FAILED')));
  });
  return { gateway, request, upstreamReads: () => upstreamReads };
}

test('JWT Gateway public rejection remains a generic 401 while private probe carries safe first reason', async t => {
  const fixture = await gatewayFixture(t);
  for (const [value, reason] of [[undefined, 'JWT_MISSING'], [token({ aud: ['wrong'] }), 'JWT_AUDIENCE_MISMATCH'],
    [token({ common_name: 'wrong-client.access' }), 'JWT_CLIENT_ID_MISMATCH']]) {
    const result = await fixture.request(value);
    assert.equal(result.status, 401);
    assert.equal(result.body, '{"error":"UNAUTHORIZED"}');
    assert.equal(result.snapshot.jwtVerification, 'FAIL');
    assert.equal(result.snapshot.gatewayKeyVerification, 'PASS');
    assert.equal(result.snapshot.jwtDiagnostic.reason, reason);
    assert.doesNotMatch(result.body, /JWT_|SYNTHETIC|common_name|aud/);
  }
  const keyFailure = await fixture.request(token(), 'SYNTHETIC_WRONG_GATEWAY_KEY');
  assert.equal(keyFailure.status, 401);
  assert.equal(keyFailure.snapshot.gatewayKeyVerification, 'FAIL');
  assert.equal(keyFailure.snapshot.jwtVerification, 'NOT_REACHED');
  assert.deepEqual(keyFailure.snapshot.jwtDiagnostic, emptyJwtDiagnostic());
  assert.equal(fixture.upstreamReads(), 0);
});

test('JWT Gateway access update rebuilds verifier with rotated JWKS without changing configured identity', async t => {
  const fixture = await gatewayFixture(t);
  assert.equal((await fixture.request(token())).status, 400);
  fixture.gateway.updateAccess({ jwks: { keys: [rotatedJwk] }, serviceTokenExpiresAt: NOW + 600000,
    cfClientId: 'ATTEMPTED_SYNTHETIC_IDENTITY_OVERRIDE' });
  const old = await fixture.request(token());
  assert.equal(old.status, 401); assert.equal(old.snapshot.jwtDiagnostic.reason, 'JWT_SIGNATURE_INVALID');
  const current = await fixture.request(token({}, {}, rotatedPair.privateKey));
  assert.equal(current.status, 400); assert.equal(current.snapshot.jwtDiagnostic.reason, 'PASS');
  const wrongIdentity = await fixture.request(token({ common_name: 'ATTEMPTED_SYNTHETIC_IDENTITY_OVERRIDE' }, {}, rotatedPair.privateKey));
  assert.equal(wrongIdentity.status, 401); assert.equal(wrongIdentity.snapshot.jwtDiagnostic.reason, 'JWT_CLIENT_ID_MISMATCH');
  assert.equal(fixture.upstreamReads(), 0);
});
