import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { launchRawSignedChromium } from '../smoke/raw-signed-chromium.mjs';

const [engine,scenario]=process.argv.slice(2);
assert.equal(process.platform,'win32');
assert.equal(process.env.GITHUB_ACTIONS,'true');
assert(['chrome','edge'].includes(engine)&&['deny','allow'].includes(scenario));
const sha=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
assert(/^[0-9a-f]{40}$/.test(sha)&&sha===process.env.EXPECTED_SHA);
assert(process.env.OUT);
const source=fileURLToPath(new URL('../../apps/extension/.output/'+engine+'-mv3/',import.meta.url));
const profile=await mkdtemp(join(tmpdir(),'earlier-bounded-session-profile-'));
const work=await mkdtemp(join(tmpdir(),'earlier-bounded-session-package-'));
const dist=join(work,'extension'), fixtureKey=randomUUID();
const result={schema:1,sha,browser:engine,scenario,phase:'packaged-fixture',status:'BLOCKED',
  productionManifestsUnchanged:true,shortcutOnlyFixtureDiff:false,nonSyntheticNetworkBlocked:false,
  nativeConsent:null,network:null,positive:null,races:[],explicitStop:null,workerKill:null,
  rawBrowserMediaBuffer:'NOT MEASURED',physicalWindows:false};
const phase=name=>{result.phase=name;console.log('Bounded session:',name);};
let launched, observer, activeMonitor, networkAttempts=0, monitorFault=false, proxyHits=0;
let origin, alternate, crossOrigin, sameTab, protectedTab, otherWindow, sawOffscreen=false;
const stopWatchers=[], monitored=new Set(), observedKinds=new Set();
const grantLabel='Allow tab capture',startLabel='Start 10-minute tab session',stopLabel='Stop session now';
function fixtureRequest(req,res){
  const raw=req.url??'';
  if(/^https?:\/\//i.test(raw)){proxyHits++;res.writeHead(502).end();return;}
  const request=new URL(raw,'http://127.0.0.1');
  if(req.method!=='GET'||!['127.0.0.1','localhost'].includes((req.headers.host??'').split(':')[0])||
     !['article','diagram','login','checkout'].includes(request.pathname.slice(1))||request.searchParams.get('key')!==fixtureKey){
    res.writeHead(404).end();return;
  }
  const protectedRoute=['/login','/checkout'].includes(request.pathname)||req.headers.host.startsWith('localhost:');
  const pattern=protectedRoute?'body{background:#ff00ff}':
    'body{background:linear-gradient(90deg,#111,#eee)}.variant-b body{background:linear-gradient(90deg,#eee,#111)}';
  res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','content-security-policy':"default-src 'none'; style-src 'unsafe-inline'"});
  res.end('<!doctype html><title>Earlier isolated session fixture</title><style>body,html{height:100%;margin:0}'+pattern+'</style>');
}
const fixture=createServer(fixtureRequest), crossFixture=createServer(fixtureRequest);
crossFixture.on('clientError',(_error,socket)=>socket.destroy());
fixture.on('connect',(_req,socket)=>{proxyHits++;socket.on('error',()=>{});socket.destroy();});
fixture.on('clientError',(_error,socket)=>socket.destroy());

async function until(read,valid,label,budget=10000){
  const end=Date.now()+budget;
  do{let answer;try{answer=await read();}catch{}if(valid(answer))return answer;await wait(90);}while(Date.now()<end);
  throw new Error(label);
}
const route=(name,host=origin)=>host+'/'+name+'?key='+fixtureKey;
const opts={permissions:['tabCapture']};
const targets=()=>launched.browser.send('Target.getTargets').then(x=>x.targetInfos);
function call(page,fn,...args){return page.evaluate('('+fn.toString()+')('+args.map(x=>JSON.stringify(x)).join(',')+')');}
const permission=()=>call(observer,opts=>chrome.permissions.contains(opts),opts);
async function info(page){
  return call(page,()=>({focused:document.hasFocus(),visible:document.visibilityState==='visible'}));
}
async function attach(targetId){
  const {sessionId}=await launched.browser.send('Target.attachToTarget',{targetId,flatten:true});
  const send=(method,params)=>launched.browser.send(method,params,sessionId);
  return {targetId,send,waitForEvent:(method,opts)=>launched.browser.waitForEvent(method,{...opts,sessionId}),
    async evaluate(expression){
      const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
      assert(!r.exceptionDetails,'scoped-evaluation-failed');return r.result.value;
    }};
}
async function digestTree(dir,sub=''){
  const found=[];
  for(const entry of (await readdir(join(dir,sub),{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
    const path=join(sub,entry.name);
    if(entry.isDirectory())found.push(...await digestTree(dir,path));
    else {
      assert(entry.isFile(),'unexpected package entry');
      if(path!=='manifest.json')found.push([path,createHash('sha256').update(await readFile(join(dir,path))).digest('hex')]);
    }
  }
  return found;
}
async function prepare(){
  await cp(source,dist,{recursive:true});
  const path=join(dist,'manifest.json');
  const manifest=JSON.parse(await readFile(path,'utf8'));
  assert.deepEqual((manifest.permissions??[]).sort(),['activeTab','offscreen','scripting','storage']);
  assert(manifest.optional_permissions?.includes('tabCapture')&&!(manifest.permissions??[]).includes('tabCapture'));
  // Tier 2 (T-31) declares optional host origins; they are only ever held
  // behind an explicit runtime request, so the declaration is pinned here
  // while mandatory scope-wide access stays banned.
  assert.deepEqual((manifest.optional_host_permissions??[]).sort(),['http://*/*','https://*/*']);
  for(const name of ['host_permissions','content_scripts','externally_connectable'])
    assert(!(manifest[name]?.length??Boolean(manifest[name])),'scope-not-local-'+name);
  assert.match(manifest.content_security_policy?.extension_pages??'',/connect-src 'none'/);
  assert.equal(manifest.action.default_popup,'popup.html');assert(!manifest.commands?._execute_action);
  const copy=structuredClone(manifest);
  copy.commands={...copy.commands,_execute_action:{suggested_key:{default:'Ctrl+Shift+Y'}}};
  const check=structuredClone(copy);delete check.commands._execute_action;
  if(!manifest.commands)delete check.commands;
  assert.deepEqual(check,manifest);
  await writeFile(path,JSON.stringify(copy));
  const pristine=await digestTree(source), actual=await digestTree(dist);
  assert.deepEqual(actual,pristine);
  result.shortcutOnlyFixtureDiff=true;
  result.packagePayloadSha256=createHash('sha256').update(JSON.stringify(actual)).digest('hex');
  result.backgroundPayload=manifest.background.service_worker;
}
function native(mode){
  const file=fileURLToPath(new URL('./windows-input.ps1',import.meta.url));
  const warning=result.installWarningComparison;
  const labels=(warning?.hypotheticalMandatoryTabCapture??[]).filter(x=>!warning.optionalOnlyTabCapture.includes(x));
  const warningArgs=labels.length?['-MeasuredWarningJson',JSON.stringify(labels)]:[];
  try{
    const raw=execFileSync('pwsh.exe',['-STA','-NoProfile','-NonInteractive','-File',file,
      '-ExpectedPid',String(launched.pid),'-ExpectedBinary',launched.executablePath,'-Engine',engine,'-Mode',mode,...warningArgs],
    {encoding:'utf8',timeout:28000,windowsHide:true,stdio:['ignore','pipe','pipe']});
    return raw.trim()?JSON.parse(raw.trim()):null;
  }catch(error){
    const message=String(error.stderr??'');
    const tag=message.match(/EARLIER_CONSENT_(NO_FOREGROUND|NO_WARNING|NO_ATTESTED_ACTIONS|FOCUS_CHANGED)/)?.[1];
    const peer=message.match(/EARLIER_EDGE_ENUM ([^\n\r]+)/)?.[1];
    if(peer)try{result.ownedPromptWindowEnums=JSON.parse(peer);}catch{}
    if(tag)result.nativeFailure=tag;
    throw new Error('native-input-not-attested');
  }
}
const popupTargets=async()=> (await targets()).filter(t=>t.url===launched.origin+'/popup.html'&&t.type!=='service_worker');
async function openPopup(page){
  await page.bringToFront();
  await until(()=>info(page),x=>x?.focused&&x.visible,'synthetic-parent-not-focused');
  assert.equal((await popupTargets()).length,0,'old-toolbar-popup');
  native('toolbar');
  const popup=await until(popupTargets,x=>x?.length===1,'native-popup-target-not-found');
  const handle=await attach(popup[0].targetId);
  await until(()=>info(handle),x=>x?.focused&&x.visible,'native-popup-not-focused');
  return handle;
}
async function endPopup(parent){
  if((await popupTargets()).length){
    await parent.bringToFront().catch(()=>{});
    if((await popupTargets()).length)native('close');
  }
  await until(popupTargets,x=>Array.isArray(x)&&x.length===0,'native-popup-did-not-close');
}
async function uiClick(page,label,region,requireNativePopup=false){
  const binding='earlierGateClick_'+randomUUID().replaceAll('-','');
  if(requireNativePopup){
    await page.send('Runtime.enable');
    await page.send('Runtime.addBinding',{name:binding});
  }
  const point=await until(()=>call(page,(label,region,requireNativePopup,binding)=>{
    const root=document.querySelector(region);
    if(!root||!document.hasFocus()||document.visibilityState!=='visible')return false;
    if(requireNativePopup&&
      !(chrome.extension.getViews({type:'popup'}).some(view=>view===window)))return false;
    const found=[...root.querySelectorAll('button')].filter(e=>e.textContent.trim()===label&&e.getClientRects().length&&!e.disabled&&!e.hidden);
    if(found.length!==1)return false;
    const node=found[0];
    node.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
    const box=node.getBoundingClientRect(),x=box.left+box.width/2,y=box.top+box.height/2;
    if(!node.contains(document.elementFromPoint(x,y)))return false;
    if(requireNativePopup){
      node.focus({preventScroll:true});
      if(document.activeElement!==node||!document.hasFocus())return false;
    }
    window.__boundedGateTrusted={trusted:0,active:0};
    if(requireNativePopup){
      window.__boundedGateArmedNode=node;
      window.__boundedGateListeners?.abort();
      window.__boundedGateListeners=new AbortController();
      window.__boundedGateNativeKeys={down:0,up:0,onControl:0};
      // Record before product listeners request consent or hide the focused button.
      // Enter's native click may be dispatched on keydown and transfer focus before keyup.
      for(const [eventType,field] of [['keydown','down'],['keyup','up']]){
        window.addEventListener(eventType,event=>{
          if(event.isTrusted&&event.code==='Enter'&&!event.repeat){
            window.__boundedGateNativeKeys[field]++;
            if(field==='down'&&event.target===node)window.__boundedGateNativeKeys.onControl++;
          }
        },{capture:true,signal:window.__boundedGateListeners.signal});
      }
    }
    function observeClick(e){
      if(!e.isTrusted||!node.contains(e.target))return;
      window.__boundedGateTrusted.trusted++;
      if(navigator.userActivation.isActive)window.__boundedGateTrusted.active++;
      // Emit scalar evidence before production opens browser chrome, which can
      // destroy or suspend the action popup and its JS fields immediately.
      if(requireNativePopup)window[binding](JSON.stringify({
        click:{...window.__boundedGateTrusted},keys:{...window.__boundedGateNativeKeys},
        hasFocus:document.hasFocus(),visible:document.visibilityState==='visible',
        armedStillFocused:document.activeElement===node,
      }));
    }
    if(requireNativePopup)window.addEventListener('click',observeClick,{capture:true,signal:window.__boundedGateListeners.signal});
    else node.addEventListener('click',observeClick,{capture:true,once:true});
    return {x,y};
  },label,region,requireNativePopup,binding),Boolean,'verified-visible-control-missing-'+label);
  let activationEvent;
  if(requireNativePopup){
    assert.equal(await call(page,()=>{
      const node=window.__boundedGateArmedNode;
      return document.hasFocus()&&document.visibilityState==='visible'&&document.activeElement===node&&
        node?.isConnected&&!node.disabled&&window.__boundedGateTrusted?.trusted===0;
    }),true,'native-control-focus-lost-before-os-key');
    activationEvent=page.waitForEvent('Runtime.bindingCalled',{
      predicate:event=>event.name===binding,timeout:9000,
    }).then(event=>JSON.parse(event.payload)).catch(()=>null);
    const token=native('popup-enter');
    assert(token?.verifiedForegroundNativeEnter&&token.nativeInputEvents===2,'os-popup-control-input-not-attested');
  }else{
    await page.send('Input.dispatchMouseEvent',{...point,type:'mousePressed',button:'left',buttons:1,clickCount:1});
    await page.send('Input.dispatchMouseEvent',{...point,type:'mouseReleased',button:'left',buttons:0,clickCount:1});
  }
  const observed=()=>call(page,()=>({
    click:window.__boundedGateTrusted??null,keys:window.__boundedGateNativeKeys??null,
    hasFocus:document.hasFocus(),visible:document.visibilityState==='visible',
    armedStillFocused:!!window.__boundedGateArmedNode&&document.activeElement===window.__boundedGateArmedNode,
  }));
  let evidence;
  try {
    evidence=requireNativePopup?await activationEvent:
      await until(observed,v=>v?.click?.trusted===1&&v.click.active===1,'one-trusted-activated-click-not-seen');
    assert(evidence?.click?.trusted===1&&evidence.click.active===1,'one-trusted-activated-click-not-seen');
    if(requireNativePopup)assert(evidence.keys?.down===1&&evidence.keys.onControl===1&&evidence.keys.up<=1&&
      evidence.hasFocus&&evidence.visible&&evidence.armedStillFocused,'verified-native-popup-key-count');
    result.controlActivation={kind:requireNativePopup?'os-enter-scancode':'scoped-cdp-mouse',bindingEvidence:evidence};
  } catch(error){
    result.controlActivation={kind:requireNativePopup?'os-enter-scancode':'scoped-cdp-mouse',
      bindingEvidence:evidence??null,observed:await observed().catch(()=>null),
      originalPopupPresent:requireNativePopup?(await popupTargets().catch(()=>[])).some(t=>t.targetId===page.targetId):null,
      optionalPermissionPresent:await permission().catch(()=>null)};
    throw error;
  } finally {
    if(requireNativePopup)await page.send('Runtime.removeBinding',{name:binding}).catch(()=>{});
  }

}
const sessionText=page=>call(page,()=>document.querySelector('#popup-foreground-session')?.textContent??'');
const sessionStatus=page=>call(page,async()=>{
  const rows=await chrome.runtime.getContexts({contextTypes:['POPUP'],documentUrls:[location.href]});
  if(rows.length!==1)return null;
  return chrome.runtime.sendMessage({kind:'foreground-session/status',popupDocumentId:rows[0].documentId});
});
async function begin(parent,{decision='grant',requirePrompt=false}={}){
  const gatePhase=result.phase;
  phase(gatePhase+'-toolbar-open');
  const permissionNeeded=!await permission();
  // Browser kTabCaptureForTab is minted on a native toolbar invocation after
  // runtime consent. An activeTab grant cached before consent is not upgraded.
  // Exercise the real grant on a disposable fixture tab, then start via a
  // separate native action on the untouched target tab. Deny remains same-tab.
  const consentTab=permissionNeeded&&decision==='grant'?await launched.browser.newPage(route('article')):parent;
  let popup=await openPopup(consentTab);
  let proof=null;
  if(permissionNeeded){
    const beforeGrant=await vault();
    phase(gatePhase+'-permission-os-key');
    await uiClick(popup,grantLabel,'#popup-foreground-session',true);
    if(requirePrompt)result.nativeConsentControl=result.controlActivation;
    phase(gatePhase+'-native-consent');
    if(!requirePrompt&&await until(permission,Boolean,'remembered-permission-pending',1200).catch(()=>false)){
      proof={rememberedAfterEarlierNativeGrant:true};
    }else{
      proof=native(decision);
      assert(proof?.nativeWarningAndTwoActions&&proof.exactPromptActionFocused&&proof.nativeDecisionKey,'browser-prompt-not-attested');
    }
    if(requirePrompt)result.nativeConsent=proof;
    const survived=(await popupTargets()).some(t=>t.targetId===popup.targetId);
    if(requirePrompt)result.originalPopupSurvivedNativeDecision=survived;
    await until(permission,p=>p===(decision==='grant'),'native-permission-result-not-observed');
    assert.equal((await tracks()).live,0,'permission-alone-started-a-live-track');
    stable(beforeGrant,await vault());
    if(decision==='deny'&&!survived)popup=await openPopup(parent);
    if(decision==='deny'){
      await until(()=>sessionText(popup),s=>typeof s==='string'&&(
        s.includes('Permission not granted')||s.includes(grantLabel)),'denial-state-not-visible');
      phase(gatePhase);return popup;
    }
    if(requirePrompt){
      if(!survived)popup=await openPopup(consentTab);
      phase(gatePhase+'-cached-tab-grant');
      await uiClick(popup,startLabel,'#popup-foreground-session',true);
      let cached;
      try {
        cached=await until(()=>sessionStatus(popup),s=>s?.status==='running'||
          (s?.status==='off'&&s.startStage==='stream-id'&&s.reason==='fresh-toolbar-tab'),'cached-tab-grant-outcome-not-attested',4500);
      } catch(error) {
        const state=await sessionStatus(popup).catch(()=>null);
        result.cachedTabGrant={outcome:'unattested',reason:state?.reason??null,startStage:state?.startStage??null,permissionPresent:await permission()};
        throw error;
      }
      assert.equal(cached.reason,'fresh-toolbar-tab','cached tab unexpectedly became stream-capable; re-evaluate browser behavior');
      assert.equal(await permission(),true,'browser-refused-target-revoked-dormant-permission');
      assert.equal((await tracks()).live,0,'browser-refused-target-started-track');
      stable(beforeGrant,await vault());
      result.cachedTabGrant={outcome:'browser-rejected-pre-consent-tab-grant',startStage:cached.startStage,
        permissionRetained:true,zeroTracks:true,rowsUnchanged:true};
      result.permissionBeforeFreshStart={present:true,zeroTracks:true,rowsUnchanged:true};
    }
    if(survived||requirePrompt)await endPopup(consentTab);
    await consentTab.close();
    popup=await openPopup(parent);
  }else assert(decision==='grant'&&!requirePrompt,'unexpected-existing-grant-for-native-decision');
  phase(gatePhase+'-fresh-start-os-key');
  await uiClick(popup,startLabel,'#popup-foreground-session',true);
  try {
    const observed=await until(async()=>{
      if(!(await popupTargets()).some(t=>t.targetId===popup.targetId))
        return (await tracks()).live===1&&await permission()?'browser-closed-popup-with-live-track':null;
      return (await sessionText(popup)).includes('Recording this tab')?'original-popup-visible':null;
    },Boolean,'actual-recording-not-visible');
    // Browser UI can dismiss the original action popup when its native
    // recording indicator appears. Require a real live video track before
    // reopening via the OS toolbar; never click Start again or reuse consent.
    if(observed==='browser-closed-popup-with-live-track'){
      popup=await openPopup(parent);
      await until(()=>sessionText(popup),s=>typeof s==='string'&&s.includes('Recording this tab'),'reopened-live-popup-not-visible');
    }
    if(requirePrompt)result.freshStartPopup=observed;
  } catch(error) {
    const state=await sessionStatus(popup).catch(()=>null);
    const status=['off','starting','running','stopping'].includes(state?.status)?state.status:null;
    const popupStage=await call(popup,()=>document.querySelector('#popup-foreground-session')?.dataset.startStage).catch(()=>null);
    const allowedStages=['popup-active-tab','popup-sender-context','popup-request','popup-transport','foreground',
      'permission-check','policy','recovery-marker','offscreen','recheck','stream-id','stream-recheck','badge','media','ready'];
    const startStage=allowedStages.includes(popupStage)?popupStage:allowedStages.includes(state?.startStage)?state.startStage:null;
    const reason=['unavailable','permission-required','not-foreground','restricted','fresh-toolbar-tab','context-changed','expired','limit','explicit','worker-lost','capture-error'].includes(state?.reason)?state.reason:null;
    result.startFailure={status,startStage,reason,permissionPresent:await permission().catch(()=>null),
      popupRetained:(await popupTargets()).some(t=>t.targetId===popup.targetId),tracks:await tracks().catch(()=>null)};
    throw error;
  }
  assert.equal(await permission(),true);
  await until(tracks,x=>x?.live===1&&x.audio===0,'one-real-video-and-zero-audio-not-observed');
  phase(gatePhase);return popup;
}
async function waitOff(){
  await until(async()=>({p:await permission(),tracks:await tracks()}),x=>x?.p===false&&x.tracks?.live===0,'offscreen-track-or-permission-not-cleared');
}
async function tracks(){
  const t=(await targets()).filter(t=>t.url===launched.origin+'/image-offscreen.html');
  if(!t.length)return {live:0,audio:0,absent:true};
  assert.equal(t.length,1,'ambiguous-offscreen-target');
  const v=await attach(t[0].targetId);
  return call(v,()=>{
    const clips=[...document.querySelectorAll('video')].map(x=>x.srcObject).filter(x=>x instanceof MediaStream);
    return {live:clips.flatMap(x=>x.getVideoTracks()).filter(t=>t.readyState==='live').length,
      audio:clips.flatMap(x=>x.getAudioTracks()).length,absent:false};
  });
}
async function videoHealth(){
  const list=(await targets()).filter(t=>t.url===launched.origin+'/image-offscreen.html');
  if(list.length!==1)return {documentPresent:false};
  const page=await attach(list[0].targetId);
  return call(page,()=>{
    const v=document.querySelector('video');
    const track=v?.srcObject instanceof MediaStream?v.srcObject.getVideoTracks()[0]:null;
    return {documentPresent:true,videoPresent:!!v,readyState:v?.readyState??null,width:v?.videoWidth??null,
      height:v?.videoHeight??null,paused:v?.paused??null,trackState:track?.readyState??null,muted:track?.muted??null};
  });
}
async function monitorTargets(){
  for(const t of await targets()){
    if(!t.url.startsWith(launched.origin+'/')||monitored.has(t.targetId)||!['page','service_worker','background_page','other'].includes(t.type))continue;
    monitored.add(t.targetId);
    try{
      const x=await attach(t.targetId);
      await x.send('Network.enable');
      observedKinds.add(t.type);
      if(t.url.endsWith('/image-offscreen.html'))sawOffscreen=true;
      let open=true;stopWatchers.push(()=>{open=false;});
      void(async()=>{
        while(open){
          try{const event=await x.waitForEvent('Network.requestWillBeSent',{timeout:500});
            if(/^https?:\/\//i.test(event.request?.url))networkAttempts++;
          }catch{}
        }
      })();
    }catch{
      // A vanished popup is not persistent monitoring coverage.
      if((await targets()).some(v=>v.targetId===t.targetId))monitorFault=true;
    }
  }
}
async function measurePermissionWarnings(){
  const folder=join(work,'permission-warning-control');
  let page;
  try{
    // Separate metadata-only control; Earlier itself gains no management capability.
    await mkdir(folder);
    await writeFile(join(folder,'manifest.json'),JSON.stringify({
      manifest_version:3,name:'Earlier Isolated Warning Metadata Control',version:'0.0.1',permissions:['management'],
      content_security_policy:{extension_pages:"script-src 'self'; object-src 'none'; connect-src 'none'"},
    }));
    await writeFile(join(folder,'index.html'),'<!doctype html><title>Earlier permission metadata control</title>');
    const {id}=await launched.browser.send('Extensions.loadUnpacked',{path:folder});
    page=await launched.browser.newPage('chrome-extension://'+id+'/index.html');
    const optional=JSON.parse(await readFile(join(source,'manifest.json'),'utf8'));
    const mandatory={...optional,permissions:[...optional.permissions,'tabCapture'],
      optional_permissions:optional.optional_permissions.filter(p=>p!=='tabCapture')};
    const values=await call(page,(optional,mandatory)=>
      Promise.all([optional,mandatory].map(m=>chrome.management.getPermissionWarningsByManifest(JSON.stringify(m)))),optional,mandatory);
    assert(values?.length===2&&values.every(w=>Array.isArray(w)&&w.length<=20&&w.every(v=>typeof v==='string'&&v.length<=250)));
    return {status:'API MEASURED',source:'management.getPermissionWarningsByManifest',nativeInstallWarningUi:'NOT MEASURED',
      optionalOnlyTabCapture:values[0],hypotheticalMandatoryTabCapture:values[1]};
  }catch{return {status:'NOT MEASURED',source:'browser management API unavailable or not attested',nativeInstallWarningUi:'NOT MEASURED'};}
  finally{await page?.close().catch(()=>{});}
}
async function networkControl(){
  const probe=join(work,'network-control');await mkdir(probe);
  await writeFile(join(probe,'manifest.json'),JSON.stringify({manifest_version:3,name:'Earlier isolated network control',version:'0.0.1',
    host_permissions:[origin+'/*'],content_security_policy:{extension_pages:"script-src 'self'; object-src 'none'; connect-src "+origin}}));
  await writeFile(join(probe,'index.html'),'<!doctype html><title>Earlier isolated loopback control</title>');
  const id=(await launched.browser.send('Extensions.loadUnpacked',{path:probe})).id;
  const page=await launched.browser.newPage('chrome-extension://'+id+'/index.html');
  await page.send('Network.enable');
  const loopback=route('article');
  const event=page.waitForEvent('Network.requestWillBeSent',{predicate:e=>e.request?.url===loopback,timeout:3500});
  const [,status]=await Promise.all([event,call(page,url=>fetch(url).then(r=>r.status),loopback)]);
  assert.equal(status,200,'extension-attribution-positive-control-missing');
  await page.close();
  const before=proxyHits;
  const blocked=await launched.browser.newPage();
  await blocked.send('Page.navigate',{url:origin.replace('127.0.0.1','127.0.0.2')+'/blocked-proxy-control'}).catch(()=>{});
  await until(()=>proxyHits,n=>typeof n==='number'&&n>before,'loopback-egress-proxy-control-missing');
  await blocked.close();
  return {attributeSyntheticExtensionRequest:true,proxyInterceptedNonFixture:true};
}
const vault=()=>call(observer,async()=>{
  const names=(await indexedDB.databases()).map(x=>x.name);
  if(!names.includes('earlier-vault-v1'))return {rows:[],magenta:0,images:0,hashes:[]};
  const read=r=>new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
  const db=await read(indexedDB.open('earlier-vault-v1'));
  let rows;
  try{rows=await read(db.transaction('frames').objectStore('frames').getAll());}finally{db.close();}
  if(!rows.length)return {rows:[],magenta:0,images:0,hashes:[]};
  if(rows.length>90)throw Error('fixture-bound');
  const folder=await (await navigator.storage.getDirectory()).getDirectoryHandle('earlier-vault-v1');
  const surface=new OffscreenCanvas(32,32),ctx=surface.getContext('2d',{willReadFrequently:true});
  let magenta=0,images=0;
  const hashes=[];
  for(const row of rows){
    const f=await (await folder.getFileHandle(row.file)).getFile();
    if(f.size!==row.bytes||f.type&&f.type!=='image/webp')throw Error('file-shape');
    const bytes=new Uint8Array(await f.arrayBuffer());
    if(String.fromCharCode(...bytes.slice(8,12))!=='WEBP')throw Error('not-webp');
    const image=await createImageBitmap(f);
    try{ctx.drawImage(image,0,0,32,32);images++;}finally{image.close();}
    const pixels=ctx.getImageData(0,0,32,32).data;
    let matches=0;
    for(let i=0;i<pixels.length;i+=4)if(pixels[i]>175&&pixels[i+1]<85&&pixels[i+2]>175)matches++;
    if(matches>=11)magenta++;
    hashes.push(Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(n=>n.toString(16).padStart(2,'0')).join(''));
  }
  return {rows:rows.map(({id,url,domain,segment})=>({id,url,domain,segment})),magenta,images,hashes};
});
function verifyRows(data){
  assert(data&&data.images===data.rows.length&&data.magenta===0,'protected-or-undecodable-durable-frame');
  for(const row of data.rows)assert.equal(row.url,origin+'/','non-origin-only-metadata');
}
function stable(before,after){
  verifyRows(after);assert.deepEqual(after,before,'durable-write-after-stop');
}
async function prepareWelcome(){
  const welcome=await launched.browser.newPage(launched.origin+'/welcome.html');
  for(const [label,exclusion] of [['Next',false],['Skip import',false],['Next',true],['Start Visual Timeline',false]]){
    if(exclusion){
      await until(()=>call(welcome,()=>{
        const input=document.querySelector('#exclusion');if(!input)return false;
        input.value='localhost';input.dispatchEvent(new Event('input',{bubbles:true}));return true;
      }),Boolean,'exclusion-field-missing');
      await uiClick(welcome,'Add','main');
      await until(()=>call(welcome,()=>document.body.textContent.includes('Remove localhost')),Boolean,'excluded-fixture-host-not-configured');
    }
    await uiClick(welcome,label,'main');
  }
  await until(()=>call(welcome,()=>document.querySelector('h1')?.textContent),s=>s==='Your timeline','disposable-onboarding-not-complete');
  await welcome.close();
}
async function reloadOverview(){await observer.navigate(launched.origin+'/rewind.html?fixture-view='+randomUUID());}
async function playback(){
  await reloadOverview();
  const part=await until(()=>call(observer,()=>[...document.querySelectorAll('button.card')].some(b=>b.textContent.includes('127.0.0.1'))),Boolean,'no-real-overview-card');
  assert(part);
  await observer.bringToFront();
  await uiClick(observer,'Play saved moments','main').catch(async error=>{
    // A card selection is explicit; select the single benign origin.
    const name=await call(observer,()=>[...document.querySelectorAll('button.card')].find(b=>b.textContent.includes('127.0.0.1'))?.textContent.trim());
    if(!name)throw error;
    await uiClick(observer,name,'main');
    await uiClick(observer,'Play saved moments','main');
  });
  await until(()=>call(observer,()=>{
    const canvas=document.querySelector('canvas[aria-label="Local screenshot"]');
    if(!canvas?.width)return false;
    const ctx=canvas.getContext('2d');
    return !!ctx&&ctx.getImageData(canvas.width>>1,canvas.height>>1,1,1).data[3]===255;
  }),Boolean,'overview-real-frame-not-rendered');
}
async function makeWindow(url){
  const {targetId}=await launched.browser.send('Target.createTarget',{url,newWindow:true});
  return attach(targetId);
}
async function workerStop(){
  const workerUrl=launched.origin+'/'+result.backgroundPayload;
  const page=await attach(observer.targetId);
  const initial=page.waitForEvent('ServiceWorker.workerVersionUpdated',{predicate:evt=>evt.versions?.some(v=>v.scriptURL===workerUrl&&v.runningStatus==='running')});
  await page.send('ServiceWorker.enable');
  const version=(await initial).versions.find(v=>v.scriptURL===workerUrl&&v.runningStatus==='running');
  const ended=page.waitForEvent('ServiceWorker.workerVersionUpdated',{predicate:evt=>evt.versions?.some(v=>v.versionId===version.versionId&&v.runningStatus==='stopped')});
  await page.send('ServiceWorker.stopWorker',{versionId:version.versionId});
  await ended;
}
function sampledStatus(s){
  assert(Number.isInteger(s?.sampled)&&s.sampled>=0,'actual-app-sample-counter-unavailable');
  return s.sampled;
}
async function sawSessionEnded(parent,expected){
  const popup=await openPopup(parent);
  try{
    const status=await until(()=>sessionStatus(popup),x=>x?.status==='off','terminal-popup-state-not-observed');
    if(expected)assert.equal(status.reason,expected,'wrong-stop-reason');
    return status;
  }finally{await endPopup(parent);}
}
try{
  await prepare();
  fixture.listen(0,'127.0.0.1');await new Promise((resolve,reject)=>{fixture.once('listening',resolve);fixture.once('error',reject);});
  origin='http://127.0.0.1:'+fixture.address().port;
  alternate='http://localhost:'+fixture.address().port;
  crossFixture.listen(0,'127.0.0.1');await new Promise((resolve,reject)=>{crossFixture.once('listening',resolve);crossFixture.once('error',reject);});
  crossOrigin='http://127.0.0.1:'+crossFixture.address().port;
  phase('signed-launch');
  launched=await launchRawSignedChromium(profile,dist,engine,{loopbackProxy:origin});
  result.installedBrowserVersion=launched.version;
  result.installWarningComparison=await measurePermissionWarnings();
  const net=await networkControl();
  result.nonSyntheticNetworkBlocked=net.proxyInterceptedNonFixture;
  phase('disposable-onboarding');
  observer=await launched.browser.newPage(launched.origin+'/rewind.html');
  await prepareWelcome();
  await monitorTargets();
  activeMonitor=setInterval(()=>{void monitorTargets().catch(()=>{monitorFault=true;});},160);
  assert.equal(await permission(),false);assert.equal((await vault()).rows.length,0);
  result.zeroBeforeOwnerAction=true;
  sameTab=await launched.browser.newPage(route('article'));
  phase('initial-native-start');
  const firstPopup=await begin(sameTab,{decision:scenario==='allow'?'grant':'deny',requirePrompt:true});
  if(scenario==='deny'){
    await endPopup(sameTab);
    await wait(5600);
    assert.equal(await permission(),false);assert.equal((await vault()).rows.length,0);
    assert.equal((await tracks()).live,0);
    result.denied={permissionAbsent:true,rows:0,trackLive:false};
    phase('manual-save-after-denial');
    const manualPopup=await openPopup(sameTab);
    await uiClick(manualPopup,'Save current tab','.manual-save',true);
    await until(()=>call(manualPopup,()=>Boolean(document.querySelector('.manual-save canvas:not([hidden])'))),
      value=>value===true,'manual-preview-not-visible-after-denial');
    const manual=await until(vault,value=>value?.rows?.length===1,'manual-save-not-durable-after-denial');
    verifyRows(manual);
    assert.equal(await permission(),false);assert.equal((await tracks()).live,0);
    result.manualAfterDeny={trustedNativePopup:true,previewVisible:true,rows:manual.rows.length,originOnly:true,permissionAbsent:true,trackLive:false};
    await endPopup(sameTab);
  }else{
    phase('positive-sampling');
    result.livePopupImages={};
    result.livePopupLayout={};
    for(const scheme of ['light','dark']){
      try{
        await firstPopup.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:scheme}]});
        assert.equal(await call(firstPopup,scheme=>matchMedia('(prefers-color-scheme: '+scheme+')').matches,scheme),true);
        result.livePopupLayout[scheme]=await call(firstPopup,()=>{
          const card=document.querySelector('#popup-foreground-session');
          const status=card?.querySelector('p:nth-of-type(2)');
          const stop=[...(card?.querySelectorAll('button')??[])].find(b=>b.textContent==='Stop session now');
          if(!card||!status||!stop)return null;
          const box=stop.getBoundingClientRect(), viewport=document.documentElement;
          const value=(css)=>{
            const rgb=css.match(/[\d.]+/g)?.slice(0,3).map(Number);
            if(!rgb||rgb.length!==3)return null;
            return rgb.map(n=>n/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4)
              .reduce((sum,n,i)=>sum+n*[.2126,.7152,.0722][i],0);
          };
          const contrast=(a,b)=>{
            const x=value(a),y=value(b);
            return x===null||y===null?null:(Math.max(x,y)+.05)/(Math.min(x,y)+.05);
          };
          const surface=getComputedStyle(card),button=getComputedStyle(stop);
          return {liveText:status.textContent.startsWith('Recording this tab'),stopVisible:!stop.hidden&&box.width>0&&box.height>0,
            noHorizontalOverflow:viewport.scrollWidth<=viewport.clientWidth&&box.left>=0&&box.right<=viewport.clientWidth+1,
            liveTextContrast:contrast(getComputedStyle(status).color,surface.backgroundColor),
            stopTextContrast:contrast(button.color,button.backgroundColor)};
        });
        await wait(80);
        const capture=await firstPopup.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
        const png=Buffer.from(capture.data,'base64');
        assert(png.length>128&&png.length<2*1024*1024&&png.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])));
        assert(png.readUInt32BE(16)>0&&png.readUInt32BE(16)<=1000&&png.readUInt32BE(20)>0&&png.readUInt32BE(20)<=1000);
        await mkdir(process.env.OUT,{recursive:true});
        await writeFile(join(process.env.OUT,engine+'-live-popup-'+scheme+'.png'),png);
        result.livePopupImages[scheme]='captured-synthetic-native-popup';
      }catch{result.livePopupImages[scheme]='native-popup-image-unavailable';}
    }
    for(const scheme of ['light','dark']){
      const visual=result.livePopupLayout[scheme];
      assert(visual?.liveText&&visual.stopVisible&&visual.noHorizontalOverflow&&
        visual.liveTextContrast>=4.5&&visual.stopTextContrast>=4.5,'live-popup-layout-or-contrast-'+scheme);
    }
    await endPopup(sameTab);
    let positive;
    try {
      await until(()=>info(sameTab),x=>x?.focused&&x.visible,'benign-target-did-not-regain-focus');
      const first=await until(vault,x=>x?.rows?.length===1,'no-initial-real-app-frame',15000);
      verifyRows(first);
      // The forced inverse luminance ramp is a deterministic nonduplicate;
      // no CSS animation or compositor timing controls the change.
      assert.equal(await call(sameTab,()=>{
        const before=getComputedStyle(document.body).backgroundImage;
        document.documentElement.classList.add('variant-b');
        return getComputedStyle(document.body).backgroundImage!==before;
      }),true,'benign-fixture-did-not-change');
      positive=await until(vault,x=>x?.rows?.length>=2,'no-distinct-second-real-app-frame',15000);
    } catch(error) {
      result.positiveDiagnostic={
        persistedRows:(await vault().catch(()=>null))?.rows.length??null,
        targetFocus:await info(sameTab).catch(()=>null),
        video:await videoHealth().catch(()=>null),
      };
      if(await info(sameTab).then(x=>x.focused&&x.visible).catch(()=>false)){
        try{
          const debugPopup=await openPopup(sameTab);
          const s=await sessionStatus(debugPopup);
          result.positiveDiagnostic.session={status:s?.status??null,reason:s?.reason??null,
            frames:s?.frames??null,sampled:s?.sampled??null};
          await endPopup(sameTab);
        }catch{/* original failure stays authoritative */}
      }
      throw error;
    }
    verifyRows(positive);
    await monitorTargets();
    assert(sawOffscreen,'no-offscreen-network-attribution');
    phase('external-window-blur');
    otherWindow=await makeWindow(route('diagram'));
    await otherWindow.send('Page.bringToFront');
    await waitOff();
    const parked=await vault();
    await wait(5500);stable(parked,await vault());
    await otherWindow.send('Page.close').catch(()=>launched.browser.send('Target.closeTarget',{targetId:otherWindow.targetId}));
    await playback();
    result.positive={rows:positive.rows.length,images:positive.images,originOnly:true,overviewPlayed:true,blurStopped:true};
    const variants=['tab-switch-login','same-tab-login','same-tab-checkout','excluded-host','cross-origin'];
    phase('fifteen-protected-races');
    for(let i=0;i<15;i++){
      const kind=variants[i%variants.length];
      const target=await launched.browser.newPage(route('article'));
      if(kind==='tab-switch-login'){
        protectedTab=await launched.browser.newPage(route('login'));
        await target.bringToFront();
      }
      const popup=await begin(target);
      const state=await sessionStatus(popup);
      const before=sampledStatus(state);
      assert(Number.isSafeInteger(state?.expiresAt),'actual-session-start-clock-unavailable');
      const sessionStartedAt=state.expiresAt-600000;
      await endPopup(target);
      const persistedBefore=await vault();verifyRows(persistedBefore);
      // Deliberately change the target just before the first eligible sampling
      // boundary. Vary offsets; this tests the app, not browser internal buffers.
      await wait(Math.max(0,4050+(i%5)*120-(Date.now()-sessionStartedAt)));
      assert(Date.now()-sessionStartedAt<4780,'protected-transition-missed-pre-sample-window');
      if(kind==='tab-switch-login')await protectedTab.bringToFront();
      else await target.navigate(route(kind==='same-tab-login'?'login':kind==='same-tab-checkout'?'checkout':'article',
        kind==='excluded-host'?alternate:kind==='cross-origin'?crossOrigin:origin));
      await waitOff();
      const end=await sawSessionEnded(kind==='tab-switch-login'?protectedTab:target,'context-changed');
      const after=sampledStatus(end);
      const settled=await vault();
      stable(persistedBefore,settled);
      assert.equal(after,before,'additional-app-sample-after-protected-transition');
      result.races.push({kind,stopAttested:true,sampledBefore:before,sampledAfter:after,protectedDurableRows:0});
      if(kind==='tab-switch-login')await protectedTab.close();
      await target.close();
    }
    phase('explicit-stop');
    const stopTab=await launched.browser.newPage(route('diagram'));
    const stopPopup=await begin(stopTab);
    const beforeExplicit=await vault();
    await uiClick(stopPopup,stopLabel,'#popup-foreground-session',true);
    await waitOff();
    assert.equal((await sessionStatus(stopPopup)).status,'off');
    await endPopup(stopTab);
    await wait(5250);stable(beforeExplicit,await vault());
    assert.equal(await permission(),false);assert.equal((await tracks()).live,0);
    result.explicitStop={nativeToolbarControl:true,trackLive:false,permissionGone:true,noAutoResume:true};
    await stopTab.close();
    phase('permission-alone-after-stop');
    // Test-only trusted click in a packaged extension tab. It requests the same
    // optional permission but does not invoke, message, or modify the product coordinator.
    await observer.bringToFront();
    await call(observer,()=>{
      const panel=document.createElement('section');panel.id='gate-permission-only';
      panel.style.cssText='position:fixed;inset:20px auto auto 20px;z-index:9999;background:white;color:black';
      const button=document.createElement('button');button.textContent='Request permission only';
      button.addEventListener('click',event=>{
        if(!event.isTrusted||!navigator.userActivation.isActive)return;
        window.__gatePermissionOnly='pending';
        chrome.permissions.request({permissions:['tabCapture']}).then(
          granted=>{window.__gatePermissionOnly=granted?'granted':'denied';},
          ()=>{window.__gatePermissionOnly='error';});
      },{once:true});
      panel.append(button);document.body.append(panel);
    });
    await uiClick(observer,'Request permission only','#gate-permission-only');
    let grantPath='remembered-from-native-consent';
    const immediate=await until(()=>observer.evaluate('window.__gatePermissionOnly'),
      x=>['granted','denied','error'].includes(x),'permission-only-prompt-pending',1200).catch(()=>null);
    assert(!immediate||immediate==='granted','permission-only-request-denied-or-error');
    if(!immediate){
      assert.equal(await observer.evaluate('window.__gatePermissionOnly'),'pending','permission-only-request-was-not-pending');
      const proof=native('grant');
      assert(proof?.nativeWarningAndTwoActions&&proof.exactPromptActionFocused&&proof.nativeDecisionKey,'permission-only-prompt-not-attested');
      grantPath='native-prompt';
    }
    await until(()=>observer.evaluate('window.__gatePermissionOnly'),x=>x==='granted','permission-only-grant-not-observed');
    assert.equal(await permission(),true);
    for(let i=0;i<12;i++){
      assert.equal((await tracks()).live,0,'permission-alone-started-a-live-track');
      await wait(475);
    }
    stable(beforeExplicit,await vault());
    assert.equal(await permission(),true);
    assert.equal(await call(observer,opts=>chrome.permissions.remove(opts),opts),true);
    await waitOff();stable(beforeExplicit,await vault());
    result.permissionAlone={grantPath,granted:true,trackLive:false,rowsUnchanged:true,revoked:true};
    await call(observer,()=>document.querySelector('#gate-permission-only')?.remove());
    phase('worker-watchdog');
    const watched=await launched.browser.newPage(route('article'));
    await begin(watched);
    await endPopup(watched);
    const beforeKill=await vault();
    assert.equal((await tracks()).live,1);
    await workerStop();
    await until(tracks,x=>x?.live===0,'worker-loss-watchdog-kept-stream-alive',6500);
    const settledAfterKill=await vault();stable(beforeKill,settledAfterKill);
    // No prompt, new grant, or popup action should be able to resume on restart.
    await wait(5200);stable(settledAfterKill,await vault());
    assert.equal((await tracks()).live,0);
    const off=await sawSessionEnded(watched);
    assert.equal(off.status,'off');
    result.workerKill={stoppedByCdp:true,watchdogTrackEnded:true,noAutoResume:true,
      preKillRows:beforeKill.rows.length,settledRows:settledAfterKill.rows.length};
    await watched.close();
  }
  phase('network-final');
  await monitorTargets();
  assert(!monitorFault&&observedKinds.has('service_worker')&&observedKinds.has('page'));
  assert.equal(networkAttempts,0,'extension-attributable-http-attempt');
  result.network={...net,extensionHttpAttempts:networkAttempts,observedKinds:[...observedKinds].sort(),offscreenObserved:sawOffscreen,
    scope:'CDP attached extension targets while measured, synthetic positive control; browser built-in traffic is excluded'};
  phase('complete');result.status='MEASURED';
}catch(error){
  const message=String(error?.message??'');
  result.code=/^[a-z][a-z0-9-]{2,100}$/.test(message)?message:'fixture-or-transport-assertion';
  result.error=message.slice(0,400);
  console.log('Bounded session stopped:',result.phase,result.code);
  console.log('Bounded session detail:',result.error);
  try {
    const popupTargetsNow=(await targets()).filter(t=>t.url===launched.origin+'/popup.html'&&t.type!=='service_worker');
    if(popupTargetsNow.length){
      const handle=await attach(popupTargetsNow[0].targetId);
      result.popupAtStop=await handle.send('Runtime.evaluate',{expression:`JSON.stringify({
        section:Boolean(document.querySelector('#popup-foreground-session')),
        sectionHidden:Boolean(document.querySelector('#popup-foreground-session')?.hidden),
        text:document.querySelector('#popup-foreground-session')?.textContent??null,
        buttons:[...document.querySelectorAll('#popup-foreground-session button')].map(b=>({text:b.textContent.trim(),disabled:b.disabled,hidden:b.hidden,rendered:Boolean(b.getClientRects().length)})),
        focused:document.hasFocus(),visibility:document.visibilityState,
        popupViews:(chrome.extension?.getViews?.({type:'popup'})??[]).length,
        startStage:document.querySelector('#popup-foreground-session')?.dataset.startStage??null
      })`}).then(r=>JSON.parse(r.result.value));
      console.log('Bounded session popup at stop:',JSON.stringify(result.popupAtStop));
    } else result.popupAtStop={popups:0};
  } catch(dumpError){ result.popupAtStop={dumpError:String(dumpError?.message??dumpError).slice(0,200)}; }
  process.exitCode=1;
}finally{
  clearInterval(activeMonitor);for(const stop of stopWatchers)stop();
  await launched?.browser.close().catch(()=>{});
  for(const srv of [fixture,crossFixture])if(srv.listening){srv.closeAllConnections();await new Promise(resolve=>srv.close(resolve));}
  await mkdir(process.env.OUT,{recursive:true});
  await writeFile(join(process.env.OUT,engine+'-'+scenario+'.json'),JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify(result));
  await rm(profile,{force:true,recursive:true,maxRetries:4}).catch(()=>{});
  await rm(work,{force:true,recursive:true,maxRetries:4}).catch(()=>{});
}

