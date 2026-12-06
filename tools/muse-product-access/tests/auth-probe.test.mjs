import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitForTunnelReady } from '../tunnel-readiness.mjs';
import { tunnelConnected } from '../cloudflare.mjs';
import { createProbeObserver, emptyProbe, probeRecord } from '../probe-diagnostics.mjs';

test('offline reproduction: old immediate probes exhaust before delayed tunnel; bounded readiness waits first', async () => {
  let clock=0;
  const connected=()=>clock>=4000;
  const oldStatuses=[];
  for(let i=0;i<3;i++){oldStatuses.push(connected()?400:530);if(i<2)clock+=1000;}
  assert.deepEqual(oldStatuses,[530,530,530]);assert.equal(connected(),false);
  clock=0;const snapshots=[];
  await waitForTunnelReady({now:()=>clock,sleep:async ms=>{clock+=ms;},read:async()=>({tunnelConnected:connected()}),
    listener:async()=>true,alive:()=>true,onSnapshot:connected=>snapshots.push(connected)});
  assert.equal(clock,4000);assert.deepEqual(snapshots,[false,false,false,false,true]);
  assert.equal(connected()?400:530,400);
});

test('readiness rejects permanent disconnection, missing listener and early child exit', async () => {
  let clock=0, reads=0;
  const options={now:()=>clock,sleep:async ms=>{clock+=ms;},read:async()=>{reads++;return {tunnelConnected:false};},listener:async()=>true,alive:()=>true};
  await assert.rejects(waitForTunnelReady(options),/TUNNEL_READY_TIMEOUT/);assert.equal(clock,20000);assert.equal(reads,20);
  reads=0;clock=0;
  await assert.rejects(waitForTunnelReady({...options,listener:async()=>false}),/GATEWAY_LISTENER_NOT_READY/);assert.equal(reads,0);
  await assert.rejects(waitForTunnelReady({...options,alive:()=>false}),/TUNNEL_PROCESS_EXITED/);assert.equal(reads,0);
});

test('readiness deadline also bounds a hung cloud request and rejects a late success', async () => {
  let release;let observed=0;
  const work=waitForTunnelReady({timeoutMs:30,read:()=>new Promise(resolve=>{release=resolve;}),listener:async()=>true,alive:()=>true,onSnapshot:()=>observed++});
  await assert.rejects(work,/TUNNEL_READY_TIMEOUT/);
  release({tunnelConnected:true});await new Promise(resolve=>setImmediate(resolve));assert.equal(observed,0);
});

test('readiness requires healthy named-tunnel connection data, not merely retained client records', () => {
  const id='00000000-0000-4000-8000-000000000001';
  const clients=[{id,conns:[{id,client_id:id,is_pending_reconnect:false}]}];
  assert.equal(tunnelConnected({status:'healthy'},clients),true);
  for(const status of ['down','inactive','degraded',undefined])assert.equal(tunnelConnected({status},clients),false);
  for(const value of [[],[{}],[{id,conns:[]}],[{id,conns:[{id,client_id:id,is_pending_reconnect:true}]}],[{id,conns:[{id,client_id:'other',is_pending_reconnect:false}]}]])assert.equal(tunnelConnected({status:'healthy'},value),false);
});

test('probe observations correlate only the armed one-time request and serialize only permitted fields', () => {
  let now=0;const observer=createProbeObserver({now:()=>now});const nonce='a'.repeat(32);
  observer.arm(nonce);
  const req={method:'GET',url:'/__jc_access_probe__',headers:{'x-jc-probe-nonce':nonce}};
  assert.equal(observer.matches(req),true);
  assert.equal(observer.matches({...req,url:'/api/bot/v1/products'}),false);
  assert.equal(observer.matches({...req,headers:{'x-jc-probe-nonce':'b'.repeat(32)}}),false);
  observer.record({jwtVerification:'PASS',gatewayKeyVerification:'PASS',token:'SYNTHETIC_SECRET_CANARY'});
  const row=probeRecord({...emptyProbe(1),...observer.snapshot(),httpStatus:400,gatewayListener:'READY',token:'SYNTHETIC_SECRET_CANARY',headers:req.headers});
  assert.equal(row.requestReachedGateway,'YES');assert.doesNotMatch(JSON.stringify(row),/SYNTHETIC|nonce|headers|token/);
  now=10001;assert.equal(observer.matches(req),false);
  observer.arm('b'.repeat(32));assert.equal(observer.snapshot().requestReachedGateway,'NO');
  assert.throws(()=>probeRecord({...row,httpStatus:'SYNTHETIC_SECRET_CANARY'}),/INVALID_PROBE_DIAGNOSTIC/);
});
