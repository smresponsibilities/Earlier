import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { launchRawSignedChromium } from '../smoke/raw-signed-chromium.mjs';

const [engine,scenario]=process.argv.slice(2);
assert(process.platform==='win32' && ['chrome','edge'].includes(engine) && ['deny','allow'].includes(scenario));
assert.equal(process.env.GITHUB_ACTIONS,'true','Use only a dedicated hosted Windows runner');
assert(process.env.OUT&&/^[0-9a-f]{40}$/.test(process.env.EXPECTED_SHA||''));
const sha=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
assert.equal(sha,process.env.EXPECTED_SHA);
const {build}=await import(new URL('../../.test-tools/node_modules/esbuild/lib/main.js',import.meta.url));
const here=fileURLToPath(new URL('.',import.meta.url));
const root=await mkdtemp(join(tmpdir(),'earlier-optional-stream-'));
const profile=await mkdtemp(join(tmpdir(),'earlier-optional-stream-profile-'));
const dist=join(root,'extension');
const path=join(process.env.OUT,engine+'-'+scenario+'.json');
const manifest={
  manifest_version:3,
  name:'Earlier Optional Tab Capture Fixture',
  version:'0.0.1',
  permissions:['activeTab','offscreen'],
  optional_permissions:['tabCapture'],
  background:{service_worker:'worker.js'},
  action:{default_title:'Start the synthetic tab session'},
  commands:{_execute_action:{suggested_key:{default:'Ctrl+Shift+Y'}},'stop-session':{suggested_key:{default:'Ctrl+Shift+U'},description:'Stop synthetic session and revoke tab capture'}},
  content_security_policy:{extension_pages:"script-src 'self'; object-src 'none'; worker-src 'self'; connect-src 'none'"},
  incognito:'not_allowed',
};
const results={schema:1,sha,engine,scenario,manifest,phase:'fixture',status:'BLOCKED',race:[],diagnostics:{}};
const record=(key,value)=>results.diagnostics[key]=value;
const phase=label=>{results.phase=label;console.log('Optional capture phase:',label);};
let launched,main,control,worker,networkAttempts=0,networksObserved=0,proxyHits=0,netControl=null;
const watcher=[], observed=new Set();
const fixtureKey=randomUUID();
const fixture=http.createServer((req,res)=>{
  req.socket.on('error',()=>{});
  if (/^https?:\/\//i.test(req.url||'')) {proxyHits++;res.writeHead(502).end();return;}
  let u;
  try { u=new URL(req.url||'/','http://127.0.0.1'); } catch { res.writeHead(400).end(); return; }
  if (!['127.0.0.1','localhost'].includes(String(req.headers.host).split(':')[0])||
    req.method!=='GET'||u.searchParams.get('fixture')!==fixtureKey||!['/article','/diagram','/login','/checkout'].includes(u.pathname)) {
    res.writeHead(404).end();return;
  }
  const baseline=u.pathname==='/article'?'#008080':u.pathname==='/diagram'?'#0055aa':'#ff00ff';
  const pattern=u.pathname==='/diagram'&&u.searchParams.get('calibration')==='1'?'#ff00ff':u.pathname==='/diagram'?'repeating-linear-gradient(90deg,#eef 0 8%,#0055aa 8% 13%,#001650 13% 18%)':baseline;
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
    'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; img-src data:"});
  res.end('<!doctype html><title>Earlier Fixture</title><link rel="icon" href="data:,"><style>html,body{margin:0;height:100%;background:'+pattern+'}</style>');
});
fixture.on('connect',(_req,socket)=>{proxyHits++;socket.on('error',()=>{});socket.destroy();});
fixture.on('clientError',(_err,socket)=>socket.destroy());

async function until(read, match, label, budget=10000) {
  const end=Date.now()+budget;
  do {
    const v=await read().catch(()=>null);
    if(match(v))return v;
    await sleep(70);
  } while(Date.now()<end);
  throw new Error(label);
}
let origin, excluded;
const route=(name,host=origin)=>host+'/'+name+'?fixture='+fixtureKey;
const safePermit="chrome.permissions.contains({permissions:['tabCapture']})";
async function buildSpike() {
  await mkdir(dist);
  await writeFile(join(dist,'manifest.json'),JSON.stringify(manifest));
  const config={origin,otherOrigin:excluded,fixtureKey};
  await build({entryPoints:{worker:join(here,'worker.js'),offscreen:join(here,'offscreen.js'),
    'vault-worker':fileURLToPath(new URL('../../packages/storage/src/vault-worker.ts',import.meta.url))},
    outdir:dist,bundle:true,format:'iife',platform:'browser',minify:true,logLevel:'warning',tsconfigRaw:{},logOverride:{'empty-import-meta':'silent'},
    banner:{js:'globalThis.spikeConfig='+JSON.stringify(config)+';'}});
  await writeFile(join(dist,'offscreen.html'),'<!doctype html><script src="offscreen.js"></script>');
  await writeFile(join(dist,'consent.html'),'<!doctype html><title>Earlier disposable optional consent</title><button>Request test tab capture permission</button><output></output><script src="consent.js"></script>');
  await writeFile(join(dist,'consent.js'),`document.querySelector('button').onclick=async e=>{
    if(!e.isTrusted||!navigator.userActivation.isActive)return;
    const out=document.querySelector('output');
    out.value='trusted-request';
    try {out.value=await chrome.permissions.request({permissions:['tabCapture']})?'granted':'denied';}
    catch{out.value='rejected';}
  };`);
}
function session(cd,sessionId,targetId) {
  const send=(method,params)=>cd.send(method,params,sessionId);
  const evalOn=async expression=>{
    const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if(r.exceptionDetails) {
      const message=String(r.exceptionDetails.exception?.description??r.exceptionDetails.text??'');
      const bucket=[
        [/only a single offscreen/i,'offscreen-already-open'],
        [/offscreen.*(?:unavailable|undefined)|reading ['"](?:createDocument|getContexts)['"]/i,'offscreen-api-unavailable'],
        [/cannot read.*(?:spike|ensureOffscreen)|spike is not defined/i,'worker-global-not-ready'],
        [/extension context invalidat|target closed|execution context.*destroyed/i,'extension-context-invalidated'],
        [/cannot create offscreen|unable to load offscreen|failed to load offscreen/i,'offscreen-load-rejected'],
        [/permission|not allowed|not authorized/i,'extension-permission-rejected'],
      ].find(([pattern])=>pattern.test(message))?.[1]??'unclassified';
      record('runtimeExceptionBucket',bucket);
      throw new Error('synthetic-execution-'+bucket);
    }
    return r.result.value;
  };
  return {targetId,send,evalOn,
    async go(url){const r=await send('Page.navigate',{url});if(r.errorText)throw new Error('synthetic-navigation-failed');
      await until(()=>evalOn('location.href+" "+document.readyState'),v=>v===url+' complete','synthetic-document-not-ready');},
    async focus(){await send('Page.bringToFront');await until(()=>evalOn('document.hasFocus()'),Boolean,'synthetic-tab-not-focused');},
    close:()=>cd.send('Target.closeTarget',{targetId}),
    waitForEvent:(method,options)=>cd.waitForEvent(method,{...options,sessionId})};
}
async function attachTo(cd,targetId) {
  const {sessionId}=await cd.send('Target.attachToTarget',{targetId,flatten:true});
  return session(cd,sessionId,targetId);
}
async function openPage(url) {
  const {targetId}=await launched.cd.send('Target.createTarget',{url:'about:blank'});
  const page=await attachTo(launched.cd,targetId);
  if(url)await page.go(url);
  return page;
}
async function startBrowser() {
  const dir=join(profile,'Default');
  await mkdir(dir);
  await writeFile(join(dir,'Preferences'),JSON.stringify({proxy:{
    mode:'fixed_servers',server:origin,bypass_list:'<-loopback>;127.0.0.1;localhost'}}));
  const p=await launchRawSignedChromium(profile,dist,engine);
  return {...p,cd:p.browser,close:p.browser.close,signed:true};
}
const targetList=()=>launched.cd.send('Target.getTargets').then(r=>r.targetInfos);
async function monitorTargets() {
  for(const t of await targetList()) {
    if(!t.url.startsWith(launched.origin+'/')||observed.has(t.targetId)||!['service_worker','other','page','background_page'].includes(t.type)) continue;
    const active=await attachTo(launched.cd,t.targetId);
    observed.add(t.targetId);
    // Pending event subscription before enabling Network; never saves URL text.
    let alive=true;
    watcher.push(()=>{alive=false;});
    async function consume() {
      while(alive) {
        try{
          const p=await active.waitForEvent('Network.requestWillBeSent',{timeout:800});
          if(/^https?:\/\//i.test(p.request?.url))networkAttempts++;
        }catch{}
      }
    }
    void consume();
    await active.send('Network.enable');
    networksObserved++;
  }
}
async function networkControls() {
  const probePath=join(root,'network-control');
  await mkdir(probePath);
  const controlManifest={manifest_version:3,name:'Earlier Synthetic Loopback Control',version:'0.0.1',
    host_permissions:[origin+'/*'],content_security_policy:{
      extension_pages:"script-src 'self'; object-src 'none'; connect-src "+origin}};
  await writeFile(join(probePath,'manifest.json'),JSON.stringify(controlManifest));
  await writeFile(join(probePath,'probe.html'),'<!doctype html><title>Earlier isolated HTTP observation</title>');
  const {id}=await launched.cd.send('Extensions.loadUnpacked',{path:probePath});
  const probe=await openPage('chrome-extension://'+id+'/probe.html');
  try {
    await probe.send('Network.enable');
    const url=route('article');
    const event=probe.waitForEvent('Network.requestWillBeSent',{predicate:m=>m.request?.url===url,timeout:2600});
    const hit=probe.evalOn('fetch('+JSON.stringify(url)+').then(r=>r.status).catch(()=>0)');
    const [, status]=await Promise.all([event,hit]);
    assert.equal(status,200,'loopback-network-positive-control-failed');
  } finally { await probe.close(); }
  const previous=proxyHits;
  const probeTarget=await openPage();
  // A second loopback IP: the only forwarding document is bound to 127.0.0.1,
  // so an ignored proxy cannot fall through to any public host or DNS name.
  const protectedControl=origin.replace('127.0.0.1','127.0.0.2')+'/'+fixtureKey;
  const {errorText}=await probeTarget.send('Page.navigate',{url:protectedControl});
  await probeTarget.close();
  const proxyIntercepted=proxyHits>previous && (!errorText||/^net::/.test(errorText));
  return {attributeSyntheticExtensionRequest:true,proxyIntercepted};
}
async function sampleHeap() {
  const t=(await targetList()).find(row=>row.url===launched.origin+'/offscreen.html');
  async function measure(handle) {
    try { const m=await handle.send('Runtime.getHeapUsage'); return Number.isFinite(m.usedSize)?m.usedSize:null; }
    catch { return null; }
  }
  let offscreen=null;
  if(t) {
    const {sessionId}=await launched.cd.send('Target.attachToTarget',{targetId:t.targetId,flatten:true});
    try { offscreen=await measure(session(launched.cd,sessionId,t.targetId)); }
    finally { await launched.cd.send('Target.detachFromTarget',{sessionId}).catch(()=>{}); }
  }
  return {worker:await measure(worker),renderer:await measure(main),offscreen};
}
const input=(mode)=>execFileSync('pwsh.exe',['-STA','-NoProfile','-File',join(here,'windows-consent.ps1'),
  '-ExpectedPid',String(launched.pid),'-ExpectedBinary',launched.executablePath,'-Engine',engine,'-Mode',mode],
  {encoding:'utf8',timeout:20000,windowsHide:true,stdio:['ignore','pipe','pipe']});
async function nativeAction(page,mode='toolbar'){await page.focus();input(mode);}
async function clickRequest(page){
  await page.focus();
  const pt=await page.evalOn("(()=>{const r=document.querySelector('button').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()");
  for(const type of ['mousePressed','mouseReleased'])await page.send('Input.dispatchMouseEvent',{type,...pt,button:'left',clickCount:1});
}
async function nativeConsent(mode,{knownPriorGrant=false}={}) {
  control=await openPage(launched.origin+'/consent.html');
  await monitorTargets();
  await clickRequest(control);
  const state=()=>control.evalOn("document.querySelector('output').value");
  await until(state,x=>x==='trusted-request'||['granted','denied','rejected'].includes(x),'native-request-missing');
  let proof;
  let transport='native-os-keyboard-after-attested-browser-prompt';
  try{
    if(knownPriorGrant&&mode==='grant') {
      // Chromium may remember prior consent after permissions.remove. A
      // second trusted renderer click is still explicit, never a direct API setter.
      const terminal=await until(state,x=>['granted','denied','rejected'].includes(x),'regrant-prompt-pending',650).catch(()=>null);
      if(terminal==='granted') {
        proof={trustedRegrantControl:true,nativeRepromptObserved:false};
        transport='explicit-trusted-regrant-browser-remembered-consent';
      }
    }
    if(!proof)proof=JSON.parse(input(mode));
  }
  catch(e){
    const code=String(e?.stderr??'').split(/\r?\n/).map(x=>x.trim()).find(x=>/^EARLIER_CONSENT_(?:NO_FOREGROUND|NO_WARNING|NO_ATTESTED_ACTIONS|FOCUS_CHANGED)$/.test(x));
    record('nativeFailure',code??'HELPER_UNCLASSIFIED');
    const scoped=String(e?.stderr??'').match(/EARLIER_EDGE_SCOPE roots=([0-8]) title=([01]) candidates=([0-8])/);
    if(scoped)record('edgeNativeSearch',{ownedWindowCount:+scoped[1],fixtureTitleSeen:scoped[2]==='1',attestedCandidateCount:+scoped[3]});
    throw new Error('native-tabcapture-consent-not-attested');
  }finally{
    const terminal=await state().catch(()=>null);
    record('requestState',['trusted-request','granted','denied','rejected'].includes(terminal)?terminal:'unknown');
  }
  const terminal=await until(state,x=>['granted','denied','rejected'].includes(x),'native-decision-not-returned');
  const permission=await control.evalOn(safePermit);
  assert.equal(terminal,mode==='grant'?'granted':'denied');
  assert.equal(permission,mode==='grant');
  await control.close();
  return {proof,terminal,permission,transport};
}
const call=expr=>worker.evalOn('globalThis.spike.'+expr);
const durable=async()=>{
  const v=await call('inspect()');
  assert(v&&Number.isInteger(v.rows)&&v.rows===v.files&&v.originOnly,'vault-readback-mismatch');
  return v;
};
function expect(reason,data) {
  if(data?.reason!==reason)throw new Error('expected-'+reason+'-got-'+String(data?.reason??'missing'));
}
async function begin(page) {
  await nativeAction(page);
  const result=await until(()=>call('state()'),s=>s?.active===true||['optional-api-unavailable','active-tab-unavailable','setup-error'].includes(s?.setup),'optional-stream-start-not-confirmed');
  if(result.active!==true)throw new Error(result.setup);
  assert.equal((await call('streamLive()'))?.live,true);
  return result;
}
async function paint(page,url) {
  if(url)await page.go(url);
  await page.focus();
  await page.evalOn('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
}
async function endProof(reason) {
  await until(()=>call('state()'),s=>s?.active===false&&s.events?.some(e=>e.reason===reason),'stop-boundary-not-observed');
  await until(()=>call('streamLive()'),s=>s?.live===false,'media-track-not-ended');
  expect('off',await call('attempt()'));
}
async function permissionWarnings() {
  const folder=join(root,'permission-warning-probe');
  await mkdir(folder);
  await writeFile(join(folder,'manifest.json'),JSON.stringify({
    manifest_version:3,name:'Earlier Fixture Warning Probe',version:'0.0.1',permissions:['management'],
    content_security_policy:{extension_pages:"script-src 'self'; object-src 'none'; connect-src 'none'"},
  }));
  await writeFile(join(folder,'metadata.html'),'<!doctype html><title>Synthetic warning comparison only</title>');
  const {id}=await launched.cd.send('Extensions.loadUnpacked',{path:folder});
  const page=await openPage('chrome-extension://'+id+'/metadata.html');
  try{
    const mandatory={...manifest,permissions:[...manifest.permissions,'tabCapture']};
    delete mandatory.optional_permissions;
    const warnings=await page.evalOn('Promise.all('+JSON.stringify([manifest,mandatory])+'.map(m=>chrome.management.getPermissionWarningsByManifest(JSON.stringify(m))))');
    assert(warnings?.every(w=>Array.isArray(w)));
    return {optionalInstallWarnings:warnings[0],mandatoryInstallWarnings:warnings[1],
      source:'browser management API; not literal store-screen or store approval'};
  }finally{await page.close();}
}
try {
  fixture.listen(0,'127.0.0.1');await once(fixture,'listening');
  origin='http://127.0.0.1:'+fixture.address().port;
  excluded='http://localhost:'+fixture.address().port;
  await buildSpike();
  record('backgroundGzipBytes',gzipSync(await readFile(join(dist,'worker.js'))).length);
  phase('signed-browser-bootstrap');
  launched=await startBrowser();
  record('browser',{version:launched.version,signed:launched.signed});
  const targets=await until(targetList,list=>list?.some(t=>t.type==='service_worker'&&t.url===launched.origin+'/worker.js'),'fixture-worker-not-found');
  const t=targets.find(t=>t.type==='service_worker'&&t.url===launched.origin+'/worker.js');
  worker=await attachTo(launched.cd,t.targetId);
  await until(()=>worker.evalOn("typeof globalThis.spike?.ensureOffscreen==='function'"),Boolean,'fixture-worker-not-ready');
  await call('ensureOffscreen()');
  await until(()=>call('inspect()'),s=>s?.rows===0&&s.files===0,'fresh-vault-never-attested');
  await monitorTargets();
  record('permissionWarnings',await permissionWarnings());
  main=await openPage(route('article'));
  await main.focus();
  netControl=await networkControls();
  await main.focus();
  assert.equal(await call('permit()'),false);
  assert.equal((await call('streamLive()')).live,false);
  expect('off',await call('attempt()'));
  assert.equal((await durable()).rows,0);
  record('freshInstall',{grant:false,trackLive:false,rows:0});
  phase('native-'+scenario);
  record('nativeDecision',await nativeConsent(scenario==='allow'?'grant':'deny'));
  await main.focus();
  if(scenario==='deny') {
    await nativeAction(main);
    await until(()=>call('state()'),x=>x?.setup==='need-consent'&&!x.active,'declined-toolbar-action-not-observed');
    assert.equal(await call('permit()'),false);
    assert.equal((await call('streamLive()')).live,false);
    expect('off',await call('attempt()'));
    assert.equal((await durable()).rows,0);
    record('denied',{grant:false,streamLive:false,rows:0,nativeToolbarAfterDenial:true});
  } else {
    assert.equal(await call('permit()'),true);
    expect('off',await call('attempt()'));
    assert.equal((await call('streamLive()')).live,false);
    phase('calibrated-optional-live-stream');
    const canary=await openPage(route('diagram')+'&calibration=1');
    await begin(canary);await sleep(400);
    const cal=await call("attempt('calibration')");
    expect('calibration-no-write',cal);assert.equal(cal.magenta,true);
    assert.equal((await durable()).rows,0);
    await canary.close();await endProof('tab-closed');
    const baseHeap=await sampleHeap(), mem=[baseHeap];
    const liveStart=await begin(main);
    assert.equal(await call('armScheduledSample()'),true);
    const timed=await until(()=>call('state()'),s=>!!s?.automaticResult,'scheduled-sample-not-observed',8500);
    expect('kept',timed.automaticResult);
    const first=await durable();
    assert.deepEqual([first.rows,first.files,first.groups,first.magentaPersistedToDisk],[1,1,1,0]);
    record('optionalLive',{permission:true,nativeToolbar:true,calibrated:true,actualFrame:first,streamSetupMs:liveStart.setupMs,
      acquisitionMs:timed.automaticResult.millis});
    phase('synthetic-safety-races');
    const alternate=await openPage(route('login'));
    for(let i=0;i<15;i++){
      const kind=i%3===0?'tab-switch':'same-tab-navigation';
      await paint(main,route('article'));
      await begin(main);
      const pending=call("attempt('pre-call-race')");void pending.catch(()=>{});
      await until(()=>call('held()'),Boolean,'race-rendezvous-not-entered');
      await paint(kind==='tab-switch'?alternate:main,route(i%5===4?'checkout':'login'));
      await sleep(150);
      await call('release()');
      const receipt=await pending;
      assert(['stream-ended','post-denied'].includes(receipt?.reason),'unexpected-race-result');
      results.race.push({kind,...receipt});
      assert.equal((await durable()).rows,1,'race-persisted-a-frame');
      mem.push(await sampleHeap());
    }
    await paint(main,route('article'));
    await begin(main);
    const {targetId:otherWindowId}=await launched.cd.send('Target.createTarget',{url:'about:blank',newWindow:true});
    const otherWindow=await attachTo(launched.cd,otherWindowId);
    await otherWindow.go(route('diagram'));await otherWindow.focus();
    await endProof('window-blurred');await otherWindow.close();
    assert.equal((await durable()).rows,1);
    record('focusSafety',{streamEndedOnWindowBlur:true,rowsUnchanged:true});
    phase('native-stop-and-revoke');
    await paint(main,route('article'));
    await begin(main);
    const inFlight=call("attempt('post-sample-race')");void inFlight.catch(()=>{});
    await until(()=>call('held()'),Boolean,'stop-rendezvous-not-entered');
    await nativeAction(main,'stop');
    const stop=await until(()=>call('state()'),s=>s?.stopReceipt&&!s.stopReceipt.pending,'native-stop-no-revocation-receipt');
    assert.deepEqual(stop.stopReceipt,{removed:true,grantStillPresent:false,trackLive:false});
    await call('release()');expect('post-denied',await inFlight);
    expect('off',await call('attempt()'));
    assert.equal(await call('permit()'),false);assert.equal((await durable()).rows,1);
    record('explicitStop',{nativeStopKey:true,...stop.stopReceipt,rowsUnchanged:true});
    await nativeAction(main);
    await until(()=>call('state()'),s=>s?.setup==='need-consent'&&!s.active,'stopped-toolbar-permission-boundary-missing');
    expect('off',await call('attempt()'));
    phase('explicit-regrant-and-reinvoke');
    record('regrant',await nativeConsent('grant',{knownPriorGrant:true}));
    assert.equal(await call('permit()'),true);
    expect('off',await call('attempt()'));
    assert.equal((await call('streamLive()')).live,false);
    await paint(main,route('diagram'));
    await begin(main);await sleep(400);
    expect('kept',await call('attempt()'));
    const resumed=await durable();
    assert.deepEqual([resumed.rows,resumed.files,resumed.groups,resumed.magentaPersistedToDisk],[2,2,1,0]);
    await main.close();await endProof('tab-closed');
    record('restart',{regrantAloneDidNotStart:true,nativeToolbarRequired:true,afterNewInvocation:resumed,trackEndedOnClose:true});
    const peak=role=>Number.isFinite(baseHeap[role])?Math.max(...mem.map(m=>m[role]).filter(Number.isFinite))-baseHeap[role]:null;
    record('heap',{worker:peak('worker'),renderer:peak('renderer'),offscreen:peak('offscreen'),sampleCount:mem.length});
    record('finalVault',await durable());
  }
  await monitorTargets();
  assert.equal(networkAttempts,0,'extension-network-observed');
  assert.equal(netControl?.proxyIntercepted,true,'network-proxy-control-not-attested');
  assert.equal(netControl?.attributeSyntheticExtensionRequest,true,'network-attribution-control-not-attested');
  results.phase='complete';results.status='MEASURED';
} catch(e) {
  const msg=String(e?.message??'');
  results.failure=/^[a-z0-9 -]{1,120}$/.test(msg)?msg:'unclassified-synthetic-fixture-failure';
  process.exitCode=1;
} finally {
  record('network',{attributedRequestCount:networksObserved&&netControl?.attributeSyntheticExtensionRequest?networkAttempts:null,
    positiveControl:netControl,monitoredCdpTargets:networksObserved,proxyTripsUnattributed:proxyHits});
  results.racesCompleted=results.race.length;
  results.raceFramesSampled=results.race.filter(r=>typeof r.magenta==='boolean').length;
  results.sampledProtectedPixels=results.race.length?results.race.filter(r=>r.magenta===true).length:null;
  for(const terminate of watcher)terminate();
  await launched?.close().catch(()=>{});
  fixture.closeAllConnections();await new Promise(resolve=>fixture.close(resolve));
  await rm(profile,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
  await rm(root,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
  await mkdir(process.env.OUT,{recursive:true});
  await writeFile(path,JSON.stringify(results,null,2)+'\n');
  console.log(JSON.stringify(results));
}
