import { HOST, checkSecrets, sameSecret } from './gateway.mjs';

export function validateConfig(c) {
  checkSecrets(c);
  for (const key of ['accountId', 'zoneId']) if (!/^[a-f0-9]{32}$/.test(c[key])) throw Error('INVALID_CLOUD_CONFIG');
  for (const key of ['appId', 'tunnelId', 'serviceTokenId']) if (!/^[a-f0-9-]{36}$/.test(c[key])) throw Error('INVALID_CLOUD_CONFIG');
  if (!/^[a-z0-9-]+$/.test(c.teamName) || !/^[a-f0-9]{64}$/.test(c.audience)) throw Error('INVALID_CLOUD_CONFIG');
  if (!['fixture', 'production'].includes(c.mode) || c.approval !== (c.mode === 'fixture' ? 'APPROVED_SYNTHETIC_EXTERNAL_CONNECTION' : 'APPROVED_FIRST_EXTERNAL_CONNECTION')) throw Error('EXTERNAL_APPROVAL_REQUIRED');
  if (!['', 'Authorization'].includes(c.serviceTokenHeader ?? '')) throw Error('INVALID_SERVICE_TOKEN_HEADER');
  if (c.tunnelCredentials?.TunnelID !== c.tunnelId || c.tunnelCredentials?.AccountTag !== c.accountId
    || !/^[A-Za-z0-9+/]{40,}={0,2}$/.test(c.tunnelCredentials?.TunnelSecret ?? '')) throw Error('INVALID_TUNNEL_CREDENTIALS');
  for (const key of ['cfApiToken', 'cfClientId', 'cfClientSecret']) {
    if (typeof c[key] !== 'string' || !/^[\x21-\x7e]{16,256}$/.test(c[key])) throw Error('INVALID_CREDENTIALS');
  }
  const secrets = [c.gatewayKey, c.internalToken, c.cfApiToken, c.cfClientId, c.cfClientSecret, c.tunnelCredentials.TunnelSecret];
  if (secrets.some((s, i) => secrets.slice(i + 1).some(t => sameSecret(s, t)))) throw Error('SEPARATE_CREDENTIALS_REQUIRED');
}

export function tunnelConfig(c, credentialsFile) {
  return { tunnel: c.tunnelId, 'credentials-file': credentialsFile, 'no-autoupdate': true,
    ingress: [ { hostname: HOST, service: 'http://127.0.0.1:3851', originRequest: {
      access: { required: true, teamName: c.teamName, audTag: [c.audience] }, connectTimeout: '2s',
    } }, { service: 'http_status:404' } ] };
}

export async function boundedJson(url, options = {}) {
  const { requireProductPolicy, ...fetchOptions } = options;
  const response = await fetch(url, { ...fetchOptions, redirect: 'error', signal: AbortSignal.timeout(8000) });
  if (requireProductPolicy && response.headers.get('X-JC-Product-Policy') !== requireProductPolicy) throw Error('PRODUCT_POLICY_REQUIRED');
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw Error('PREFLIGHT_HTTP_FAILED');
  const chunks = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw Error('PREFLIGHT_RESPONSE_LIMIT');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

export function validateCloudState(c, { apps, app, policies, dns, tunnel, connections, serviceToken }, { running = false, now = Date.now() } = {}) {
  if (app.type !== 'self_hosted' || app.domain !== HOST || app.aud !== c.audience
    || (app.read_service_tokens_from_header ?? '') !== (c.serviceTokenHeader ?? '')
    || app.options_preflight_bypass || app.service_auth_401_redirect !== true || app.allow_authenticate_via_warp
    || (app.destinations?.length && (app.destinations.length !== 1 || app.destinations[0].uri !== HOST))) throw Error('UNSAFE_ACCESS_APP');
  // A more-specific path app can override Access policy. Reject all overlapping apps.
  for (const other of apps) {
    if (other.id === c.appId) continue;
    const domains = [other.domain, ...(other.destinations ?? []).map(d => d.uri)].filter(Boolean);
    if (domains.some(d => d === HOST || d.startsWith(`${HOST}/`) || d === '*.ntfunneldesign.com' || d.startsWith('*.ntfunneldesign.com/'))) throw Error('OVERLAPPING_ACCESS_APP');
  }
  if (policies.length !== 1 || policies[0].decision !== 'non_identity' || policies[0].include?.length !== 1
    || Object.keys(policies[0].include[0]).join() !== 'service_token'
    || policies[0].include[0].service_token.token_id !== c.serviceTokenId
    || (policies[0].exclude?.length ?? 0) !== 0 || (policies[0].require?.length ?? 0) !== 0) throw Error('UNSAFE_SERVICE_AUTH_POLICY');
  if (dns.length !== 1 || dns[0].name !== HOST || dns[0].type !== 'CNAME' || !dns[0].proxied
    || dns[0].content !== `${c.tunnelId}.cfargotunnel.com`) throw Error('DNS_CONFLICT');
  // Prefer the current field. Only an absent field may use the legacy boolean;
  // any present legacy value must also confirm local management without coercion.
  const localTunnel = Object.hasOwn(tunnel, 'config_src')
    ? tunnel.config_src === 'local' && (!Object.hasOwn(tunnel, 'remote_config') || tunnel.remote_config === false)
    : Object.hasOwn(tunnel, 'remote_config') && tunnel.remote_config === false;
  if (tunnel.id !== c.tunnelId || tunnel.name !== 'jc-muse-products' || !localTunnel || tunnel.deleted_at
    || (!running && connections.length !== 0)) throw Error('TUNNEL_NOT_DEDICATED_OR_ALREADY_CONNECTED');
  if (serviceToken.id !== c.serviceTokenId || serviceToken.client_id !== c.cfClientId
    || serviceToken.enabled === false
    || !(Date.parse(serviceToken.expires_at) > now)) throw Error('INVALID_SERVICE_TOKEN');
}

export function serviceHeaders(c, valid = true) {
  const clientId = valid ? c.cfClientId : 'invalid';
  const clientSecret = valid ? c.cfClientSecret : 'invalid';
  return c.serviceTokenHeader === 'Authorization'
    ? { Authorization: JSON.stringify({ 'cf-access-client-id': clientId, 'cf-access-client-secret': clientSecret }) }
    : { 'CF-Access-Client-Id': clientId, 'CF-Access-Client-Secret': clientSecret };
}

// Called only after validateCloudState has checked the specified tunnel identity,
// local management and all Access/DNS/Token restrictions. A retained client record
// alone is not proof of an active connection; the public auth probe still follows.
export function tunnelConnected(tunnel, clients) {
  const uuid = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
  return tunnel.status === 'healthy' && Array.isArray(clients) && clients.some(client =>
    uuid(client.id) && Array.isArray(client.conns) && client.conns.some(conn =>
      uuid(conn.id) && conn.client_id === client.id && conn.is_pending_reconnect === false));
}

export async function preflight(c, options = {}) {
  validateConfig(c);
  const api = async (path, list = false) => {
    const result = await boundedJson(`https://api.cloudflare.com/client/v4${path}`, { headers: { Authorization: `Bearer ${c.cfApiToken}` } });
    if (!result.success || (list && (!Array.isArray(result.result) || (result.result_info?.total_pages ?? 1) > 1))) throw Error('CLOUD_READ_FAILED_OR_PAGINATED');
    return result.result;
  };
  const account = `/accounts/${c.accountId}`;
  const [apps, app, policies, dns, tunnel, connections, serviceToken, jwks] = await Promise.all([
    api(`${account}/access/apps?per_page=100`, true), api(`${account}/access/apps/${c.appId}`),
    api(`${account}/access/apps/${c.appId}/policies?per_page=100`, true),
    api(`/zones/${c.zoneId}/dns_records?name=${HOST}&per_page=100`, true),
    api(`${account}/cfd_tunnel/${c.tunnelId}`), api(`${account}/cfd_tunnel/${c.tunnelId}/connections`, true),
    api(`${account}/access/service_tokens/${c.serviceTokenId}`),
    boundedJson(`https://${c.teamName}.cloudflareaccess.com/cdn-cgi/access/certs`),
  ]);
  validateCloudState(c, { apps, app, policies, dns, tunnel, connections, serviceToken }, options);
  return { jwks, serviceTokenExpiresAt: Date.parse(serviceToken.expires_at), tunnelConnected:tunnelConnected(tunnel,connections) };
}
