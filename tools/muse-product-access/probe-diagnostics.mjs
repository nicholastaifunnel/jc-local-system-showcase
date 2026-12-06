import { diagnostic } from './diagnostics.mjs';
import { emptyJwtDiagnostic, jwtDiagnostic } from './jwt-diagnostics.mjs';
const verification = new Set(['PASS', 'FAIL', 'NOT_REACHED']);
const utc = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
// Copy only finite enums/numbers; callers must never serialize raw HTTP/IPC data.
export function probeRecord(value) {
  if (!Number.isSafeInteger(value.attempt) || value.attempt < 0
      || !(value.httpStatus === null || Number.isInteger(value.httpStatus) && value.httpStatus >= 100 && value.httpStatus <= 599)
      || !['YES','NO'].includes(value.tunnelConnected)
      || !['READY','NOT_READY'].includes(value.gatewayListener)
      || !['YES','NO'].includes(value.requestReachedGateway)
      || !verification.has(value.jwtVerification) || !verification.has(value.gatewayKeyVerification)) throw Error('INVALID_PROBE_DIAGNOSTIC');
  const evidence = {};
  if (value.sessionId !== undefined) {
    if (typeof value.sessionId !== 'string' || !/^[a-f0-9-]{36}$/.test(value.sessionId)) throw Error('INVALID_PROBE_DIAGNOSTIC');
    evidence.sessionId = value.sessionId;
  }
  if (value.probeStartedUtc !== undefined) {
    const pending = value.probeCompletedUtc === null && value.probeDurationMs === null;
    if (!utc(value.probeStartedUtc) || (!pending && (!utc(value.probeCompletedUtc) || !Number.isFinite(value.probeDurationMs) || value.probeDurationMs < 0))) throw Error('INVALID_PROBE_DIAGNOSTIC');
    Object.assign(evidence,{probeStartedUtc:value.probeStartedUtc,probeCompletedUtc:value.probeCompletedUtc,probeDurationMs:value.probeDurationMs});
  }
  if (value.snapshotSequence !== undefined) {
    if (!Number.isSafeInteger(value.snapshotSequence) || value.snapshotSequence <= 0 || typeof value.snapshotApplied !== 'boolean') throw Error('INVALID_PROBE_DIAGNOSTIC');
    Object.assign(evidence,{snapshotSequence:value.snapshotSequence,snapshotApplied:value.snapshotApplied});
  }
  if (value.jwtDiagnostic) {
    const signature = jwtDiagnostic(value.jwtDiagnostic).checks.signature;
    evidence.signatureCheckReached = ['PASS','FAIL'].includes(signature)?'YES':signature==='NOT_REACHED'?'NO':'UNKNOWN';
  }
  return { attempt:value.attempt, httpStatus:value.httpStatus, tunnelConnected:value.tunnelConnected,
    gatewayListener:value.gatewayListener, requestReachedGateway:value.requestReachedGateway,
    jwtVerification:value.jwtVerification, gatewayKeyVerification:value.gatewayKeyVerification,
    ...evidence, ...(value.jwtDiagnostic ? { jwtDiagnostic:jwtDiagnostic(value.jwtDiagnostic) } : {}),
    ...(value.failureStage ? { safeFailure:diagnostic(value.failureStage, Error(value.failureCode)) } : {}) };
}
export const emptyProbe = (attempt = 0) => ({ attempt, httpStatus:null, tunnelConnected:'NO', gatewayListener:'NOT_READY',
  requestReachedGateway:'NO', jwtVerification:'NOT_REACHED', gatewayKeyVerification:'NOT_REACHED' });

// No connection or authentication decision is based on this observer.
// A per-attempt, memory-only nonce correlates the supervisor's forbidden-path GET.
export function createProbeObserver({ now = () => performance.now() } = {}) {
  let armed = null, expires = 0, seen = null;
  return {
    arm(nonce) {
      if (typeof nonce !== 'string' || !/^[a-f0-9]{32}$/.test(nonce)) throw Error('INVALID_PROBE_DIAGNOSTIC');
      armed=nonce; expires=now()+10000; seen=null;
    },
    matches(req) { return armed !== null && now() <= expires && req.method === 'GET' && req.url === '/__jc_access_probe__'
      && req.headers['x-jc-probe-nonce'] === armed; },
    record(result) {
      if (seen) return;
      seen={requestReachedGateway:'YES', jwtVerification:verification.has(result.jwtVerification)?result.jwtVerification:'NOT_REACHED',
        gatewayKeyVerification:verification.has(result.gatewayKeyVerification)?result.gatewayKeyVerification:'NOT_REACHED',
        jwtDiagnostic:result.jwtDiagnostic ? jwtDiagnostic(result.jwtDiagnostic)
          : emptyJwtDiagnostic(result.jwtVerification === 'FAIL' || result.jwtVerification === 'PASS' ? 'UNKNOWN' : 'NOT_REACHED')};
    },
    snapshot() { return seen ? {...seen,jwtDiagnostic:jwtDiagnostic(seen.jwtDiagnostic)} : {requestReachedGateway:'NO',jwtVerification:'NOT_REACHED',gatewayKeyVerification:'NOT_REACHED',jwtDiagnostic:emptyJwtDiagnostic()}; },
  };
}
