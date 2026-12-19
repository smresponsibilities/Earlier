import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { createRawCdpTransport, launchRawSignedChromium } from '../smoke/raw-signed-chromium.mjs';

const args=process.argv.slice(2);
const variant=args[0], engine=args[1];
assert(['option-a-all-urls','option-b-tab-capture'].includes(variant));
assert(['chromium','edge'].includes(engine));
assert.equal(process.env.GITHUB_ACTIONS,'true','Run only on a dedicated hosted CI runner');
assert(process.env.RUNNER_TEMP&&process.env.OUT&&/^[0-9a-f]{40}$/.test(process.env.EXPECTED_SHA||''));
const sha=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
assert.equal(sha,process.env.EXPECTED_SHA);
const isA=variant==='option-a-all-urls';
const fixturePregranted=process.env.EARLIER_LOOPBACK_DIAGNOSTIC==='1';
assert(!fixturePregranted||isA,'Loopback permission diagnostic belongs to Variant A only');
const runStem=engine+'-'+process.platform+'-'+variant;
if(fixturePregranted){
  const previous=await readFile(join(process.env.OUT,runStem+'.json'),'utf8').then(JSON.parse).catch(()=>null);
  if(previous?.sha!==sha||previous?.phase!=='host-consent'||previous?.status!=='BLOCKED'){
    console.log('Loopback diagnostic not run: no exact-head blocked native consent receipt.');
    process.exit(0);
  }
}
const pkgs=new URL('../../.test-tools/node_modules/',import.meta.url);
const {build}=await import(new URL('esbuild/lib/main.js',pkgs));
const {chromium}=await import(new URL('playwright/index.mjs',pkgs));
const here=fileURLToPath(new URL('.',import.meta.url));
const root=await mkdtemp(join(tmpdir(),'earlier-capture-ab-'));
const profile=await mkdtemp(join(tmpdir(),'earlier-capture-ab-profile-'));
const dist=join(root,'extension');
const path=join(process.env.OUT,runStem+(fixturePregranted?'-loopback-diagnostic':'')+'.json');
const manifest={
  manifest_version:3,
  name:'Earlier Synthetic Capture Fixture',
  version:'0.0.1',
  permissions:isA?['offscreen']:['activeTab','offscreen','tabCapture'],
  ...(isA ? (fixturePregranted?{host_permissions:['http://127.0.0.1/*','http://localhost/*']}:
    {host_permissions:[],optional_host_permissions:['<all_urls>'],optional_permissions:['idle']}) : {}),
  background:{service_worker:'worker.js'},
  action:{default_title:'Earlier disposable capture fixture'},
  commands:{_execute_action:{suggested_key:{default:'Ctrl+Shift+Y'}}},
  content_security_policy:{extension_pages:"script-src 'self'; object-src 'none'; worker-src 'self'; connect-src 'none'"},
  incognito:'not_allowed',
};
const results={schema:1,sha,engine,platform:process.platform,variant:fixturePregranted?'option-a-loopback-diagnostic':variant,
  consentMode:fixturePregranted?'test-fixture-pregranted-for-race-measurement':'native-or-action-consent',scope:'synthetic-loopback-only',
  manifest, phase:'fixture', status:'BLOCKED', race:[], coverage:[], diagnostics:{}};
const record=(key,value)=>results.diagnostics[key]=value;
const phase=label=>{results.phase=label; console.log('Spike phase:',label);};
let launched, main, control, worker, networkAttempts=0, networksObserved=0, proxyHits=0, netControl=null;
const watcher=[];
const observed=new Set();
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
async function buildSpike(config,manifestValue=manifest,output=dist) {
  await mkdir(output);
  await writeFile(join(output,'manifest.json'),JSON.stringify(manifestValue));
  await build({entryPoints:{worker:join(here,'worker.js'),offscreen:join(here,'offscreen.js'),'vault-worker':fileURLToPath(new URL('../../packages/storage/src/vault-worker.ts',import.meta.url))},
    outdir:output,bundle:true,format:'iife',platform:'browser',minify:true,logLevel:'warning',tsconfigRaw:{},logOverride:{'empty-import-meta':'silent'},
    banner:{js:'globalThis.spikeConfig='+JSON.stringify(config)+';'}});
  await writeFile(join(output,'offscreen.html'),'<!doctype html><script src="offscreen.js"></script>');
  await writeFile(join(output,'consent.html'),'<!doctype html><title>Earlier Synthetic Controls</title><button>Request synthetic fixture permissions</button><output></output><script src="consent.js"></script>');
  await writeFile(join(output,'consent.js'),String.raw`document.querySelector('button').onclick=async e=>{
    if(!e.isTrusted||!navigator.userActivation.isActive)return;
    const out=document.querySelector('output');
    out.value='waiting';
    const request=chrome.runtime.getManifest().name==='Earlier Synthetic Permission Probe'
      ? {permissions:['tabCapture']} : {origins:['<all_urls>']};
    try {out.value=await chrome.permissions.request(request)?'granted':'not-granted';}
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
  if(engine==='edge') {
    // Only this throwaway profile; never configure the OS or installed Edge.
    const pref=join(profile,'Default');
    await mkdir(pref);
    await writeFile(join(pref,'Preferences'),JSON.stringify({proxy:{mode:'fixed_servers',server:origin,bypass_list:'<-loopback>;127.0.0.1;localhost'}}));
    const p=await launchRawSignedChromium(profile,dist,'edge');
    return {...p,cd:p.browser,close:p.browser.close,signed:true};
  }
  const child=spawn(chromium.executablePath(),['--user-data-dir='+profile,'--remote-debugging-pipe',
    '--enable-unsafe-extension-debugging','--no-first-run','--no-default-browser-check','--disable-background-networking',
    ...(process.platform==='linux'?['--no-sandbox']:[]),'--disable-sync','--disable-quic','--start-maximized','--proxy-server='+origin,
    '--proxy-bypass-list=<-loopback>;127.0.0.1;localhost','about:blank'],{stdio:['ignore','ignore','ignore','pipe','pipe']});
  const cd=createRawCdpTransport(child.stdio[3],child.stdio[4]);
  const exited=once(child,'exit').catch(()=>{});
  child.on('error',cd.finish);
  const close=async()=>{
    await cd.send('Browser.close').catch(()=>{});
    await Promise.race([exited,sleep(2500)]);
    if(child.exitCode===null) child.kill();
    cd.finish();
  };
  try {
    const {product}=await cd.send('Browser.getVersion');
    const {id}=await cd.send('Extensions.loadUnpacked',{path:dist});
    assert.match(id,/^[a-p]{32}$/);
    return {cd,close,origin:'chrome-extension://'+id,pid:child.pid,version:product,signed:false,
      executablePath:chromium.executablePath()};
  } catch(e) {await close();throw e;}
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
async function nativeAction(page) {
  await page.focus();
  if(process.platform==='win32') {
    execFileSync('pwsh.exe',['-STA','-NoProfile','-File',fileURLToPath(new URL('./windows-host-consent.ps1',import.meta.url)),
      '-Mode','toolbar','-ExpectedPid',String(launched.pid),'-ExpectedBinary',launched.executablePath],{timeout:15000,windowsHide:true});
  } else {
    assert.equal(x11Owner(),launched.pid,'synthetic browser not active');
    execFileSync('xdotool',['key','--clearmodifiers','ctrl+shift+y'],{timeout:3000});
  }
}
function x11Owner() {
  return Number(execFileSync('xdotool',['getactivewindow','getwindowpid'],{encoding:'utf8',timeout:3000}).trim());
}
async function clickRequest(page) {
  await page.focus();
  const pt=await page.evalOn("(()=>{const r=document.querySelector('button').getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()");
  for(const type of ['mousePressed','mouseReleased'])await page.send('Input.dispatchMouseEvent',{type,...pt,button:'left',clickCount:1});
}
async function nativeGrant(promptTitle='Earlier Synthetic Capture Fixture') {
  if(process.platform==='win32') {
    const helper=fileURLToPath(new URL('./windows-host-consent.ps1',import.meta.url));
    try {
      const proof=execFileSync('pwsh.exe',['-STA','-NoProfile','-File',helper,'-ExpectedPid',String(launched.pid),
        '-ExpectedBinary',launched.executablePath,'-Mode','grant'],{encoding:'utf8',timeout:18000,windowsHide:true,stdio:['ignore','pipe','pipe']});
      return JSON.parse(proof);
    } catch(e) {
      const diagnostic=String(e?.stderr??'').split(/\r?\n/).map(l=>l.trim()).find(l=>/^EARLIER_CONSENT_(?:NO_FOREGROUND|NO_WARNING|NO_ATTESTED_ACTIONS|FOCUS_CHANGED)$/.test(l));
      const failure=diagnostic?.slice('EARLIER_CONSENT_'.length).toLowerCase().replaceAll('_','-')??'helper-unclassified';
      record('windowsHostConsentFailure',failure);
      throw new Error('windows-native-consent-'+failure);
    }
  }
  const screen=join(root,'consent.png');
  for(let i=0;i<5;i++) {
    await sleep(380);
    if(x11Owner()!==launched.pid) continue;
    execFileSync('import',['-window','root',screen],{timeout:3000});
    const tsv=execFileSync('tesseract',[screen,'stdout','--psm','11','tsv'],{encoding:'utf8',timeout:5500});
    const words=tsv.trim().split('\n').slice(1).map(x=>x.split('\t')).filter(row=>row[0]==='5'&&row[11]);
    const plain=words.map(w=>w[11].replace(/[^a-z]/gi,'')).filter(Boolean).join(' ').toLowerCase();
    const warning=/read and change all your data on (?:all websites|the websites you visit)/.test(plain);
    const title=plain.includes(promptTitle.toLowerCase());
    const accept=words.filter(w=>/^allow$/i.test(w[11]));
    const deny=words.filter(w=>/^deny$/i.test(w[11]));
    record('x11HostConsentAttestation',{expectedTitle:title,allSitesWarning:warning,allowCount:Math.min(accept.length,3),denyCount:Math.min(deny.length,3)});
    if(!warning||!title||accept.length!==1||deny.length!==1)continue;
    const box=accept[0];
    if(x11Owner()!==launched.pid)throw new Error('x11-prompt-owner-changed');
    execFileSync('xdotool',['mousemove',String(Number(box[6])+Math.floor(Number(box[8])/2)),
      String(Number(box[7])+Math.floor(Number(box[9])/2)),'click','1'],{timeout:3000});
    return {nativeWarningAndTwoActions:true, nativeDecisionPointer:true, transport:'X11-OCR'};
  }
  throw new Error('x11-native-consent-not-attested');
}
const call=(expr)=>worker.evalOn('globalThis.spike.'+expr);
const durable=async()=>{const v=await call('inspect()');assert(v&&Number.isInteger(v.rows)&&v.rows===v.files&&v.originOnly,'vault-readback-mismatch');return v;};
const last=(base,result)=>{if(result?.reason!==base)throw new Error('expected-'+base+'-got-'+String(result?.reason||'none'));};
const begin=async(page)=>{await nativeAction(page);await until(()=>call('state()'),v=>v?.setup==='ready'&&v.active,'native-action-did-not-start');};
const pauseMs=isA?1600:5150;
async function paint(page,fixtureRoute) {
  await page.go(fixtureRoute);
  await page.focus();
  await page.evalOn('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
}
async function permissionMetadata(runOptionalPrompt=false) {
  const folder=join(root,runOptionalPrompt?'optional-permission-verdict':'permission-warnings');
  const optional={...manifest,name:'Earlier Synthetic Permission Probe',permissions:['management','offscreen','activeTab'],
    optional_permissions:['tabCapture']};
  delete optional.commands;
  delete optional.action;
  await buildSpike({variant,origin,otherOrigin:excluded,fixtureKey},optional,folder);
  let id;
  try { ({id}=await launched.cd.send('Extensions.loadUnpacked',{path:folder})); }
  catch { return {verdict:'unknown',optionalManifestLoad:'cdp-rejected'}; }
  if(!id) return {verdict:'unknown',optionalManifestLoad:'missing-addon-id'};
  const page=await openPage('chrome-extension://'+id+'/consent.html');
  try {
    const warnA={...manifest,permissions:['offscreen'],optional_permissions:['idle'],optional_host_permissions:['<all_urls>']};
    const warnB={...manifest,permissions:['activeTab','offscreen','tabCapture']};
    delete warnB.optional_host_permissions;
    delete warnB.optional_permissions;
    delete warnB.host_permissions;
    const expr='Promise.all('+JSON.stringify([warnA,warnB])+'.map(m=>chrome.management.getPermissionWarningsByManifest(JSON.stringify(m))))';
    const warnings=await page.evalOn(expr);
    // Do not open a second browser permission dialog before the measured
    // suite: on Chromium/X11 the native modal outlived its render target.
    const declarationRetained=await page.evalOn("(chrome.runtime.getManifest().optional_permissions??[]).includes('tabCapture')");
    let verdict='runtime-consent-not-measured-in-this-lane', optionalGrant=null, consentProof=null;
    if(runOptionalPrompt) {
      await clickRequest(page);
      const read=()=>page.evalOn("document.querySelector('output').value");
      await until(read,x=>x==='waiting'||['rejected','not-granted','granted'].includes(x),'optional-permission-request-not-observed');
      let terminal=await until(read,x=>['rejected','not-granted','granted'].includes(x),'optional-consent-pending',500).catch(()=>null);
      if(!terminal) {
        consentProof=await nativeGrant('Earlier Synthetic Permission Probe').catch(()=>null);
        if(consentProof)terminal=await until(read,x=>['rejected','not-granted','granted'].includes(x),'optional-consent-not-returned',2500).catch(()=>null);
      }
      optionalGrant=await page.evalOn("chrome.permissions.contains({permissions:['tabCapture']}).catch(()=>false)");
      verdict=terminal==='rejected'?'browser-rejected-optional-request':terminal==='granted'&&optionalGrant?'runtime-optional-grant-confirmed':terminal??'optional-prompt-not-attested';
      if(optionalGrant) await page.evalOn("chrome.permissions.remove({permissions:['tabCapture']})");
    }
    return {optionalManifestLoad:'loaded',declarationRetained,verdict,optionalGrant,consentProof,installWarningCountA:Array.isArray(warnings?.[0])?warnings[0].length:null,
      installWarningCountB:Array.isArray(warnings?.[1])?warnings[1].length:null,
      installWarningsA:Array.isArray(warnings?.[0])?warnings[0]:null,
      installWarningsB:Array.isArray(warnings?.[1])?warnings[1]:null};
  } finally { await page.close(); }
}
const quantile=(ns,p)=>ns.length?[...ns].sort((a,b)=>a-b)[Math.min(ns.length-1,Math.ceil(p*ns.length)-1)]:null;
try {
  fixture.listen(0,'127.0.0.1');
  await once(fixture,'listening');
  origin='http://127.0.0.1:'+fixture.address().port;
  excluded='http://localhost:'+fixture.address().port;
  await buildSpike({variant,origin,otherOrigin:excluded,fixtureKey,fixturePregranted});
  record('backgroundGzipBytes',gzipSync(await readFile(join(dist,'worker.js'))).length);
  phase('browser');
  launched=await startBrowser();
  record('browser',{version:launched.version,signed:launched.signed});
  phase('worker-bootstrap');
  const wt=await until(targetList,list=>list?.some(t=>t.type==='service_worker'&&t.url===launched.origin+'/worker.js'),'spike-worker-missing');
  worker=await attachTo(launched.cd,wt.find(t=>t.type==='service_worker'&&t.url===launched.origin+'/worker.js').targetId);
  await until(()=>worker.evalOn("typeof globalThis.spike?.ensureOffscreen === 'function'"),Boolean,'fixture-worker-global-not-ready');
  phase('offscreen-bootstrap');
  await call('ensureOffscreen()');
  await until(()=>call('inspect()'),v=>v?.files===0&&v?.rows===0,'fresh-offscreen-vault-not-attested');
  await monitorTargets();
  main=await openPage(route('article'));
  await main.focus();
  phase('network-positive-controls');
  netControl=await networkControls().catch(()=>({attributeSyntheticExtensionRequest:false,proxyIntercepted:null}));
  await main.focus();
  last('off',await call('attempt()'));
  const before=await durable();
  assert.equal(before.rows,0);
  record('freshInstall',{rows:0,framesAcquired:(await call('state()')).acquired,hostGrant:isA?await call('permit()'):null});
  if(fixturePregranted){
    phase('loopback-only-permission-diagnostic');
    const localGrant=await call('permit()'), broadGrant=await call('hasBroad()');
    assert(localGrant===true&&broadGrant===false,'loopback-only-permission-not-attested');
    await paint(main,route('diagram')+'&calibration=1');
    await begin(main);
    const actual=await call("attempt('calibration')");
    if(actual?.reason==='calibration-no-write'){
      assert.equal(actual.magenta,true,'loopback-calibration-invalid');
      const bad=await openPage(route('login'));
      for(let i=0;i<15;i++){
        const kind=i%3===0?'tab-switch':'same-tab-navigation';
        await paint(main,route('article'));
        await sleep(pauseMs);
        const pending=call("attempt('pre-call-race')");
        void pending.catch(()=>{});
        await until(()=>call('held()'),Boolean,'loopback-race-not-armed');
        await paint(kind==='tab-switch'?bad:main,route(i%5===4?'checkout':'login'));
        await sleep(150);
        await call('release()');
        results.race.push({kind,...await pending});
      }
    }
    const observed=await durable();
    assert.equal(observed.rows,0,'loopback-diagnostic-must-not-write');
    record('loopbackOnly',{localGrant,broadGrant,actual,rows:observed.rows});
    await call('stop()');
    results.status='DIAGNOSTIC';
    results.phase='complete-loopback-diagnostic';
  }else{
  if(isA) assert.equal(await call('permit()'),false);
  phase('permission-metadata');
  record('permissionMetadata',await permissionMetadata().catch(()=>({verdict:'probe-unavailable'})));
  await main.focus();
  const baselineMem=await sampleHeap();
  const memory=[baselineMem];
  if(isA) {
    phase('host-consent');
    control=await openPage(launched.origin+'/consent.html');
    await monitorTargets();
    await clickRequest(control);
    await until(()=>control.evalOn("document.querySelector('output').value"),v=>v==='waiting'||v==='granted','trusted-consent-request-missing');
    let proof;
    try { proof=await nativeGrant(); }
    finally {
      const terminal=await control.evalOn("document.querySelector('output').value").catch(()=>null);
      record('hostConsentRequestState',['waiting','granted','not-granted','rejected'].includes(terminal)?terminal:'unknown');
    }
    await until(()=>call('permit()'),Boolean,'host-permission-was-not-granted');
    record('hostConsent',proof);
    await control.close();
  } else {
    record('optionalTabCapture','not-run: actual stream lane uses declared mandatory tabCapture; optional-API exact probe reported separately');
  }
  phase('calibration');
  const calibration=await openPage(route('diagram')+'&calibration=1');
  await begin(calibration);
  await sleep(350);
  const tested=await call("attempt('calibration')");
  last('calibration-no-write',tested);
  assert.equal(tested.magenta,true,'canary-processor-not-sensitive');
  assert.equal((await durable()).rows,0);
  await call("stop('calibration-complete')");
  await calibration.close();
  record('magentaPositiveCalibration',{raw:true,durableRows:0});
  phase('positive-dupe-group');
  await begin(main);
  assert.equal(await call('armScheduledSample()'),true);
  const timed=await until(()=>call('state()'),s=>Boolean(s?.automaticResult),'scheduled-positive-did-not-fire',8500);
  const positive=timed.automaticResult;
  last('kept',positive);
  const measured=[positive.millis];
  const setupMs=(await call('state()')).setupMs??null;
  await sleep(pauseMs);
  const repeated=await call('attempt()');
  last('duplicate',repeated);
  measured.push(repeated.millis);
  const diagram=await openPage(route('diagram'));
  await diagram.focus();
  if(!isA) {
    await until(()=>call('state()'),v=>v&&!v.active,'bound-stream-did-not-stop-on-tab-switch');
    await begin(diagram);
  } else await sleep(pauseMs);
  const distinct=await call('attempt()');
  last('kept',distinct);
  measured.push(distinct.millis);
  const baseline=await durable();
  assert.deepEqual([baseline.rows,baseline.groups],[2,1]);
  record('positive',{first:positive,firstTriggeredByFixtureTimer:true,distinct,duplicates:(await call('state()')).duplicates,durable:baseline});
  phase('protected-excluded');
  const bad=await openPage(route('login'));
  for(const [path,host] of [['login',origin],['checkout',origin],['article',excluded]]) {
    await paint(bad,route(path,host));
    const blocked=await call('attempt()');
    assert(['off','policy'].includes(blocked?.reason),'protected-surface-capture-attempted');
  }
  assert.equal((await durable()).rows,2);
  record('protectedAndExcludedDurableRowsDelta',0);
  phase('canary-races');
  for(let i=0;i<15;i++) {
    const kind=i%3===0?'tab-switch':'same-tab-navigation';
    await paint(main,route('article'));
    if (!isA) await begin(main);
    else await sleep(pauseMs);
    const race=call("attempt('pre-call-race')");
    void race.catch(()=>{});
    await until(()=>call('held()'),Boolean,'race-rendezvous-not-entered');
    const victim=kind==='tab-switch'?bad:main;
    await paint(victim,route(i%5===4?'checkout':'login'));
    await sleep(150);
    await call('release()');
    const actual=await race;
    assert(['post-denied','stream-ended'].includes(actual?.reason),'race-did-not-execute-expected-path');
    results.race.push({kind,...actual});
    assert.equal((await durable()).rows,2,'race-persisted-extra-row');
    memory.push(await sampleHeap());
  }
  phase('kill-switches');
  await paint(main,route('article'));
  if(isA) {
    await sleep(pauseMs);
    const onPause=call("attempt('post-sample-race')");
    void onPause.catch(()=>{});
    await until(()=>call('held()'),Boolean,'pause-rendezvous-not-entered');
    await call("stop('pause')");
    await call('release()');
    last('post-denied',await onPause);
    last('off',await call('attempt()'));
    assert.equal((await durable()).rows,2,'pause-persisted-extra-row');
    record('pause',{durableDelta:0,nextAttemptOff:true});
    await begin(main);
  }
  if(!isA) await begin(main);
  else await sleep(pauseMs);
  const inflight=call("attempt('post-sample-race')");
  void inflight.catch(()=>{});
  await until(()=>call('held()'),Boolean,'stop-rendezvous-not-entered');
  if(isA) {
    const page=await openPage(launched.origin+'/consent.html');
    assert.equal(await page.evalOn("chrome.permissions.remove({origins:['<all_urls>']})"),true,'revocation-not-applied');
    await page.close();
    await until(()=>call('state()'),v=>v&&!v.active,'permission-revoke-did-not-stop');
  } else {
    await call("stop('explicit')");
    assert.equal((await call('streamLive()'))?.live,false);
  }
  await main.focus();
  await call('release()');
  last('post-denied',await inflight);
  last('off',await call('attempt()'));
  if(!isA) {
    await begin(main);
    await main.close();
    await until(()=>call('state()'),v=>v&&!v.active,'tab-close-did-not-stop');
    assert.equal((await call('streamLive()'))?.live,false,'live-media-after-close');
  }
  const ending=await durable();
  assert.deepEqual([ending.rows,ending.magentaPersistedToDisk],[2,0]);
  record('kill',{postKillFrames:ending.rows-baseline.rows,permissionRevoked:isA?!await call('permit()'):null,liveB:ending.live});
  await monitorTargets();
  assert.equal(networkAttempts,0,'extension-attributed-outbound-network');
  const peak=role=>Number.isFinite(baselineMem[role])?Math.max(...memory.map(m=>m[role]).filter(Number.isFinite))-baselineMem[role]:null;
  const raceLatencies=results.race.map(x=>x.millis).filter(Number.isFinite);
  record('performance',{sessionSetupMs:setupMs,raceAcquisitionP50Ms:quantile(raceLatencies,.5),raceAcquisitionP95Ms:quantile(raceLatencies,.95),raceLatencySampleCount:raceLatencies.length,workerHeapSamplePeakDelta:peak('worker'),rendererHeapSamplePeakDelta:peak('renderer'),offscreenHeapSamplePeakDelta:peak('offscreen'),heapSampleCount:memory.length,p50AcquisitionMs:quantile(measured,.5),
    p95AcquisitionMs:quantile(measured,.95),latencySampleCount:measured.length});
  record('finalVault',ending);
  results.magentaPersistedToDisk=ending.magentaPersistedToDisk;
  phase('optional-consent-isolated-after-capture');
  record('optionalRuntime',await permissionMetadata(true).catch(()=>({verdict:'optional-runtime-probe-unattested'})));
  results.status=netControl.attributeSyntheticExtensionRequest&&netControl.proxyIntercepted?'MEASURED':'PARTIAL';
  if(results.status==='PARTIAL'){results.failure='network-positive-control-not-observed';process.exitCode=1;}
  results.phase='complete';
  }
} catch(e) {
  const input=String(e?.message||'');
  // Never include raw CDP errors, browser data, URL, local OS paths, or pixels.
  results.failure=/^[a-z0-9 -]{1,110}$/.test(input)?input:'redacted-unclassified-fixture-error';
  if(['ENOENT','EACCES','EPERM','EADDRINUSE','ECONNREFUSED','ETIMEDOUT'].includes(e?.code))record('fixtureErrorCode',e.code);
  process.exitCode=1;
} finally {
  results.magentaAcquiredInRam=results.race.length?results.race.filter(x=>x.magenta===true).length:null;
  results.rawFramesSampledInRaces=results.race.filter(x=>typeof x.magenta==='boolean').length;
  results.racesCompleted=results.race.length;
  record('network',{attributedRequestCount:networksObserved&&netControl?.attributeSyntheticExtensionRequest?networkAttempts:null,positiveControl:netControl,monitoredCdpTargets:networksObserved,
    nonForwardingProxyAttested:netControl?.proxyIntercepted===true,proxyTripsUnattributed:proxyHits});
  for(const terminate of watcher)terminate();
  await launched?.close().catch(()=>{});
  fixture.closeAllConnections();
  await new Promise(resolve=>fixture.close(resolve));
  await rm(profile,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
  await rm(root,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
  await mkdir(process.env.OUT,{recursive:true});
  await writeFile(path,JSON.stringify(results,null,2)+'\n');
  console.log(JSON.stringify(results));
}
