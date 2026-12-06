import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refreshAndProbe } from '../trust-snapshot.mjs';
import { createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { jwtVerifier } from '../jwt-verifier.mjs';

// Frozen pre-task predicate from gateway.mjs, compared only on synthetic inputs.
function legacyVerifier({ teamName, audience, cfClientId, jwks }) {
  if (!/^[a-z0-9-]+$/.test(teamName) || !audience || !cfClientId || !Array.isArray(jwks?.keys) || !jwks.keys.length) throw Error('INVALID_ACCESS_CONFIG');
  const keys = new Map(jwks.keys.filter(k => k.kty === 'RSA' && (!k.alg || k.alg === 'RS256') && (!k.use || k.use === 'sig'))
    .map(k => [k.kid, createPublicKey({ key: k, format: 'jwk' })]));
  return (token, now) => {
    try {
      if (typeof token !== 'string' || token.length > 12000 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return false;
      const [h, p, s] = token.split('.');
      const head = JSON.parse(Buffer.from(h, 'base64url'));
      const body = JSON.parse(Buffer.from(p, 'base64url'));
      const key = keys.get(head.kid);
      return head.alg === 'RS256' && !head.crit && Boolean(key)
        && body.iss === `https://${teamName}.cloudflareaccess.com`
        && body.common_name === cfClientId
        && Array.isArray(body.aud) && body.aud.includes(audience)
        && Number.isFinite(body.exp) && body.exp * 1000 > now
        && (!Object.hasOwn(body, 'nbf') || (Number.isFinite(body.nbf) && body.nbf * 1000 <= now))
        && verify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'));
    } catch { return false; }
  };
}

test('JWT legacy matrix retained; only documented audience compatibility differences are expected', () => {
  const pair = generateKeyPairSync('rsa', { modulusLength:2048 });
  const jwk = {...pair.publicKey.export({format:'jwk'}),kid:'synthetic-equivalence'};
  const config = {teamName:'synthetic-equivalence',audience:'synthetic-aud',cfClientId:'synthetic-client.access',jwks:{keys:[jwk]}};
  const now = Date.parse('2026-10-09T00:00:00Z');
  const head = {alg:'RS256',kid:jwk.kid};
  const body = {iss:`https://${config.teamName}.cloudflareaccess.com`,aud:[config.audience],common_name:config.cfClientId,exp:now/1000+60};
  const token = (h,b) => {
    const prefix=[h,b].map(x=>Buffer.from(JSON.stringify(x)).toString('base64url')).join('.');
    return `${prefix}.${sign('RSA-SHA256',Buffer.from(prefix),pair.privateKey).toString('base64url')}`;
  };
  const inputs = [undefined,null,0,{},[],true,'','a.b.c','a..c','a'.repeat(12001)];
  const changes = [undefined,null,false,true,0,1,'',[],{},'SYNTHETIC_OTHER'];
  for(const value of changes) {
    for(const key of ['alg','kid','crit']) inputs.push(token({...head,[key]:value},body));
    for(const key of ['iss','aud','common_name','exp','nbf']) inputs.push(token(head,{...body,[key]:value}));
  }
  for(const value of [now/1000-1,now/1000,now/1000+0.001,now/1000+1,now,Number.MAX_VALUE]) {
    inputs.push(token(head,{...body,exp:value}),token(head,{...body,nbf:value}));
  }
  for(const value of [null,[],{},true,1,'value'])inputs.push(token(value,body),token(head,value));
  inputs.push(token(head,body),token(head,{...body,aud:['another',config.audience]}));
  let comparisons=0;
  for(const keys of [[jwk],[{...jwk,alg:'HS256'}],[{...jwk,use:'enc'}],[{...jwk,kty:'EC'}]]) {
    const c={...config,jwks:{keys}},old=legacyVerifier(c),current=jwtVerifier(c);
    for(const value of inputs) {
      assert.equal(current(value,now),old(value,now),`synthetic comparison ${comparisons}`);comparisons++;
    }
  }
  const filtered=jwtVerifier({...config,jwks:{keys:[{...jwk,use:'enc'}]}}).inspect(token(head,body),now);
  assert.equal(filtered.checks.keyImport,'NOT_REACHED');
  // Report this existing boundary honestly; adding an exp magnitude policy is out of scope.
  assert.equal(jwtVerifier(config)(token(head,{...body,exp:now}),now),true);
  console.log(`PASS synthetic legacy boolean comparisons: ${comparisons}`);
  const differences = [
    {aud:config.audience, before:false, after:true},
    ...[42,null,{},[],true].map(value=>({aud:[config.audience,value],before:true,after:false})),
  ];
  for(const row of differences) {
    const value=token(head,{...body,aud:row.aud});
    assert.equal(legacyVerifier(config)(value,now),row.before);
    assert.equal(jwtVerifier(config)(value,now),row.after);
  }
  console.log('PASS documented audience differences: 1 exact string accepted, 5 mixed arrays rejected');
});

test('fixed trust round reads once, confirms application, probes that same snapshot and never reapplies A', async () => {
  const A={snapshotSequence:1,access:{tunnelConnected:true,jwks:{keys:['synthetic-A']},serviceTokenExpiresAt:100}};
  const B={snapshotSequence:2,access:{tunnelConnected:true,jwks:{keys:['synthetic-B']},serviceTokenExpiresAt:200}};
  let reads=0;const applied=[],probed=[];
  for(const snapshot of [A,B]) {
    const result=await refreshAndProbe({read:async()=>{reads++;return snapshot;},apply:async s=>{applied.push(s);return {snapshotSequence:s.snapshotSequence,snapshotApplied:true};},
      probe:async s=>{assert.equal(applied.at(-1),s);probed.push(s);return 400;},setStage:()=>{},cloudStage:'CLOUDFLARE_RECHECK',probeStage:'AUTH_RECHECK'});
    assert.equal(result,400);
  }
  assert.equal(reads,2);assert.deepEqual(applied,[A,B]);assert.deepEqual(probed,[A,B]);
});
