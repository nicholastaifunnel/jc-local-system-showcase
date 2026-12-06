import { test } from 'node:test';
import assert from 'node:assert/strict';
import { preflightProductOrigin } from '../product-preflight.mjs';
import { MUSE_POLICY, POLICY_REQUEST_HEADER } from '../../../lib/muse-product-policy.mjs';

const url = 'http://127.0.0.1:3847/api/bot/v1/products?limit=1';
const config = { mode: 'production', internalToken: 'SYNTHETIC_INTERNAL_ONLY' };
const empty = { items: [], pagination: { limit: 1, offset: 0, total: 0, hasMore: false } };

test('fixture skips all production reads; absent/unrecognised modes fail closed', async t => {
  t.mock.method(globalThis, 'fetch', () => { assert.fail('Unexpected product read'); });
  await preflightProductOrigin({ mode: 'fixture' });
  for (const mode of [undefined, '', 'Fixture', 'unknown']) {
    await assert.rejects(preflightProductOrigin({ mode }), /INVALID_MODE/);
  }
});

test('production rejects offline origin and never sends its credential', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    calls.push({ target, options });
    throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
  });
  await assert.rejects(preflightProductOrigin(config), { cause: { code: 'ECONNREFUSED' } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].target, url);
  assert.equal(calls[0].options.headers, undefined);
});

test('production requires anonymous 401 before authenticated fixed-origin policy check', async t => {
  for (const status of [200, 302, 403, 404, 500]) {
    const fetch = t.mock.method(globalThis, 'fetch', async (target, options) => {
      assert.equal(target, url); assert.equal(options.headers, undefined);
      assert.equal(options.redirect, 'error'); assert.ok(options.signal instanceof AbortSignal);
      return new Response(null, { status });
    });
    await assert.rejects(preflightProductOrigin(config), /PRODUCT_AUTH_REQUIRED/);
    assert.equal(fetch.mock.callCount(), 1);
    fetch.mock.restore();
  }
});

test('production rejects missing/wrong v2 acknowledgement, invalid schema and stale products', async t => {
  for (const failure of ['missing', 'wrong', 'schema', 'stale']) {
    let count = 0;
    const fetch = t.mock.method(globalThis, 'fetch', async (target, options) => {
      assert.equal(target, url); count++;
      if (count === 1) return new Response(null, { status: 401 });
      assert.deepEqual(options.headers, { Authorization: `Bearer ${config.internalToken}`, [POLICY_REQUEST_HEADER]: MUSE_POLICY });
      assert.equal(options.redirect, 'error'); assert.ok(options.signal instanceof AbortSignal);
      const body = failure === 'schema' ? {} : failure === 'stale'
        ? { ...empty, items: [{ productId: 1, access: { policy: MUSE_POLICY, sourceUploadedAt: '2000-01-01T00:00:00.000Z' } }] } : empty;
      return Response.json(body, { headers: failure === 'missing' ? {} : { [POLICY_REQUEST_HEADER]: failure === 'wrong' ? 'all-products' : MUSE_POLICY } });
    });
    await assert.rejects(preflightProductOrigin(config));
    assert.equal(count, 2); fetch.mock.restore();
  }
});

test('production with anonymous 401 and valid v2 response passes exactly two bounded checks', async t => {
  let count = 0;
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    assert.equal(target, url); assert.equal(options.redirect, 'error'); count++;
    if (count === 1) { assert.equal(options.headers, undefined); return new Response(null, { status: 401 }); }
    assert.equal(options.headers[POLICY_REQUEST_HEADER], MUSE_POLICY);
    return Response.json(empty, { headers: { [POLICY_REQUEST_HEADER]: MUSE_POLICY } });
  });
  await preflightProductOrigin(config);
  assert.equal(count, 2);
});
