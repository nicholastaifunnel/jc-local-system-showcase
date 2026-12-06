export const JWT_CHECKS = Object.freeze(['presence', 'format', 'parse', 'algorithm', 'kid', 'keyImport',
  'issuer', 'clientId', 'audience', 'expiry', 'notBefore', 'signature']);
export const JWT_REASONS = Object.freeze(['JWT_MISSING', 'JWT_FORMAT_INVALID', 'JWT_PARSE_FAILED',
  'JWT_ALGORITHM_REJECTED', 'JWT_KID_NOT_FOUND', 'JWT_KEY_IMPORT_FAILED', 'JWT_ISSUER_MISMATCH',
  'JWT_AUDIENCE_MISMATCH', 'JWT_CLIENT_ID_MISMATCH', 'JWT_EXPIRED', 'JWT_NOT_YET_VALID',
  'JWT_SIGNATURE_INVALID', 'JWT_CHECK_EXCEPTION']);
const states = new Set(['PASS', 'FAIL', 'NOT_REACHED', 'UNKNOWN']);
const reasons = new Set(['PASS', 'NOT_REACHED', 'UNKNOWN', ...JWT_REASONS]);
const audienceTypes = new Set(['STRING', 'ARRAY', 'OTHER', 'NOT_REACHED', 'UNKNOWN']);

export function emptyJwtDiagnostic(state = 'NOT_REACHED') {
  if (!['NOT_REACHED', 'UNKNOWN'].includes(state)) throw Error('INVALID_JWT_DIAGNOSTIC');
  return { accepted: false, reason: state, checks: Object.fromEntries(JWT_CHECKS.map(name => [name, state])),
    audClaimType: state, expectedAudienceType: state, exactAudienceMatch: state };
}

// No claim values, header values, key material, token fragments or exception text.
export function jwtDiagnostic(value) {
  if (typeof value?.accepted !== 'boolean' || !reasons.has(value.reason)
      || value.accepted !== (value.reason === 'PASS') || !value.checks) throw Error('INVALID_JWT_DIAGNOSTIC');
  const checks = {};
  for (const name of JWT_CHECKS) {
    if (!states.has(value.checks[name])) throw Error('INVALID_JWT_DIAGNOSTIC');
    checks[name] = value.checks[name];
  }
  // Absent fields in old evidence stay UNKNOWN, never inferred from the old reason.
  const audClaimType = value.audClaimType === undefined ? 'UNKNOWN' : value.audClaimType;
  const expectedAudienceType = value.expectedAudienceType === undefined ? 'UNKNOWN' : value.expectedAudienceType;
  const exactAudienceMatch = value.exactAudienceMatch === undefined ? 'UNKNOWN' : value.exactAudienceMatch;
  if (!audienceTypes.has(audClaimType) || !audienceTypes.has(expectedAudienceType)
      || !(typeof exactAudienceMatch === 'boolean' || ['NOT_REACHED', 'UNKNOWN'].includes(exactAudienceMatch))) throw Error('INVALID_JWT_DIAGNOSTIC');
  return { accepted: value.accepted, reason: value.reason, checks, audClaimType, expectedAudienceType, exactAudienceMatch };
}
