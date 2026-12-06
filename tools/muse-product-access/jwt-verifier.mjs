import { createPublicKey, verify } from 'node:crypto';
import { emptyJwtDiagnostic, jwtDiagnostic } from './jwt-diagnostics.mjs';

// RFC 7519 audience compatibility: exact string or member of a nonempty string array.
// All other predicates and short-circuit order remain unchanged; public result is boolean.
export function jwtVerifier({ teamName, audience, cfClientId, jwks }) {
  if (!/^[a-z0-9-]+$/.test(teamName) || typeof audience !== 'string' || !audience || !cfClientId || !Array.isArray(jwks?.keys) || !jwks.keys.length) throw Error('INVALID_ACCESS_CONFIG');
  let keys, importedCount = 0;
  try {
    keys = new Map(jwks.keys.filter(k => k.kty === 'RSA' && (!k.alg || k.alg === 'RS256') && (!k.use || k.use === 'sig'))
      .map(k => { const key = createPublicKey({ key: k, format: 'jwk' }); importedCount++; return [k.kid, key]; }));
  } catch {
    const detail = emptyJwtDiagnostic();
    detail.reason = 'JWT_KEY_IMPORT_FAILED'; detail.checks.keyImport = 'FAIL';
    const error = Error('JWT_KEY_IMPORT_FAILED'); error.jwtDiagnostic = jwtDiagnostic(detail);
    throw error; // Construction/refresh still fails closed, never skips a bad key.
  }
  const inspect = (token, now) => {
    const result = emptyJwtDiagnostic();
    result.expectedAudienceType = 'STRING';
    // A filtered-only set never executed an import; do not label it PASS.
    result.checks.keyImport = importedCount ? 'PASS' : 'NOT_REACHED';
    let active;
    const check = (name, value, reason) => {
      active = name;
      result.checks[name] = value ? 'PASS' : 'FAIL';
      if (!value) result.reason = reason;
      return value;
    };
    const done = () => jwtDiagnostic(result);
    try {
      if (!check('presence', token !== undefined && token !== null && token !== '', 'JWT_MISSING')) return done();
      if (!check('format', typeof token === 'string' && token.length <= 12000 && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(token), 'JWT_FORMAT_INVALID')) return done();
      const [h, p, s] = token.split('.');
      let head, body;
      active = 'parse';
      try { head = JSON.parse(Buffer.from(h, 'base64url')); body = JSON.parse(Buffer.from(p, 'base64url')); }
      catch { check('parse', false, 'JWT_PARSE_FAILED'); return done(); }
      check('parse', true);
      active = 'kid';
      const key = keys.get(head.kid);
      if (!check('algorithm', head.alg === 'RS256' && !head.crit, 'JWT_ALGORITHM_REJECTED')) return done();
      if (!check('kid', Boolean(key), 'JWT_KID_NOT_FOUND')) return done();
      active = 'issuer';
      if (!check('issuer', body.iss === `https://${teamName}.cloudflareaccess.com`, 'JWT_ISSUER_MISMATCH')) return done();
      if (!check('clientId', body.common_name === cfClientId, 'JWT_CLIENT_ID_MISMATCH')) return done();
      active = 'audience';
      result.audClaimType = typeof body.aud === 'string' ? 'STRING' : Array.isArray(body.aud) ? 'ARRAY' : 'OTHER';
      result.exactAudienceMatch = typeof body.aud === 'string' ? body.aud === audience
        : Array.isArray(body.aud) && body.aud.length > 0 && body.aud.every(item => typeof item === 'string')
          && body.aud.some(item => item === audience);
      if (!check('audience', result.exactAudienceMatch, 'JWT_AUDIENCE_MISMATCH')) return done();
      active = 'expiry';
      if (!check('expiry', Number.isFinite(body.exp) && body.exp * 1000 > now,
        Number.isFinite(body.exp) ? 'JWT_EXPIRED' : 'JWT_FORMAT_INVALID')) return done();
      // An absent optional nbf has no comparison; do not report that comparison as PASS.
      if (Object.hasOwn(body, 'nbf')) {
        active = 'notBefore';
        if (!check('notBefore', Number.isFinite(body.nbf) && body.nbf * 1000 <= now,
          Number.isFinite(body.nbf) ? 'JWT_NOT_YET_VALID' : 'JWT_FORMAT_INVALID')) return done();
      }
      active = 'signature';
      if (!check('signature', verify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url')), 'JWT_SIGNATURE_INVALID')) return done();
      result.accepted = true; result.reason = 'PASS'; return done();
    } catch {
      if (active) result.checks[active] = 'FAIL';
      result.reason = 'JWT_CHECK_EXCEPTION'; return done();
    }
  };
  const verifier = (token, now) => inspect(token, now).accepted;
  verifier.inspect = inspect;
  return verifier;
}
