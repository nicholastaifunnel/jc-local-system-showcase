import { ORIGIN, parseTarget, projectResponse } from './gateway.mjs';
import { boundedJson } from './cloudflare.mjs';
import { MUSE_POLICY, POLICY_REQUEST_HEADER } from '../../lib/muse-product-policy.mjs';

// Called only after validating the Guardian's DPAPI/ACL-protected configuration.
// Neither the mode nor the upstream address comes from an HTTP request.
export async function preflightProductOrigin(config) {
  if (config.mode === 'fixture') return;
  if (config.mode !== 'production') throw Error('INVALID_MODE');
  const route = parseTarget('/api/bot/v1/products?limit=1');
  const url = `${ORIGIN}${route.target}`;
  // No health endpoint: it can initialise the database. Do not send a credential
  // until this fixed local endpoint has proved that anonymous access is denied.
  const anonymous = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(3000) });
  await anonymous.body?.cancel();
  if (anonymous.status !== 401) throw Error('PRODUCT_AUTH_REQUIRED');
  const product = await boundedJson(url, { requireProductPolicy: MUSE_POLICY,
    headers: { Authorization: `Bearer ${config.internalToken}`, [POLICY_REQUEST_HEADER]: MUSE_POLICY } });
  projectResponse(product, route); // Validate only; never log product content.
}
