import fs from 'node:fs';
import path from 'node:path';
import { fork, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { HOST } from './gateway.mjs';
import { preflight, tunnelConfig, serviceHeaders } from './cloudflare.mjs';
import { preflightProductOrigin } from './product-preflight.mjs';
import { diagnostic } from './diagnostics.mjs';
import { waitForTunnelReady } from './tunnel-readiness.mjs';
import { emptyProbe, probeRecord } from './probe-diagnostics.mjs';
import { emptyJwtDiagnostic, jwtDiagnostic } from './jwt-diagnostics.mjs';
import { createSnapshotSource, readReadinessSnapshot, refreshAndProbe, snapshotClock } from './trust-snapshot.mjs';

// Invoked only by the Windows guardian. Secrets arrive over stdin AFTER Job assignment.
const dir = path.dirname(fileURLToPath(import.meta.url));
let input = '';
let stage = 'CONFIG', failed = false, stop = () => {};
let traceFile, eventFile, sessionId, trace = [], observation, probeStartedMono;
const finishTiming = () => {
  if (observation?.probeStartedUtc && !observation.probeCompletedUtc) {
    observation.probeCompletedUtc = new Date().toISOString();
    observation.probeDurationMs = Math.max(0, snapshotClock() - probeStartedMono);
  }
};
const recordProbe = record => {
  const safe=probeRecord({ ...record, ...(sessionId ? {sessionId} : {}) });
  trace=trace.slice(-31); trace.push(safe);
  fs.writeFileSync(traceFile,JSON.stringify(trace));
  if (eventFile) fs.appendFileSync(eventFile, `${JSON.stringify(safe)}\n`);
};
const fail = (failureStage, error) => {
  if (failed) return;
  failed = true;
  finishTiming();
  if (traceFile && observation) {
    try { recordProbe({...observation,failureStage,failureCode:error?.message}); } catch { /* No raw diagnostic errors. */ }
  }
  // Fixed allowlist only; no raw exception, HTTP response or child stderr.
  try { fs.writeSync(2, `${diagnostic(failureStage, error)}\n`); }
  finally { stop(); process.exit(1); }
};
process.on('uncaughtException', () => fail(stage));
process.on('unhandledRejection', () => fail(stage));
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { input += chunk; if (input.length > 65536) fail('CONFIG', Error('SESSION_INPUT_TOO_LARGE')); });
process.stdin.on('end', async () => {
  clearTimeout(inputTimer);
  let gateway, tunnel, watchdog, readyTimer;
  const children = [];
  stop = () => { clearInterval(watchdog); clearTimeout(readyTimer); for (const child of children) { try { child.kill(); } catch { } } };
  try {
    const { config: c, runtimeDir, cloudflared, evidenceDir } = JSON.parse(input); input = '';
    sessionId = path.basename(runtimeDir);
    if (!/^[a-f0-9-]{36}$/.test(sessionId) || evidenceDir !== path.join(path.dirname(runtimeDir),'evidence',sessionId)) throw Error('SESSION_INPUT_INVALID');
    eventFile = path.join(evidenceDir, 'probe-events.jsonl');
    const readSnapshot = createSnapshotSource({ read: options => preflight(c, options) });
    // Guardian already verified this private root's ACL and cleared the old file.
    traceFile=path.join(path.dirname(runtimeDir),'last-probe.json');
    // Authorisation and cloud checks precede local product reads and tunnel creation.
    stage = 'CLOUDFLARE_PREFLIGHT';
    const initialSnapshot = await readSnapshot();
    stage = 'PRODUCT_PREFLIGHT';
    await preflightProductOrigin(c);
    stage = 'RUNTIME_SETUP';
    const startedAt = Date.now();
    const writeState = status => fs.writeFileSync(path.join(runtimeDir, 'session.json'), JSON.stringify({
      startedAt, checkedAt: Date.now(), connectionTimeLimit: null, gatewayPid: gateway?.pid, tunnelPid: tunnel?.pid, status,
    }));
    const credentialsFile = path.join(runtimeDir, 'tunnel-credentials.json');
    const configFile = path.join(runtimeDir, 'tunnel-config.json');
    fs.writeFileSync(credentialsFile, JSON.stringify(c.tunnelCredentials), { flag: 'wx' });
    fs.writeFileSync(configFile, JSON.stringify(tunnelConfig(c, credentialsFile)), { flag: 'wx' });
    stage = 'GATEWAY_START';
    gateway = fork(path.join(dir, 'worker.mjs'), [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true,
      env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH }, execArgv: [] });
    children.push(gateway);
    // A key import failure can precede listening; retain only the worker's fixed
    // internal diagnostic. This does not change process exit/fail-closed handling.
    gateway.on('message', m => {
      if (['STALE_ACCESS_SNAPSHOT','INVALID_ACCESS_SNAPSHOT','EXPIRED_ACCESS_SNAPSHOT'].includes(m.snapshotFailure)) fail('SNAPSHOT_APPLY',Error(m.snapshotFailure));
      if (m.workerFailure === true && m.jwtDiagnostic) {
        try { observation = { ...(observation??emptyProbe()), jwtDiagnostic:jwtDiagnostic(m.jwtDiagnostic) }; } catch { }
      }
    });
    gateway.on('error', () => fail(stage === 'GATEWAY_START' ? 'GATEWAY_START' : 'GATEWAY_RUNTIME', Error('GATEWAY_PROCESS_ERROR')));
    gateway.on('exit', () => fail(stage === 'GATEWAY_START' ? 'GATEWAY_START' : 'GATEWAY_RUNTIME', Error('GATEWAY_PROCESS_EXITED')));
    await new Promise((resolve, reject) => {
      readyTimer = setTimeout(() => reject(Error('GATEWAY_START_FAILED')), 5000);
      gateway.once('error', reject); gateway.once('exit', () => reject(Error('GATEWAY_START_FAILED')));
      gateway.once('message', m => { if (m.ready === true && m.snapshotApplied === true && m.snapshotSequence === initialSnapshot.snapshotSequence) { clearTimeout(readyTimer); resolve(); } });
      gateway.send({ mode: c.mode, gatewayKey: c.gatewayKey, internalToken: c.internalToken, teamName: c.teamName, audience: c.audience, cfClientId: c.cfClientId, initialSnapshot });
    });
    // JSON is a YAML subset. Dedicated local config cannot be repointed remotely.
    stage = 'TUNNEL_START';
    tunnel = spawn(cloudflared, ['tunnel', '--config', configFile, '--no-autoupdate', 'run', c.tunnelId], {
      windowsHide: true, stdio: 'ignore', env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH },
    });
    children.push(tunnel);
    tunnel.on('error', () => fail(stage === 'TUNNEL_START' ? 'TUNNEL_START' : 'TUNNEL_RUNTIME', Error('TUNNEL_PROCESS_ERROR')));
    tunnel.on('exit', () => fail('TUNNEL_RUNTIME', Error('TUNNEL_PROCESS_EXITED')));
    await new Promise(resolve => tunnel.once('spawn', resolve));
    writeState('CONNECTING');
    let probeSequence=0;
    const workerProbe = (probeCommand, nonce) => new Promise((resolve,reject)=>{
      const sequence=++probeSequence;
      const cleanup=()=>{clearTimeout(timer);gateway.off('message',message);};
      const message=m=>{if(m.probeSequence===sequence){cleanup();resolve(m);}};
      const timer=setTimeout(()=>{cleanup();reject(Error('PROBE_IPC_FAILED'));},1000);
      gateway.on('message',message);
      gateway.send({probeCommand,probeSequence:sequence,nonce},error=>{if(error){cleanup();reject(Error('PROBE_IPC_FAILED'));}});
    });
    const applySnapshot = snapshot => new Promise((resolve,reject) => {
      observation.snapshotSequence = snapshot.snapshotSequence;
      observation.snapshotApplied = false;
      observation.tunnelConnected = snapshot.access.tunnelConnected?'YES':'NO';
      const cleanup = () => { clearTimeout(timer); gateway.off('message', message); };
      const message = m => {
        if (m.snapshotSequence === snapshot.snapshotSequence) {
          cleanup();
          if (m.snapshotApplied !== true) reject(Error('SNAPSHOT_ACK_INVALID'));
          else { observation.snapshotApplied = true; resolve(m); }
        }
      };
      const timer = setTimeout(() => { cleanup(); reject(Error('SNAPSHOT_ACK_TIMEOUT')); },1000);
      gateway.on('message',message);
      gateway.send({accessSnapshot:snapshot},error => { if (error) { cleanup(); reject(Error('SNAPSHOT_IPC_FAILED')); } });
    });
    stage='TUNNEL_READINESS';
    observation=emptyProbe();
    const readySnapshot = await waitForTunnelReady({
      read:()=>readReadinessSnapshot(readSnapshot,value=>{stage=value;}),
      listener:async()=>(await workerProbe('listener')).gatewayListener==='READY',
      alive:()=>tunnel.exitCode===null && !tunnel.killed && gateway.exitCode===null && !gateway.killed,
      onSnapshot:(connected,listening)=>{
        observation={...emptyProbe(),tunnelConnected:connected?'YES':'NO',gatewayListener:listening?'READY':'NOT_READY'};
        recordProbe(observation);
        writeState('CONNECTING');
      },
    });
    stage = 'AUTH_PROBE';
    // Product requests never occur in edge-auth negative probes: use a forbidden path.
    let attemptNumber=0;
    const probe = async (headers, probeStage = 'AUTH_PROBE', preparedSnapshot) => {
      // Serialize attempts and correlate receipt through private IPC. The nonce is
      // memory-only, is never an authentication factor, and is never persisted.
      observation=emptyProbe(++attemptNumber);
      observation.probeStartedUtc=new Date().toISOString(); probeStartedMono=snapshotClock();
      observation.probeCompletedUtc=null; observation.probeDurationMs=null;
      observation.jwtDiagnostic=emptyJwtDiagnostic();
      recordProbe(observation); // A killed session retains an honest unfinished start.
      try { return await refreshAndProbe({
        read:readSnapshot, apply:applySnapshot, initialSnapshot:preparedSnapshot,
        setStage:value=>{stage=value;}, cloudStage:probeStage==='AUTH_RECHECK'?'CLOUDFLARE_RECHECK':'CLOUDFLARE_PREFLIGHT', probeStage,
        probe:async snapshot=>{
      observation.tunnelConnected=snapshot.access.tunnelConnected?'YES':'NO';
      const nonce=randomBytes(16).toString('hex');
      const armed=await workerProbe('arm',nonce);
      observation.gatewayListener=armed.gatewayListener;
      if(armed.gatewayListener!=='READY')throw Error('GATEWAY_LISTENER_NOT_READY');
      try {
        const response = await fetch(`https://${HOST}/__jc_access_probe__`, { headers:{...headers,'X-JC-Probe-Nonce':nonce}, redirect: 'manual', signal: AbortSignal.timeout(8000) });
        observation.httpStatus=response.status;
        await response.body?.cancel();
      } finally {
        const snapshot=await workerProbe('snapshot');
        observation={...observation,gatewayListener:snapshot.gatewayListener,requestReachedGateway:snapshot.requestReachedGateway,
          jwtVerification:snapshot.jwtVerification,gatewayKeyVerification:snapshot.gatewayKeyVerification,
          jwtDiagnostic:jwtDiagnostic(snapshot.jwtDiagnostic)};
      }
      return observation.httpStatus;
        },
      }); } finally { finishTiming(); recordProbe(observation); }
    };
    const credentials = serviceHeaders(c);
    const verifiedReceipt = () => observation.requestReachedGateway==='YES' && observation.jwtVerification==='PASS'
      && observation.gatewayKeyVerification==='PASS' && observation.gatewayListener==='READY';
    let ready = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (await probe({ ...credentials, 'X-JC-Product-Key': c.gatewayKey }, 'AUTH_PROBE', attempt===0?readySnapshot:undefined) === 400 && verifiedReceipt()) { ready = true; break; }
      if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 1000));
    }
    if (!ready) throw Error('LAYERED_AUTH_PROBE_FAILED');
    const anonymous = await probe({}), wrong = await probe(serviceHeaders(c, false));
    if (![401, 403].includes(anonymous) || ![401, 403].includes(wrong)) throw Error('ACCESS_NEGATIVE_PROBE_FAILED');
    if (await probe(credentials) !== 401 || await probe({ ...credentials, 'X-JC-Product-Key': c.gatewayKey }) !== 400 || !verifiedReceipt()) throw Error('LAYERED_AUTH_PROBE_FAILED');
    // Indefinite sessions renew trust, never renew or bypass the real Service Token expiry.
    // A stuck supervisor cannot renew the worker's 60-second freshness gate.
    let checking = false;
    watchdog = setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        if (await probe({ ...credentials, 'X-JC-Product-Key': c.gatewayKey }, 'AUTH_RECHECK') !== 400 || !verifiedReceipt()) throw Error('ACCESS_RECHECK_FAILED');
        writeState('READY');
        stage = 'SESSION_RUNTIME';
      } catch (error) { fail(stage, error); }
      finally { checking = false; }
    }, 20000);
    writeState('READY');
    stage = 'SESSION_RUNTIME';
  } catch (error) {
    fail(stage, error);
  }
});
const inputTimer = setTimeout(() => fail('CONFIG', Error('SESSION_INPUT_TIMEOUT')), 10000);
inputTimer.unref();
