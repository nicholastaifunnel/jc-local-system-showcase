// Test-only Node preload. The real Guardian/session/worker run unchanged; no
// Cloudflare request or cloudflared process is allowed by this harness.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import childProcess from 'node:child_process';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { HOST } from '../gateway.mjs';

const context = JSON.parse(fs.readFileSync(process.env.JC_MUSE_TEST_CONTEXT, 'utf8'));
assert.equal(context.testOnly, 'SYNTHETIC_OFFLINE_STARTUP');
const { config: c, scenario, audit } = context;
const record = event => fs.appendFileSync(audit, `${event}\n`);
let testGateway;
let tunnelSpawned=false, connectionReads=0, certReads=0;
if (scenario === 'supervisor-exit') process.exit(1);
globalThis.fetch = async (target, options = {}) => {
  const url = new URL(target);
  if (url.origin === 'http://127.0.0.1:3847') {
    assert.equal(c.mode, 'production', 'Fixture must never contact 3847');
    assert.equal(url.pathname + url.search, '/api/bot/v1/products?limit=1');
    record(options.headers?.Authorization ? 'product-auth' : 'product-anonymous');
    if (scenario === 'offline') throw Error('SYNTHETIC_CONNECTION_REFUSED');
    assert.equal(scenario, 'legacy');
    if (!options.headers?.Authorization) return new Response(null, { status: 401 });
    assert.equal(options.headers.Authorization, `Bearer ${c.internalToken}`);
    return Response.json({ items: [], pagination: { limit: 1, offset: 0, total: 0, hasMore: false } });
  }
  if (url.origin === `https://${HOST}`) {
    assert.equal(c.mode, 'fixture');
    assert.equal(url.pathname, '/__jc_access_probe__');
    record('mock-edge-probe');
    if (scenario === 'probe-request') throw Error('SYNTHETIC_SECRET_CANARY Authorization: Bearer do-not-log');
    if (scenario === 'gateway-exit') { testGateway.kill(); await new Promise(resolve => setTimeout(resolve, 300)); }
    if (scenario === 'tunnel-exit') await new Promise(resolve => setTimeout(resolve, 300));
    if (scenario === 'probe-layered') return new Response(null, { status: 530 });
    const h = options.headers;
    const valid = h['CF-Access-Client-Id'] === c.cfClientId && h['CF-Access-Client-Secret'] === c.cfClientSecret;
    if (scenario === 'probe-negative' && !valid) return new Response(null, { status: 200 });
    if (scenario === 'probe-missing-key' && valid) return new Response(null, { status: 400 });
    if (scenario === 'valid-denied') return new Response(null,{status:403});
    if (!valid) return new Response(null,{status:401});
    // Simulate Access forwarding into the real isolated fixture Gateway, so a
    // fabricated edge 400 cannot masquerade as successful JWT/Key verification.
    return new Promise((resolve,reject)=>{
      const headers={Host:HOST,'Cf-Access-Jwt-Assertion':scenario==='jwt-failed'?'invalid':context.testJwt};
      if(h['X-JC-Product-Key'])headers['X-JC-Product-Key']=scenario==='key-failed'?'wrong':h['X-JC-Product-Key'];
      if(h['X-JC-Probe-Nonce'])headers['X-JC-Probe-Nonce']=h['X-JC-Probe-Nonce'];
      const request=http.get({hostname:'127.0.0.1',port:3851,path:url.pathname,headers,agent:false},response=>{
        response.resume(); response.on('end',()=>resolve(new Response(null,{status:response.statusCode})));
      });
      request.on('error',reject);request.setTimeout(1000,()=>request.destroy(Error('SYNTHETIC_TIMEOUT')));
    });
  }
  if (url.href === `https://${c.teamName}.cloudflareaccess.com/cdn-cgi/access/certs`) {
    certReads++;
    return Response.json(scenario === 'jwt-key-import' || (scenario === 'jwt-key-refresh' && certReads > 1)
      ? {keys:[{kty:'RSA',kid:'synthetic-bad-key',n:false,e:'AQAB'}]} : c.jwks);
  }
  assert.equal(url.origin, 'https://api.cloudflare.com', 'Unexpected external request blocked');
  assert.equal(options.headers.Authorization, `Bearer ${c.cfApiToken}`);
  record('mock-cloud-read');
  if (scenario === 'cloud-unknown') throw Error('SYNTHETIC_SECRET_CANARY Authorization: Bearer do-not-log');
  const account = `/client/v4/accounts/${c.accountId}`;
  const responses = {
    [`${account}/access/apps`]: [],
    [`${account}/access/apps/${c.appId}`]: { id: c.appId, type: 'self_hosted', domain: HOST, aud: c.audience, service_auth_401_redirect: true },
    [`${account}/access/apps/${c.appId}/policies`]: [{ decision: 'non_identity', include: [{ service_token: { token_id: c.serviceTokenId } }] }],
    [`/client/v4/zones/${c.zoneId}/dns_records`]: [{ name: HOST, type: 'CNAME', proxied: true, content: `${c.tunnelId}.cfargotunnel.com` }],
    [`${account}/cfd_tunnel/${c.tunnelId}`]: { id: c.tunnelId, name: 'jc-muse-products', config_src: 'local' },
    [`${account}/cfd_tunnel/${c.tunnelId}/connections`]: [],
    [`${account}/access/service_tokens/${c.serviceTokenId}`]: { id: c.serviceTokenId, client_id: c.cfClientId, expires_at: new Date(Date.now() + 3600000).toISOString() },
  };
  assert.ok(Object.hasOwn(responses, url.pathname), 'Unexpected Cloudflare endpoint blocked');
  if (tunnelSpawned && url.pathname===`${account}/cfd_tunnel/${c.tunnelId}/connections`) {
    connectionReads++;
    const connected=scenario!=='tunnel-never' && (scenario!=='tunnel-delayed'||connectionReads>=4);
    record(connected?'mock-tunnel-connected':'mock-tunnel-pending');
    if(connected)responses[url.pathname]=[{id:c.tunnelId,conns:[{id:c.appId,client_id:c.tunnelId,is_pending_reconnect:false}]}];
  }
  if(tunnelSpawned && url.pathname===`${account}/cfd_tunnel/${c.tunnelId}`)responses[url.pathname].status='healthy';
  if (scenario === 'cloud-policy' && url.pathname === `${account}/access/apps/${c.appId}`) responses[url.pathname].service_auth_401_redirect = false;
  return Response.json({ success: true, result: responses[url.pathname] });
};

const realSpawn = childProcess.spawn;
const realFork = childProcess.fork;
childProcess.fork = (file, args, options) => {
  if (scenario === 'gateway-start') {
    testGateway = realSpawn(process.execPath, ['-e', 'process.exit(1)'], options);
  } else { testGateway = realFork(file, args, options); }
  if(scenario==='snapshot-ack-lost'){
    const emit=testGateway.emit.bind(testGateway);
    testGateway.emit=(name,message,...rest)=>name==='message'&&message?.snapshotApplied===true&&!message.ready?true:emit(name,message,...rest);
  }
  if(scenario==='snapshot-stale'){
    const send=testGateway.send.bind(testGateway);
    testGateway.send=(message,callback)=>send(message.accessSnapshot?{accessSnapshot:{...message.accessSnapshot,snapshotSequence:1}}:message,callback);
  }
  record(`owned-pid:${testGateway.pid}`);
  if(scenario==='gateway-not-listening') {
    const realSend=testGateway.send.bind(testGateway);
    testGateway.send=(message,callback)=>{
      if(message.probeCommand==='listener') {
        queueMicrotask(()=>testGateway.emit('message',{probeSequence:message.probeSequence,gatewayListener:'NOT_READY'}));
        return true;
      }
      return realSend(message,callback);
    };
  }
  return testGateway;
};
childProcess.spawn = (file, args, options) => {
  assert.equal(path.basename(file).toLowerCase(), 'cloudflared.exe');
  assert.equal(c.mode, 'fixture', 'Production refusal must precede Tunnel spawn');
  assert.equal(args.at(-1), c.tunnelId);
  record('mock-tunnel-spawn');
  tunnelSpawned=true;
  if (scenario === 'tunnel-start') return realSpawn(path.join(path.dirname(process.execPath), 'SYNTHETIC_NONEXISTENT_TUNNEL.exe'), [], options);
  const child = realSpawn(process.execPath, ['-e', scenario === 'tunnel-exit'
    ? 'process.stderr.write("SYNTHETIC_SECRET_CANARY");process.exit(1)'
    : 'setInterval(() => {}, 1000)'], options);
  record(`owned-pid:${child.pid}`);
  return child;
};
syncBuiltinESMExports();
