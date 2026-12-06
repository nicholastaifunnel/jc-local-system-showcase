import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createSnapshotSource, createSnapshotReceiver, refreshAndProbe, readReadinessSnapshot } from '../trust-snapshot.mjs';
import { createGateway, HOST } from '../gateway.mjs';
import { emptyProbe, probeRecord } from '../probe-diagnostics.mjs';
import { emptyJwtDiagnostic } from '../jwt-diagnostics.mjs';

const envelope=(sequence,time,expires=100000)=>({snapshotSequence:sequence,checkedAt:time,checkedMono:time,
  access:{jwks:{keys:[]},serviceTokenExpiresAt:expires,tunnelConnected:true}});

test('readiness hard deadline retains its stage while actual cloud rejection is classified separately', async () => {
  let stage='TUNNEL_READINESS',resolveRead;
  const work=readReadinessSnapshot(()=>new Promise(resolve=>{resolveRead=resolve;}),value=>{stage=value;});
  await new Promise(r=>setImmediate(r));assert.equal(stage,'TUNNEL_READINESS');
  resolveRead(envelope(1,0));assert.equal((await work).tunnelConnected,true);assert.equal(stage,'TUNNEL_READINESS');
  await assert.rejects(readReadinessSnapshot(async()=>{throw Error('PREFLIGHT_HTTP_FAILED');},value=>{stage=value;}),/PREFLIGHT_HTTP_FAILED/);
  assert.equal(stage,'CLOUDFLARE_PREFLIGHT');
});

test('snapshot source discards late older results, including after newer read failure', async () => {
  for(const failNewer of [false,true]) {
    let resolveOld,calls=0;
    const next=createSnapshotSource({read:async()=>{if(++calls===1)return new Promise(r=>{resolveOld=r;});if(failNewer)throw Error('PREFLIGHT_HTTP_FAILED');return envelope(2,2).access;},now:()=>100,monotonic:()=>100});
    const old=next();
    const assertion=assert.rejects(old,/STALE_ACCESS_SNAPSHOT/);
    if(failNewer)await assert.rejects(next(),/PREFLIGHT_HTTP_FAILED/);else assert.equal((await next()).snapshotSequence,2);
    resolveOld(envelope(1,1).access);await assertion;
  }
});

test('snapshot receiver refuses duplicate, older, delayed, clock-rollback and expired whole snapshots', () => {
  let clock=1000;const applications=[];
  const receiver=createSnapshotReceiver({now:()=>clock,monotonic:()=>clock,apply:(a,age)=>applications.push({a,age})});
  const B=envelope(2,900,3000);assert.equal(receiver.receive(B).snapshotApplied,true);
  for(const s of [envelope(1,800),B,envelope(3,899)])assert.throws(()=>receiver.receive(s),/STALE_ACCESS_SNAPSHOT/);
  assert.equal(applications.length,1);assert.equal(applications[0].age,100);
  assert.equal(applications[0].a.serviceTokenExpiresAt,3000);
  clock=61000;assert.throws(()=>receiver.receive(envelope(3,1000)),/EXPIRED_ACCESS_SNAPSHOT/);
  clock=1000;assert.throws(()=>receiver.receive(envelope(3,1001)),/EXPIRED_ACCESS_SNAPSHOT/);
  assert.equal(receiver.sequence(),2);assert.equal(applications.length,1);
});

test('trust round awaits matching worker acknowledgement and retains exact failure stage', async () => {
  let stage,probes=0,ack;
  const options={read:async()=>envelope(1,0),apply:()=>new Promise(r=>{ack=r;}),probe:async()=>{probes++;return 400;},
    setStage:s=>{stage=s;},cloudStage:'CLOUDFLARE_RECHECK',probeStage:'AUTH_RECHECK'};
  const round=refreshAndProbe(options);await new Promise(r=>setImmediate(r));
  assert.equal(stage,'SNAPSHOT_APPLY');assert.equal(probes,0);
  ack({snapshotSequence:1,snapshotApplied:true});assert.equal(await round,400);assert.equal(stage,'AUTH_RECHECK');
  probes=0;
  await assert.rejects(refreshAndProbe({...options,apply:async()=>({snapshotSequence:0,snapshotApplied:true})}),/SNAPSHOT_ACK_INVALID/);
  assert.equal(stage,'SNAPSHOT_APPLY');assert.equal(probes,0);
  await assert.rejects(refreshAndProbe({...options,read:async()=>{throw Error('PREFLIGHT_HTTP_FAILED');}}),/PREFLIGHT_HTTP_FAILED/);
  assert.equal(stage,'CLOUDFLARE_RECHECK');assert.equal(probes,0);
  await assert.rejects(refreshAndProbe({...options,apply:async()=>{throw Error('EXPIRED_ACCESS_SNAPSHOT');}}),/EXPIRED_ACCESS_SNAPSHOT/);
  assert.equal(stage,'SNAPSHOT_APPLY');assert.equal(probes,0);
});

test('actual Gateway retains B keys and expiry when A reappears; delays do not extend freshness', async t => {
  const A=generateKeyPairSync('rsa',{modulusLength:2048}),B=generateKeyPairSync('rsa',{modulusLength:2048});
  const jwks=pair=>({keys:[{...pair.publicKey.export({format:'jwk'}),kid:'synthetic-rotation'}]});
  let clock=1000000;
  const config={teamName:'synthetic-snapshot',audience:'synthetic-audience',cfClientId:'synthetic-client.access',
    gatewayKey:'SYNTHETIC_GATEWAY_KEY_0000000000000000',internalToken:'SYNTHETIC_INTERNAL_KEY_1111111111111111',jwks:jwks(A),serviceTokenExpiresAt:clock+999999};
  let upstreamReads=0;
  const upstream=http.createServer((_req,res)=>{upstreamReads++;res.writeHead(500).end();});
  await new Promise(r=>upstream.listen(0,'127.0.0.1',r));t.after(()=>upstream.close());
  const gateway=createGateway(config,{origin:`http://127.0.0.1:${upstream.address().port}`,now:()=>clock,monotonic:()=>clock});
  await new Promise(r=>gateway.server.listen(0,'127.0.0.1',r));t.after(()=>gateway.stop());
  const receiver=createSnapshotReceiver({now:()=>clock,monotonic:()=>clock,apply:gateway.updateAccess});
  const a={...envelope(1,clock),access:{jwks:jwks(A),serviceTokenExpiresAt:clock+999999,tunnelConnected:true}};
  receiver.receive(a);clock++;
  const b={...envelope(2,clock),access:{jwks:jwks(B),serviceTokenExpiresAt:clock+100,tunnelConnected:true}};
  receiver.receive(b);
  const jwt=pair=>{const h=Buffer.from(JSON.stringify({alg:'RS256',kid:'synthetic-rotation'})).toString('base64url');
    const p=Buffer.from(JSON.stringify({iss:`https://${config.teamName}.cloudflareaccess.com`,common_name:config.cfClientId,aud:[config.audience],exp:clock/1000+60})).toString('base64url');
    return `${h}.${p}.${sign('RSA-SHA256',Buffer.from(`${h}.${p}`),pair.privateKey).toString('base64url')}`;};
  const request=(pair,key=config.gatewayKey)=>new Promise((resolve,reject)=>{http.get({hostname:'127.0.0.1',port:gateway.server.address().port,path:'/__jc_access_probe__',agent:false,
    headers:{Host:HOST,'X-JC-Product-Key':key,'Cf-Access-Jwt-Assertion':jwt(pair)}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));}).on('error',reject);});
  assert.equal(await request(B),400);assert.equal(await request(A),401);
  assert.throws(()=>receiver.receive(a),/STALE_ACCESS_SNAPSHOT/);
  assert.equal(await request(B),400);assert.equal(await request(A),401);assert.equal(await request(B,'wrong'),401);
  clock+=100;assert.equal(await request(B),401); // B's shorter expiry survived the attempted rollback.
  clock=2000000;
  const delayed={...envelope(3,clock-59999),access:{jwks:jwks(B),serviceTokenExpiresAt:clock+999999,tunnelConnected:true}};
  receiver.receive(delayed);assert.equal(gateway.authorized(),true);
  clock++;assert.equal(gateway.authorized(),false);
  assert.throws(()=>receiver.receive(delayed),/STALE_ACCESS_SNAPSHOT/);assert.equal(gateway.authorized(),false);
  assert.throws(()=>receiver.receive({...envelope(4,clock),access:{...delayed.access,serviceTokenExpiresAt:clock}}),/INVALID_SERVICE_TOKEN/);
  assert.equal(receiver.sequence(),3);
  assert.equal(upstreamReads,0);
});

test('future probe evidence is projected and signature NOT_REACHED is not a failure claim', () => {
  const row={...emptyProbe(1),sessionId:'00000000-0000-4000-8000-000000000001',probeStartedUtc:'2026-10-09T00:00:00.000Z',
    probeCompletedUtc:'2026-10-09T00:00:00.123Z',probeDurationMs:123,snapshotSequence:2,snapshotApplied:true,jwtDiagnostic:emptyJwtDiagnostic(),
    jwt:'SYNTHETIC_SECRET_CANARY',payload:{private:'SYNTHETIC_SECRET_CANARY'}};
  const safe=probeRecord(row);assert.equal(safe.signatureCheckReached,'NO');assert.doesNotMatch(JSON.stringify(safe),/SYNTHETIC|payload/);
  for(const change of [{sessionId:'SYNTHETIC_SECRET_CANARY'},{probeStartedUtc:'SYNTHETIC_SECRET_CANARY'},{probeDurationMs:-1},{snapshotSequence:'2'},{snapshotApplied:'true'}])
    assert.throws(()=>probeRecord({...row,...change}),/INVALID_PROBE_DIAGNOSTIC/);
});
