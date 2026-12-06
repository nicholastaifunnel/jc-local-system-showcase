import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';

const tool = fileURLToPath(new URL('../', import.meta.url));
const wrapper = path.join(tool, 'Invoke-JC-Muse-Fixture.ps1');
const exec = promisify(execFile);
const quote = s => `'${s.replaceAll("'", "''")}'`;
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const oldFailure = JSON.stringify({stage:'AUTH_PROBE',code:'LAYERED_AUTH_PROBE_FAILED'});
const oldProbe = JSON.stringify([{sessionId:'00000000-0000-4000-8000-000000000999',jwtVerification:'FAIL'}]);
async function portOff() {
  await new Promise((resolve,reject) => {
    const s=net.connect(3851,'127.0.0.1');
    s.setTimeout(1000,()=>{s.destroy();reject(Error('TEST_PORT_TIMEOUT'));});
    s.once('connect',()=>{s.destroy();reject(Error('PORT_OCCUPIED_DO_NOT_TOUCH'));});
    s.once('error',e=>e.code==='ECONNREFUSED'?resolve():reject(e));
  });
}
async function runPs(args, env, timeout=45000) {
  try { const out=await exec('powershell.exe',['-NoProfile','-NonInteractive',...args],{env,windowsHide:true,timeout,maxBuffer:1024*1024});return {...out,code:0}; }
  catch(e) { if(typeof e.code!=='number') throw e; return {stdout:e.stdout,stderr:e.stderr,code:e.code}; }
}

test('the delivered ASCII wrapper on Windows PowerShell 5.1: isolated entry, correlation, timeout and cleanup',
 {skip:process.platform!=='win32',timeout:160000},async()=>{
  await portOff();
  const originalHash=hash(wrapper);
  assert.equal(fs.readFileSync(wrapper).every(b=>b<128),true,'The actual delivered wrapper must be ASCII bytes');
  const scenarios=['missing-entry','entry-fails-stale','entry-hangs','production-refused','cloud-policy','jwt-failed','probe-request','tunnel-never','fixture'];
  for(const scenario of scenarios){
   const temp=fs.mkdtempSync(path.join(os.tmpdir(),'jc-muse-wrapper-'));
   const root=path.join(temp,'JC Local System','muse-product-access');
   const audit=path.join(temp,'audit.txt'),context=path.join(temp,'synthetic-context.json');
   const pair=generateKeyPairSync('rsa',{modulusLength:2048});
   const jwk={...pair.publicKey.export({format:'jwk'}),kid:'offline-wrapper'};
   const c={mode:scenario==='production-refused'?'production':'fixture',approval:scenario==='production-refused'?'APPROVED_FIRST_EXTERNAL_CONNECTION':'APPROVED_SYNTHETIC_EXTERNAL_CONNECTION',
    accountId:'a'.repeat(32),zoneId:'b'.repeat(32),appId:'00000000-0000-4000-8000-000000000001',
    tunnelId:'00000000-0000-4000-8000-000000000002',serviceTokenId:'00000000-0000-4000-8000-000000000003',
    teamName:'synthetic-offline',audience:'c'.repeat(64),serviceTokenHeader:'',
    gatewayKey:'SYNTHETIC_GATEWAY_KEY_000000000000000000',internalToken:'SYNTHETIC_INTERNAL_KEY_11111111111111111',
    cfApiToken:'SYNTHETIC_CF_API_ONLY',cfClientId:'SYNTHETIC_CLIENT_ID_ONLY',cfClientSecret:'SYNTHETIC_CLIENT_SECRET_ONLY',jwks:{keys:[jwk]}};
   c.tunnelCredentials={AccountTag:c.accountId,TunnelID:c.tunnelId,TunnelSecret:'D'.repeat(44)};
   const head=Buffer.from(JSON.stringify({alg:'RS256',kid:jwk.kid})).toString('base64url');
   const payload=Buffer.from(JSON.stringify({iss:`https://${c.teamName}.cloudflareaccess.com`,common_name:c.cfClientId,aud:[c.audience],exp:Date.now()/1000+600})).toString('base64url');
   const testJwt=`${head}.${payload}.${sign('RSA-SHA256',Buffer.from(`${head}.${payload}`),pair.privateKey).toString('base64url')}`;
   fs.writeFileSync(context,JSON.stringify({testOnly:'SYNTHETIC_OFFLINE_STARTUP',config:c,scenario,audit,testJwt}));
   const env={...process.env,LOCALAPPDATA:temp,JC_MUSE_TEST_CONTEXT:context,
    PSModulePath:path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/Modules'),
    NODE_OPTIONS:`--import="${pathToFileURL(path.join(tool,'tests/offline-cloud.mjs')).href}"`};
   const ps=command=>runPs(['-Command',command],env);
   const setup=await ps(`$ErrorActionPreference='Stop';. ${quote(path.join(tool,'WindowsJob.ps1'))};$r=Get-JCMuseRoot;Protect-JCMuseDirectory $r;$c=(Get-Content -LiteralPath $env:JC_MUSE_TEST_CONTEXT -Raw|ConvertFrom-Json).config;(ConvertTo-SecureString ($c|ConvertTo-Json -Depth 12 -Compress) -AsPlainText -Force)|Export-Clixml -LiteralPath (Join-Path $r 'credentials.xml')`);
   assert.equal(setup.code,0,'Synthetic setup failed');
   fs.writeFileSync(path.join(root,'last-failure.json'),oldFailure);fs.writeFileSync(path.join(root,'last-probe.json'),oldProbe);
   fs.writeFileSync(path.join(root,'last-result.txt'),'ERROR');
   // A current mtime on stale evidence must not make it belong to this operation.
   fs.utimesSync(path.join(root,'last-failure.json'),new Date(),new Date());
   const sentinel=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore',env:{...process.env,NODE_OPTIONS:''}});
   let actualWrapper=wrapper;
   if(['missing-entry','entry-fails-stale','entry-hangs'].includes(scenario)){
    const dir=path.join(temp,'exact wrapper with spaces');fs.mkdirSync(dir);
    for(const name of ['Invoke-JC-Muse-Fixture.ps1','WindowsJob.ps1','Diagnostics.ps1','diagnostic-codes.json'])fs.copyFileSync(path.join(tool,name),path.join(dir,name));
    actualWrapper=path.join(dir,'Invoke-JC-Muse-Fixture.ps1');assert.equal(hash(actualWrapper),originalHash);
    if(scenario!=='missing-entry')fs.writeFileSync(path.join(dir,'Start-JC-Muse-Access.ps1'),
     scenario==='entry-hangs'?'param([string]$OperationId)\nStart-Sleep -Seconds 30\n':
      'param([string]$OperationId)\nWrite-Output "SYNTHETIC_SECRET_CANARY Authorization: Bearer never-log"\n[Console]::Error.WriteLine("SYNTHETIC_SECRET_CANARY")\nexit 17\n');
   }
   try{
    const args=['-File',actualWrapper];
    if(scenario==='tunnel-never')args.push('-TimeoutSeconds','10');
    if(scenario==='entry-hangs')args.push('-TimeoutSeconds','1');
    const started=await runPs(args,env);
    assert.doesNotMatch(started.stdout+started.stderr,/SYNTHETIC_|Authorization|Bearer|eyJ/);
    const report=JSON.parse(started.stdout.trim());
    assert.match(report.powershellVersion,/^5\.1\./);assert.equal(report.wrapperSha256,originalHash);
    assert.match(report.operationId,/^[a-f0-9-]{36}$/);
    const operation=path.join(root,'operations',report.operationId);
    const op=readJson(path.join(operation,'operation.json'));
    assert.equal(op.operationId,report.operationId);assert.equal(op.wrapperSha256,originalHash);
    assert.deepEqual(readJson(path.join(operation,'result.json')),report);
    assert.equal(fs.readFileSync(path.join(operation,'history','last-failure.json'),'utf8'),oldFailure);
    assert.equal(fs.readFileSync(path.join(operation,'history','last-probe.json'),'utf8'),oldProbe);
    const events=fs.existsSync(audit)?fs.readFileSync(audit,'utf8'):'';
    assert.doesNotMatch(events,/product-/,'No actual or simulated 3847 access is needed by this fixture wrapper');
    if(['missing-entry','entry-fails-stale','entry-hangs','production-refused'].includes(scenario)){
     assert.equal(started.code,1);assert.equal(report.state,'BLOCKED');assert.equal(report.gatewaySessionEvidence,'NOT_CREATED');
     assert.equal(report.sessionId,null);assert.equal(report.jwtVerification,'NOT_REACHED');assert.equal(report.signatureResult,'NOT_REACHED');
     assert.equal(report.failureStage,'LOCAL_LAUNCH_WRAPPER');assert.equal(events,'');
     assert.equal(fs.readFileSync(path.join(root,'last-failure.json'),'utf8'),oldFailure);
     assert.equal(fs.readFileSync(path.join(root,'last-probe.json'),'utf8'),oldProbe);
     if(scenario==='missing-entry'){assert.equal(report.failureCode,'START_ENTRY_NOT_FOUND');assert.equal(report.entryInvocations,0);}
     if(scenario==='production-refused'){assert.equal(report.failureCode,'FIXTURE_CONFIG_REQUIRED');assert.equal(report.entryInvocations,0);}
     if(scenario==='entry-fails-stale'){assert.equal(report.failureCode,'START_ENTRY_EXIT_FAILED');assert.equal(report.entryExitCode,17);}
     if(scenario==='entry-hangs')assert.equal(report.failureCode,'START_ENTRY_TIMEOUT');
    }else{
     assert.equal(report.gatewaySessionEvidence,'CREATED');assert.equal(report.entryInvocations,1);
     const link=readJson(path.join(operation,'session-link.json'));
     assert.equal(link.operationId,report.operationId);assert.equal(link.sessionId,report.sessionId);
     assert.deepEqual(readJson(path.join(root,'evidence',report.sessionId,'operation-link.json')),{operationId:report.operationId,sessionId:report.sessionId});
     if(scenario==='fixture'){
      assert.equal(started.code,0);assert.equal(report.state,'READY');assert.equal(report.entryExitCode,0);
      assert.equal(report.jwtVerification,'PASS');assert.equal(report.signatureResult,'PASS');
      assert.equal((await ps(`& ${quote(path.join(tool,'Stop-JC-Muse-Access.ps1'))};exit $LASTEXITCODE`)).code,0);
     }else{
      assert.equal(started.code,1);assert.equal(report.cleanup,'PASS');
      if(scenario==='jwt-failed'){assert.equal(report.failureStage,'AUTH_PROBE');assert.equal(report.jwtVerification,'FAIL');assert.equal(report.jwtFirstRejectionCode,'JWT_FORMAT_INVALID');assert.equal(report.signatureResult,'NOT_REACHED');}
      if(scenario==='cloud-policy'){assert.equal(report.failureStage,'CLOUDFLARE_PREFLIGHT');assert.equal(report.failureCode,'UNSAFE_ACCESS_APP');assert.equal(report.jwtVerification,'NOT_REACHED');}
      if(scenario==='probe-request')assert.equal(report.failureCode,'AUTH_PROBE_REQUEST_FAILED');
      if(scenario==='tunnel-never'){assert.match(events,/mock-tunnel-spawn/);assert.equal(report.failureStage,'LOCAL_LAUNCH_WRAPPER');assert.equal(report.failureCode,'START_ENTRY_TIMEOUT');}
     }
     assert.throws(()=>process.kill(link.guardianPid,0),{code:'ESRCH'});
     assert.equal(fs.existsSync(path.join(root,report.sessionId)),false,'Only owned runtime directory is removed');
     if(scenario==='jwt-failed'){
      // Wrong session/operation records, even valid safety codes, must be rejected.
      const original=fs.readFileSync(path.join(operation,'failure.json'),'utf8');
      for(const field of ['sessionId','operationId']){
       fs.writeFileSync(path.join(operation,'failure.json'),JSON.stringify({...JSON.parse(original),[field]:'00000000-0000-4000-8000-000000000999'}));
       const check=await ps(`$ErrorActionPreference='Stop';. ${quote(path.join(tool,'WindowsJob.ps1'))};. ${quote(path.join(tool,'Diagnostics.ps1'))};try{Get-JCMuseOperationFailure (Get-JCMuseRoot) '${report.operationId}'|Out-Null;exit 7}catch{exit 0}`);
       assert.equal(check.code,0,'Cross-session diagnostics must fail closed');
      }
      fs.writeFileSync(path.join(operation,'failure.json'),original);
     }
    }
    for(const match of events.matchAll(/owned-pid:(\d+)/g))assert.throws(()=>process.kill(Number(match[1]),0),{code:'ESRCH'});
    assert.doesNotThrow(()=>process.kill(sentinel.pid,0),'Unrelated process survives');
    const acl=await ps(`. ${quote(path.join(tool,'WindowsJob.ps1'))};Get-ChildItem -LiteralPath ${quote(operation)} -Recurse|ForEach-Object{Assert-JCMuseProtected $_.FullName}`);
    assert.equal(acl.code,0);await portOff();
    assert.equal(hash(actualWrapper),originalHash);assert.equal(hash(wrapper),originalHash);
    console.log(`PASS exact PS5.1 wrapper scenario: ${scenario}`);
   }finally{
    await ps(`& ${quote(path.join(tool,'Stop-JC-Muse-Access.ps1'))};exit $LASTEXITCODE`);
    sentinel.kill();
   }
  }
  console.log(`TESTED_WRAPPER_SHA256=${originalHash}`);
 });
