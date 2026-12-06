import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codes, diagnostic } from '../diagnostics.mjs';
test('diagnostics accept only explicit per-stage codes, never arbitrary uppercase or raw data', () => {
  for (const [stage, allowed] of Object.entries(codes)) {
    for (const code of allowed) assert.equal(diagnostic(stage, Error(code)), `${stage}:${code}`);
    for (const secret of ['SYNTHETIC_SECRET_CANARY', 'Authorization: Bearer synthetic', '{"cfClientSecret":"synthetic"}', '\nUNSAFE_ACCESS_APP', 'HTTP body: synthetic product']) {
      assert.equal(diagnostic(stage, Error(secret)), `${stage}:${allowed[0]}`);
    }
  }
  assert.equal(diagnostic('toString', Error('SYNTHETIC_SECRET_CANARY')), 'SESSION_RUNTIME:SESSION_RUNTIME_FAILED');
  assert.equal(diagnostic('AUTH_PROBE', Error('INVALID_CREDENTIALS')), 'AUTH_PROBE:AUTH_PROBE_REQUEST_FAILED');
});
