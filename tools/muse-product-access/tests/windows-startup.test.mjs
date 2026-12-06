import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generateKeyPairSync, sign } from 'node:crypto';
import { HOST } from '../gateway.mjs';

const exec = promisify(execFile);
const toolDir = fileURLToPath(new URL('../', import.meta.url));
const psQuote = value => `'${value.replaceAll("'", "''")}'`;
async function assertPortOff(port) {
  await new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.setTimeout(1500, () => { socket.destroy(); reject(Error('PORT_CHECK_TIMEOUT')); });
    socket.once('connect', () => { socket.destroy(); reject(Error(`Port ${port} is occupied; test must not touch the service`)); });
    socket.once('error', error => error.code === 'ECONNREFUSED' ? resolve() : reject(error));
  });
}
function request(config, jwt, target, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: 3851, path: target, method, agent: false,
      headers: { Host: HOST, 'X-JC-Product-Key': config.gatewayKey, 'Cf-Access-Jwt-Assertion': jwt } }, res => {
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.setTimeout(5000, () => req.destroy(Error('TEST_REQUEST_TIMEOUT')));
    req.on('error', reject); req.end();
  });
}

test('real Windows Start/Guardian: isolated fixture, diagnostics, secret rejection and fail-closed cleanup',
  { skip: process.platform !== 'win32', timeout: 240000 }, async () => {
    // Never touch 3847, even to check availability. All origin/cloud traffic is mocked.
    await assertPortOff(3851);
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'offline-test' };
    const failures = {
      'guardian-init': ['GUARDIAN_INIT','GUARDIAN_INITIALIZATION_FAILED'],
      'supervisor-exit': ['SUPERVISION','SESSION_PROCESS_EXITED'],
      'cloud-policy': ['CLOUDFLARE_PREFLIGHT','UNSAFE_ACCESS_APP'],
      'cloud-unknown': ['CLOUDFLARE_PREFLIGHT','CLOUDFLARE_PREFLIGHT_FAILED'],
      'gateway-start': ['GATEWAY_START','GATEWAY_START_FAILED'],
      'jwt-key-import': ['GATEWAY_START','GATEWAY_START_FAILED'],
      'jwt-key-refresh': ['GATEWAY_RUNTIME','GATEWAY_PROCESS_EXITED'],
      'snapshot-ack-lost': ['SNAPSHOT_APPLY','SNAPSHOT_ACK_TIMEOUT'],
      'snapshot-stale': ['SNAPSHOT_APPLY','STALE_ACCESS_SNAPSHOT'],
      'gateway-exit': ['GATEWAY_RUNTIME','GATEWAY_PROCESS_EXITED'],
      'tunnel-start': ['TUNNEL_START','TUNNEL_START_FAILED'],
      'tunnel-exit': ['TUNNEL_RUNTIME','TUNNEL_PROCESS_EXITED'],
      'probe-request': ['AUTH_PROBE','AUTH_PROBE_REQUEST_FAILED'],
      'probe-layered': ['AUTH_PROBE','LAYERED_AUTH_PROBE_FAILED'],
      'probe-negative': ['AUTH_PROBE','ACCESS_NEGATIVE_PROBE_FAILED'],
      'probe-missing-key': ['AUTH_PROBE','LAYERED_AUTH_PROBE_FAILED'],
      'valid-denied': ['AUTH_PROBE','LAYERED_AUTH_PROBE_FAILED'],
      'jwt-failed': ['AUTH_PROBE','LAYERED_AUTH_PROBE_FAILED'],
      'key-failed': ['AUTH_PROBE','LAYERED_AUTH_PROBE_FAILED'],
      'gateway-not-listening': ['TUNNEL_READINESS','GATEWAY_LISTENER_NOT_READY'],
      'tunnel-never': ['TUNNEL_READINESS','TUNNEL_READY_TIMEOUT'],
      offline: ['PRODUCT_PREFLIGHT','PRODUCT_PREFLIGHT_FAILED'],
      legacy: ['PRODUCT_PREFLIGHT','PRODUCT_POLICY_REQUIRED'],
    };
    for (const scenario of [...Object.keys(failures), 'tunnel-delayed', 'fixture']) {
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-muse-startup-test-'));
      const mode = ['offline','legacy'].includes(scenario) ? 'production' : 'fixture';
      const config = { mode, approval: mode === 'fixture' ? 'APPROVED_SYNTHETIC_EXTERNAL_CONNECTION' : 'APPROVED_FIRST_EXTERNAL_CONNECTION',
        accountId: 'a'.repeat(32), zoneId: 'b'.repeat(32), appId: '00000000-0000-4000-8000-000000000001',
        tunnelId: '00000000-0000-4000-8000-000000000002', serviceTokenId: '00000000-0000-4000-8000-000000000003',
        teamName: 'synthetic-offline', audience: 'c'.repeat(64), serviceTokenHeader: '',
        gatewayKey: 'SYNTHETIC_GATEWAY_KEY_000000000000000000', internalToken: 'SYNTHETIC_INTERNAL_KEY_11111111111111111',
        cfApiToken: 'SYNTHETIC_CF_API_ONLY', cfClientId: 'SYNTHETIC_CLIENT_ID_ONLY', cfClientSecret: 'SYNTHETIC_CLIENT_SECRET_ONLY',
        jwks: { keys: [jwk] } };
      config.tunnelCredentials = { AccountTag: config.accountId, TunnelID: config.tunnelId, TunnelSecret: 'D'.repeat(44) };
      const contextFile = path.join(temp, 'synthetic-context.json'), audit = path.join(temp, 'audit.txt');
      const tokenHead=Buffer.from(JSON.stringify({alg:'RS256',kid:jwk.kid})).toString('base64url');
      const tokenBody=Buffer.from(JSON.stringify({iss:`https://${config.teamName}.cloudflareaccess.com`,common_name:config.cfClientId,aud:[config.audience],exp:Date.now()/1000+600})).toString('base64url');
      const testJwt=`${tokenHead}.${tokenBody}.${sign('RSA-SHA256',Buffer.from(`${tokenHead}.${tokenBody}`),privateKey).toString('base64url')}`;
      fs.writeFileSync(contextFile, JSON.stringify({ testOnly: 'SYNTHETIC_OFFLINE_STARTUP', config, scenario, audit, testJwt }));
      const env = { ...process.env, LOCALAPPDATA: temp, JC_MUSE_TEST_CONTEXT: contextFile,
        // Node otherwise passes PowerShell 7 modules to Windows PowerShell 5.1.
        PSModulePath: path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/Modules'),
        NODE_OPTIONS: `--import="${pathToFileURL(path.join(toolDir, 'tests/offline-cloud.mjs')).href}"` };
      const ps = async command => {
        try { const r = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { env, windowsHide: true, timeout: 40000 }); return { ...r, code: 0 }; }
        catch (error) { if (typeof error.code !== 'number') throw error; return { code: error.code, stdout: error.stdout, stderr: error.stderr }; }
      };
      const script = name => `& ${psQuote(path.join(toolDir, `${name}-JC-Muse-Access.ps1`))}; exit $LASTEXITCODE`;
      const root = path.join(temp, 'JC Local System/muse-product-access');
      try {
        const setup = await ps(`$ErrorActionPreference='Stop'; . ${psQuote(path.join(toolDir, 'WindowsJob.ps1'))}; $root=Get-JCMuseRoot; Protect-JCMuseDirectory $root; $c=(Get-Content -LiteralPath $env:JC_MUSE_TEST_CONTEXT -Raw | ConvertFrom-Json).config; (ConvertTo-SecureString ($c | ConvertTo-Json -Depth 12 -Compress) -AsPlainText -Force) | Export-Clixml -LiteralPath (Join-Path $root 'credentials.xml'); Assert-JCMuseProtected (Join-Path $root 'credentials.xml')`);
        assert.equal(setup.code, 0, `Synthetic DPAPI setup failed: ${setup.stderr}`);
        if (scenario === 'guardian-init') fs.writeFileSync(path.join(root,'credentials.xml'), 'SYNTHETIC_SECRET_CANARY invalid DPAPI');
        if (['fixture','tunnel-delayed'].includes(scenario)) {
          fs.writeFileSync(path.join(root,'last-result.txt'),'ERROR');
          fs.writeFileSync(path.join(root,'last-failure.json'),JSON.stringify({stage:'AUTH_PROBE',code:'LAYERED_AUTH_PROBE_FAILED'}));
        }
        const started = await ps(script('Start'));
        const events = fs.existsSync(audit) ? fs.readFileSync(audit, 'utf8') : '';
        if (!['guardian-init','supervisor-exit'].includes(scenario)) assert.match(events, /mock-cloud-read/, 'Trusted session must reach the mocked cloud preflight');
        assert.doesNotMatch(started.stdout + started.stderr, /SYNTHETIC_SECRET_CANARY|Authorization:|SYNTHETIC_CLIENT|SYNTHETIC_GATEWAY/);
        if (['fixture','tunnel-delayed'].includes(scenario)) {
          assert.equal(started.code, 0, `Fixture Start failed: ${started.stdout}`);
          assert.match(started.stdout, /READY/);
          assert.equal(fs.existsSync(path.join(root,'last-failure.json')),false);
          assert.equal(fs.existsSync(path.join(root,'last-result.txt')),false);
          assert.doesNotMatch(events, /product-/);
          assert.match(events, /mock-tunnel-spawn/);
          assert.ok(events.indexOf('mock-tunnel-connected') < events.indexOf('mock-edge-probe'));
          if(scenario==='tunnel-delayed')assert.ok(events.indexOf('mock-tunnel-pending') < events.indexOf('mock-tunnel-connected'));
          const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: jwk.kid })).toString('base64url');
          const p = Buffer.from(JSON.stringify({ iss: `https://${config.teamName}.cloudflareaccess.com`, common_name: config.cfClientId, aud: [config.audience], exp: Date.now() / 1000 + 60 })).toString('base64url');
          const jwt = `${h}.${p}.${sign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey).toString('base64url')}`;
          const ids = [];
          for (const offset of [0, 2, 4]) {
            const r = await request(config, jwt, `/api/bot/v1/products?limit=2&offset=${offset}`);
            assert.equal(r.status, 200); const page = JSON.parse(r.body);
            for (const item of page.items) { assert.match(item.source.originalName, /^SYNTHETIC /); ids.push(item.productId); }
          }
          assert.deepEqual(ids, [1, 2, 3, 4, 5]);
          for (const id of ids) {
            const detail = await request(config, jwt, `/api/bot/v1/products/${id}`);
            assert.equal(detail.status, 200); assert.equal(JSON.parse(detail.body).productId, id);
            for (const kind of ['image', 'source-image']) {
              const r = await request(config, jwt, `/api/bot/v1/products/${id}/${kind}`);
              assert.equal(r.status, id === 1 && kind === 'source-image' ? 404 : 200);
              if (r.status === 200) { assert.equal(r.headers['content-type'], 'image/png'); assert.equal(r.body.subarray(0, 8).toString('hex'), '89504e470d0a1a0a'); }
            }
          }
          assert.equal(JSON.parse((await request(config, jwt, '/api/bot/v1/product-learning-samples')).body).items.length, 5);
          for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.equal((await request(config, jwt, '/api/bot/v1/products', method)).status, 405);
          assert.equal((await request(config, jwt, '/api/bot/v1/products?mode=production')).status, 400);
          assert.equal((await request({ ...config, gatewayKey: 'wrong' }, jwt, '/api/bot/v1/products')).status, 401);
          const guardian = JSON.parse(fs.readFileSync(path.join(root, 'guardian.json'), 'utf8').replace(/^\uFEFF/, ''));
          const state = JSON.parse(fs.readFileSync(path.join(root, guardian.runId, 'session.json'), 'utf8'));
          assert.equal((await ps(script('Stop'))).code, 0);
          for (const pid of [guardian.pid, state.gatewayPid, state.tunnelPid]) {
            assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, 'Owned process must exit');
          }
          assert.equal(fs.existsSync(path.join(root, guardian.runId)), false, 'Session credentials must be cleaned');
        } else {
          assert.equal(started.code, 1);
          assert.match(started.stdout, /BLOCKED/);
          if (mode === 'production') {
            assert.match(events, /product-anonymous/);
            assert.doesNotMatch(events, /mock-tunnel-spawn/);
            if (scenario === 'offline') assert.doesNotMatch(events, /product-auth/);
            else assert.match(events, /product-auth/);
          } else assert.doesNotMatch(events, /product-/);
          const [stage,code] = failures[scenario];
          assert.match(started.stdout,new RegExp(`${stage}:${code}`));
          const saved = fs.readFileSync(path.join(root,'last-failure.json'),'utf8');
          assert.deepEqual(JSON.parse(saved),{stage,code});
          assert.doesNotMatch(saved,/SYNTHETIC_SECRET_CANARY|Authorization/);
          assert.equal((await ps(`. ${psQuote(path.join(toolDir,'WindowsJob.ps1'))}; Assert-JCMuseProtected ${psQuote(path.join(root,'last-failure.json'))}`)).code,0);
          for (const match of events.matchAll(/owned-pid:(\d+)/g)) assert.throws(()=>process.kill(Number(match[1]),0),{code:'ESRCH'});
          assert.equal(fs.readFileSync(path.join(root, 'last-result.txt'), 'utf8'), 'ERROR');
          assert.equal(fs.existsSync(path.join(root, 'guardian.json')), false);
          assert.equal(fs.readdirSync(root).some(name => /^[a-f0-9-]{36}$/.test(name)), false);
        }
        const tracePath=path.join(root,'last-probe.json');
        if (['jwt-key-import','jwt-key-refresh','jwt-failed','key-failed','valid-denied','snapshot-ack-lost','snapshot-stale','fixture','tunnel-delayed'].includes(scenario)) {
          assert.equal(fs.existsSync(tracePath), true, 'Required safe diagnostic must exist; missing evidence cannot pass');
        }
        if(fs.existsSync(tracePath)) {
          const traces=JSON.parse(fs.readFileSync(tracePath,'utf8'));
          for(const row of traces) {
            assert.deepEqual(Object.keys(row).sort(),['attempt','httpStatus','tunnelConnected','gatewayListener','requestReachedGateway','jwtVerification','gatewayKeyVerification','sessionId',
              ...(row.probeStartedUtc?['probeStartedUtc','probeCompletedUtc','probeDurationMs']:[]),...(row.snapshotSequence?['snapshotSequence','snapshotApplied']:[]),
              ...(row.jwtDiagnostic?['jwtDiagnostic','signatureCheckReached']:[]),...(row.safeFailure?['safeFailure']:[])].sort());
            if(row.attempt>0){assert.ok(Number.isFinite(Date.parse(row.probeStartedUtc)));if(row.probeCompletedUtc!==null){assert.ok(Number.isFinite(Date.parse(row.probeCompletedUtc)));assert.ok(row.probeDurationMs>=0);}else assert.equal(row.probeDurationMs,null);}
          }
          assert.doesNotMatch(JSON.stringify(traces),/SYNTHETIC_|Authorization|Bearer|nonce|eyJ/);
          assert.equal((await ps(`. ${psQuote(path.join(toolDir,'WindowsJob.ps1'))}; Assert-JCMuseProtected ${psQuote(tracePath)}`)).code,0);
          const last=traces.at(-1);
          if(['snapshot-ack-lost','snapshot-stale'].includes(scenario)) {
            assert.equal(last.snapshotApplied,false);assert.ok(last.snapshotSequence>1);
            assert.doesNotMatch(events,/mock-edge-probe/);
          }
          if(['fixture','tunnel-delayed'].includes(scenario)) {
            const successful=traces.filter(r=>r.httpStatus===400&&r.jwtVerification==='PASS');
            assert.ok(successful.length>=2);
            assert.equal(successful.every(r=>r.snapshotApplied===true&&r.signatureCheckReached==='YES'),true);
            assert.ok(successful.at(-1).snapshotSequence>successful[0].snapshotSequence);
          }
          if(scenario==='jwt-failed')assert.deepEqual([last.httpStatus,last.requestReachedGateway,last.jwtVerification,last.gatewayKeyVerification],[401,'YES','FAIL','PASS']);
          if(scenario==='jwt-failed') {
            assert.equal(last.jwtDiagnostic.reason,'JWT_FORMAT_INVALID');
            assert.equal(last.jwtDiagnostic.checks.signature,'NOT_REACHED');
          }
          if(['jwt-key-import','jwt-key-refresh'].includes(scenario)) {
            assert.equal(last.jwtDiagnostic.reason,'JWT_KEY_IMPORT_FAILED');
            assert.equal(last.jwtDiagnostic.checks.keyImport,'FAIL');
            assert.equal(last.jwtDiagnostic.checks.signature,'NOT_REACHED');
            if(scenario==='jwt-key-import')assert.doesNotMatch(events,/mock-tunnel-spawn|mock-edge-probe/);
          }
          if(scenario==='key-failed')assert.deepEqual([last.httpStatus,last.requestReachedGateway,last.jwtVerification,last.gatewayKeyVerification],[401,'YES','NOT_REACHED','FAIL']);
          if(scenario==='valid-denied')assert.deepEqual([last.httpStatus,last.requestReachedGateway,last.jwtVerification],[403,'NO','NOT_REACHED']);
          if(scenario==='probe-layered')assert.deepEqual(traces.filter(r=>r.httpStatus!==null&&!r.safeFailure).map(r=>r.httpStatus),[530,530,530]);
          if(scenario==='tunnel-never')assert.doesNotMatch(events,/mock-edge-probe/);
        }
        if(scenario!=='guardian-init') {
          const evidenceParent=path.join(root,'evidence');assert.equal(fs.existsSync(evidenceParent),true);
          const sessions=fs.readdirSync(evidenceParent);assert.equal(sessions.length,1);
          const evidencePath=path.join(evidenceParent,sessions[0],'runtime-evidence.json');
          const evidence=JSON.parse(fs.readFileSync(evidencePath,'utf8'));
          assert.equal(evidence.sessionId,sessions[0]);assert.equal(evidence.capturedBeforeSessionLaunch,true);
          assert.equal(evidence.sourceUnchanged,'YES');assert.ok(evidence.sourceBefore.length>=20);
          assert.match(evidence.nodeVersion,/^v\d+\.\d+\.\d+$/);assert.match(evidence.cloudflaredVersion,/^\d+\.\d+\.\d+$/);
          assert.ok(Number.isFinite(Date.parse(evidence.endedUtc)));
          assert.doesNotMatch(JSON.stringify(evidence),/SYNTHETIC_|Authorization|Bearer|cfClientSecret|TunnelSecret/);
          assert.equal((await ps(`. ${psQuote(path.join(toolDir,'WindowsJob.ps1'))}; Assert-JCMuseProtected ${psQuote(evidencePath)}`)).code,0);
          if(fs.existsSync(tracePath)){
            const eventPath=path.join(evidenceParent,sessions[0],'probe-events.jsonl');assert.equal(fs.existsSync(eventPath),true);
            const events=fs.readFileSync(eventPath,'utf8').trim().split('\n').map(line=>JSON.parse(line));assert.ok(events.length>0);
            assert.equal(events.every(e=>e.sessionId===sessions[0]),true);
          }
        }
        await assertPortOff(3851);
        console.log(`PASS isolated scenario: ${scenario}`);
      } finally {
        await ps(script('Stop')); // Only this test's isolated LOCALAPPDATA session.
      }
    }
  });
