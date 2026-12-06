import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { generateKeyPairSync, sign } from 'node:crypto';
import { jwtVerifier } from '../jwt-verifier.mjs';
import { emptyJwtDiagnostic, jwtDiagnostic } from '../jwt-diagnostics.mjs';
import { createProbeObserver, emptyProbe, probeRecord } from '../probe-diagnostics.mjs';
import { createSnapshotSource } from '../trust-snapshot.mjs';
import { createGateway, HOST } from '../gateway.mjs';

// Synthetic keys/claims only. No listeners, process startup, fetch, or credential access.
const NOW = Date.parse('2026-10-09T00:00:00Z');
const pair = generateKeyPairSync('rsa', {modulusLength:2048});
const wrongPair = generateKeyPairSync('rsa', {modulusLength:2048});
const jwk = {...pair.publicKey.export({format:'jwk'}),kid:'synthetic-audience'};
const config = {teamName:'synthetic-audience',audience:'SYNTHETIC_AUDIENCE',cfClientId:'synthetic-client.access',
  jwks:{keys:[jwk]},serviceTokenExpiresAt:NOW+60000,
  gatewayKey:'SYNTHETIC_GATEWAY_KEY_0000000000000',internalToken:'SYNTHETIC_INTERNAL_KEY_111111111111'};
const check = jwtVerifier(config);
const token = (changes={},head={},key=pair.privateKey) => {
  const body={iss:`https://${config.teamName}.cloudflareaccess.com`,common_name:config.cfClientId,
    aud:config.audience,exp:NOW/1000+60,...changes};
  const prefix=[{alg:'RS256',kid:jwk.kid,...head},body].map(v=>Buffer.from(JSON.stringify(v)).toString('base64url')).join('.');
  return `${prefix}.${sign('RSA-SHA256',Buffer.from(prefix),key).toString('base64url')}`;
};
const A=config.audience;
const cases=[
  ['exact string',A,true],['single string array',[A],true],['multi string array',['other',A],true],
  ['different string','other',false],['empty string','',false],['empty array',[],false],
  ['missing',undefined,false],['null',null,false],['number',42,false],['boolean',true,false],
  ['object',{aud:A},false],['mixed number',[A,42],false],['mixed null',[A,null],false],
  ['mixed object',[A,{}],false],['mixed nested array',[A,[]],false],['mixed boolean',[A,true],false],
  ['prefix',`prefix${A}`,false],['suffix',`${A}suffix`,false],['whitespace',` ${A} `,false],
  ['case',A.toLowerCase(),false],['nested array',[[A]],false],['joined string',`other,${A}`,false],
  ['duplicate strings',[A,A],true],['wrong member',['other'],false],['substring member',[`${A}suffix`],false],
];
for(const [name,aud,accepted] of cases) test(`Audience synthetic case: ${name}`,()=>{
  const result=check.inspect(token({aud}),NOW);
  assert.equal(result.accepted,accepted);
  assert.equal(result.reason,accepted?'PASS':'JWT_AUDIENCE_MISMATCH');
  assert.equal(result.audClaimType,typeof aud==='string'?'STRING':Array.isArray(aud)?'ARRAY':'OTHER');
  assert.equal(result.expectedAudienceType,'STRING');
  assert.equal(result.exactAudienceMatch,accepted);
  assert.equal(result.checks.signature,accepted?'PASS':'NOT_REACHED');
});

test('Audience valid string still enforces signature, Issuer, Client ID, exp, nbf, alg and kid',()=>{
  const cases=[
    [token({}, {}, wrongPair.privateKey),'JWT_SIGNATURE_INVALID','FAIL'],
    [token({iss:'other'}),'JWT_ISSUER_MISMATCH','NOT_REACHED'],
    [token({common_name:'other.access'}),'JWT_CLIENT_ID_MISMATCH','NOT_REACHED'],
    [token({exp:NOW/1000}),'JWT_EXPIRED','NOT_REACHED'],
    [token({nbf:NOW/1000+1}),'JWT_NOT_YET_VALID','NOT_REACHED'],
    [token({}, {alg:'none'}),'JWT_ALGORITHM_REJECTED','NOT_REACHED'],
    [token({}, {kid:'unknown'}),'JWT_KID_NOT_FOUND','NOT_REACHED'],
  ];
  for(const [value,reason,signature] of cases){
    const result=check.inspect(value,NOW);
    assert.equal(result.accepted,false);assert.equal(result.reason,reason);assert.equal(result.checks.signature,signature);
  }
  for(const audience of [undefined,null,'',42,true,[A],{toString:()=>A}])
    assert.throws(()=>jwtVerifier({...config,audience}),/^Error: INVALID_ACCESS_CONFIG$/);
});

test('Audience diagnostic is allowlisted, not claim data, and missing historical fields remain UNKNOWN',()=>{
  const old={accepted:false,reason:'JWT_AUDIENCE_MISMATCH',checks:{...emptyJwtDiagnostic().checks,audience:'FAIL'}};
  const before=JSON.stringify(old), projected=jwtDiagnostic(old);
  for(const name of ['audClaimType','expectedAudienceType','exactAudienceMatch']) assert.equal(projected[name],'UNKNOWN');
  assert.equal(JSON.stringify(old),before);
  const missing=check.inspect(undefined,NOW);
  assert.equal(missing.audClaimType,'NOT_REACHED');assert.equal(missing.exactAudienceMatch,'NOT_REACHED');
  const safe=check.inspect(token(),NOW);
  for(const name of ['audClaimType','expectedAudienceType','exactAudienceMatch']) {
    for(const invalid of ['SYNTHETIC_SECRET_CANARY',null,{},42])
      assert.throws(()=>jwtDiagnostic({...safe,[name]:invalid}),/^Error: INVALID_JWT_DIAGNOSTIC$/);
  }
  const observer=createProbeObserver({now:()=>0});observer.arm('a'.repeat(32));
  observer.record({gatewayKeyVerification:'PASS',jwtVerification:'PASS',jwtDiagnostic:{...safe,aud:A,token:token()}});
  const row=probeRecord({...emptyProbe(1),...observer.snapshot(),sessionId:'00000000-0000-4000-8000-000000000001',httpStatus:400});
  assert.equal(row.jwtDiagnostic.exactAudienceMatch,true);assert.equal(row.signatureCheckReached,'YES');
  assert.doesNotMatch(JSON.stringify(row),/SYNTHETIC_AUDIENCE|synthetic-client|"token"|"aud"/);
  const guardian=fs.readFileSync(new URL('../Guardian.ps1',import.meta.url),'utf8');
  assert.ok(guardian.includes("Join-Path $evidenceDir 'operation-link.json'"));
  assert.ok(guardian.includes('operationId=$OperationId;sessionId=(Split-Path $runDir -Leaf)'));
});

test('Audience actual source expressions preserve trusted config through session/worker and snapshots cannot supply AUD',async()=>{
  const source=name=>fs.readFileSync(new URL(`../${name}`,import.meta.url),'utf8');
  const session=source('session.mjs').match(/gateway\.send\((\{ mode: c\.mode,[^\n]+initialSnapshot \})\);/);
  const merges=[...source('worker.mjs').matchAll(/createGateway\((\{ \.\.\.config, \.\.\.access \})/g)];
  const verifyConfig=source('gateway.mjs').match(/validJwt = jwtVerifier\((\{ \.\.\.config, jwks: access\.jwks \})\)/);
  assert.ok(session);assert.equal(merges.length,2);assert.ok(verifyConfig);
  const snapshot=await createSnapshotSource({now:()=>NOW,monotonic:()=>0,
    read:async()=>({...config,tunnelConnected:true,audience:'ATTEMPTED_OVERRIDE'})})();
  assert.deepEqual(Object.keys(snapshot.access).sort(),['jwks','serviceTokenExpiresAt','tunnelConnected']);
  const c=JSON.parse(JSON.stringify({...config,mode:'fixture'}));
  const sent=JSON.parse(JSON.stringify(vm.runInNewContext(`(${session[1]})`,{c,initialSnapshot:snapshot})));
  assert.equal(sent.audience,A);
  for(const merge of merges){
    const received=vm.runInNewContext(`(${merge[1]})`,{config:sent,access:snapshot.access});
    const verifierConfig=vm.runInNewContext(`(${verifyConfig[1]})`,{config:received,access:{...snapshot.access,audience:'ATTEMPTED_OVERRIDE'}});
    assert.equal(typeof verifierConfig.audience,'string');assert.equal(verifierConfig.audience,A);
    assert.equal(jwtVerifier(verifierConfig)(token(),NOW),true);
  }
});

test('Audience request handler stays generic, Key still gates JWT, snapshot refresh cannot replace configured AUD (no listener)',()=>{
  const gateway=createGateway(config,{now:()=>NOW,monotonic:()=>0});
  let sequence=0;
  try {
    assert.equal(gateway.server.listening,false);
    const request=(jwt,key=config.gatewayKey)=>{
      const nonce=(++sequence).toString(16).padStart(32,'0');gateway.armProbe(nonce);
      const req={method:'GET',url:'/__jc_access_probe__',rawHeaders:[],headers:{host:HOST,
        'x-jc-probe-nonce':nonce,'x-jc-product-key':key,'cf-access-jwt-assertion':jwt}};
      const response={destroyed:false,writeHead(status){this.status=status;return this;},end(body){this.body=body;}};
      gateway.server.emit('request',req,response);
      return {...response,snapshot:gateway.probeSnapshot()};
    };
    assert.equal(request(token()).status,400);
    gateway.updateAccess({...config,audience:'ATTEMPTED_OVERRIDE'});
    assert.equal(request(token()).status,400);
    const wrong=request(token({aud:'ATTEMPTED_OVERRIDE'}));
    assert.equal(wrong.status,401);assert.equal(wrong.body,'{"error":"UNAUTHORIZED"}');
    const badKey=request(token(),'SYNTHETIC_BAD_GATEWAY_KEY');
    assert.equal(badKey.status,401);assert.equal(badKey.snapshot.jwtVerification,'NOT_REACHED');
    assert.equal(badKey.snapshot.jwtDiagnostic.audClaimType,'NOT_REACHED');
    const badSignature=request(token({}, {}, wrongPair.privateKey));
    assert.equal(badSignature.status,401);assert.equal(badSignature.snapshot.jwtDiagnostic.checks.signature,'FAIL');
    assert.equal(gateway.server.listening,false);
  }finally{gateway.stop();}
});
