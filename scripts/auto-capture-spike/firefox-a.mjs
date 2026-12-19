import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {gzipSync} from 'node:zlib';

const variant='option-a-all-urls', addonId='capture-spike-a-test@earlier.invalid';
const name='Earlier Firefox Synthetic Capture A Fixture', uuid=randomUUID(), key=randomUUID();
const originExt='moz-extension://'+uuid, controlURL=originExt+'/consent.html';
assert.equal(process.env.GITHUB_ACTIONS,'true','Dedicated hosted CI only');
assert(process.env.RUNNER_TEMP&&process.env.OUT&&/^[0-9a-f]{40}$/.test(process.env.EXPECTED_SHA||''));
const sha=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
assert.equal(sha,process.env.EXPECTED_SHA);
const result={schema:1,sha,engine:'firefox',platform:process.platform,variant,scope:'synthetic-loopback-only',
  phase:'fixture',status:'BLOCKED',race:[],coverage:[],diagnostics:{},variantA:'BLOCKED',variantB:'NOT MEASURED'};
const configure=(key,value)=>result.diagnostics[key]=value;
const root=await mkdtemp(join(process.env.RUNNER_TEMP,'earlier-firefox-a-'));
const packageDir=join(root,'extension'), profile=join(root,'profile');
let launcher,endpoint,sessionId,ws,control,send;
let count=0, ordinary=0, proxyTrips=0;
const extContexts=new Set();
const fixture=createServer((req,res)=>{
  req.socket.on('error',()=>{});
  if(/^https?:\/\//i.test(req.url||'')){proxyTrips++;res.writeHead(502).end();return;}
  const u=new URL(req.url||'/','http://127.0.0.1');
  if(!['127.0.0.1','localhost'].includes(String(req.headers.host).split(':')[0])||req.method!=='GET'||
    u.searchParams.get('fixture')!==key||!['/article','/diagram','/login','/checkout'].includes(u.pathname)){
    res.writeHead(404).end();return;
  }
  const color=u.pathname==='/article'?'#008080':u.pathname==='/diagram'?
    u.searchParams.get('calibration')==='1'?'#ff00ff':'repeating-linear-gradient(90deg,#eef 0 8%,#0055aa 8% 13%,#001650 13% 18%)':'#ff00ff';
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
    'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; img-src data:"});
  res.end('<!doctype html><title>Earlier Fixture</title><link rel="icon" href="data:,"><style>html,body{margin:0;height:100%;background:'+color+'}</style>');
});
fixture.on('connect',(_req,socket)=>{proxyTrips++;socket.on('error',()=>{});socket.destroy();});
fixture.on('clientError',(_err,socket)=>socket.destroy());
const listen=async server=>{server.listen(0,'127.0.0.1');await once(server,'listening');return server.address().port;};
const close=async server=>{if(server.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
const step=name=>{result.phase=name;console.log('Firefox A phase:',name);};
async function until(read,pass,label,budget=10000){
  const expires=Date.now()+budget;
  do {
    const value=await read().catch(()=>null);
    if(pass(value))return value;
    await sleep(70);
  }while(Date.now()<expires);
  throw Error(label);
}
async function webdriver(path,method='GET',data){
  const r=await fetch(endpoint+path,{method,headers:{'content-type':'application/json'},body:data===undefined?undefined:JSON.stringify(data),
    signal:AbortSignal.timeout(12000)});
  const j=await r.json();
  if(!r.ok||j.value?.error)throw Error('webdriver-command-rejected');
  return j.value;
}
const chromeContext=(context)=>webdriver('/session/'+sessionId+'/moz/context','POST',{context});
const chromeExec=(script,args)=>webdriver('/session/'+sessionId+'/execute/sync','POST',{script,args});
function bidi(address) {
  return new Promise(async(resolve,reject)=>{
    try{
      const u=new URL(address);
      assert.equal(u.protocol,'ws:');assert.equal(u.hostname,'127.0.0.1');
      ws=new WebSocket(u);
      await Promise.race([once(ws,'open'),once(ws,'error').then(()=>{throw Error('bidi-open-failed');})]);
      let sequence=0;
      resolve((method,params)=>new Promise((ok,fail)=>{
        const id=++sequence;
        function clear(){clearTimeout(t);ws.removeEventListener('message',receive);}
        function receive(event){
          const m=JSON.parse(event.data);
          if(m.id!==id)return;
          clear();
          if(m.type==='success')ok(m.result);else fail(Error('bidi-'+method+'-rejected'));
        }
        const t=setTimeout(()=>{clear();fail(Error('bidi-command-timed-out'));},20000);
        ws.addEventListener('message',receive);
        ws.send(JSON.stringify({id,method,params}));
      }));
    }catch(e){reject(e);}
  });
}
async function evalOn(context,expression){
  const r=await send('script.evaluate',{target:{context},expression:'(async()=>JSON.stringify(await ('+expression+')))()',awaitPromise:true});
  if(r.type!=='success')throw Error('firefox-evaluation-rejected');
  return r.result.value===undefined?null:JSON.parse(r.result.value);
}
const enableChrome=async()=>{
  const script=`
    const [expectedURL, expectedName, click]=arguments;
    const selected=window.gBrowser?.selectedBrowser;
    const scope=selected?.currentURI?.spec===expectedURL;
    const api=window.PopupNotifications;
    const note=scope?api?.getNotification('addon-webext-permissions',selected):null;
    const panel=api?.panel;
    const nodes=Array.from(panel?.children??[]).filter(n=>n.notification===note&&note);
    const node=nodes.length===1?nodes[0]:null;
    const strings=note?.options?.customElementOptions?.strings;
    const exactTitle=note?.options?.name===expectedName||strings?.addonName===expectedName;
    const hostWarning='Access your data for all websites';
    const want=Array.isArray(strings?.msgs)&&strings.msgs.includes(hostWarning);
    const visible=e=>!!e&&!e.hidden&&!e.disabled&&!e.collapsed&&e.getBoundingClientRect().width>0&&
      window.getComputedStyle(e).visibility==='visible';
    const list=node?.querySelector('#addon-webext-perm-list-required');
    const actualWarning=String(list?.textContent??'').includes(hostWarning);
    const allow=node?.button, deny=node?.secondaryButton;
    const buttonsTied=note?.mainAction?.label==='Allow'&&Array.isArray(note?.secondaryActions)&&
      note.secondaryActions.length===1&&note.secondaryActions[0]?.label==='Deny';
    const proof={
      scope:scope===true,notificationSeen:!!note,panelOpen:panel?.state==='open',oneBoundNode:nodes.length===1,
      exactTitle,wantsAllSites:want,paintedAllSites:actualWarning,visibleButtons:visible(allow)&&visible(deny),buttonsTied,
      activation:false,
    };
    const attested=Object.entries(proof).every(([k,v])=>k==='activation'||v===true);
    if(click&&attested){allow.click();proof.activation=true;}
    return proof;
  `;
  await chromeContext('chrome');
  let last=null;
  try {
    await until(async()=>{last=await chromeExec(script,[controlURL,name,false]);return last;},
      v=>!!v&&Object.entries(v).every(([k,x])=>k==='activation'||x===true),'firefox-host-prompt-not-attested');
    const clicked=await chromeExec(script,[controlURL,name,true]);
    assert(clicked?.activation,'firefox-consent-owner-changed');
    return {...clicked,warning:'Access your data for all websites',transport:'geckodriver-chrome-context'};
  }finally {
    configure('hostConsentAttestation',last);
    await chromeContext('content');
    const terminal=await evalOn(control,"document.querySelector('output').value").catch(()=>null);
    configure('hostConsentRequestState',['trusted-request','granted','declined','rejected'].includes(terminal)?terminal:'unknown');
  }
};
const call=(op,arg)=>evalOn(control,'browser.runtime.sendMessage('+JSON.stringify({key,op,arg})+')');
const q=(values,p)=>values.length?[...values].sort((a,b)=>a-b)[Math.min(values.length-1,Math.ceil(values.length*p)-1)]:null;
const reason=(x,r)=>{if(x?.reason!==r)throw Error('expected-'+r+'-got-'+String(x?.reason??'none'));};

try {
  await mkdir(profile);await mkdir(packageDir);
  const port=await listen(fixture), origin='http://127.0.0.1:'+port, otherOrigin='http://localhost:'+port;
  const route=(label,host=origin)=>host+'/'+label+'?fixture='+key;
  const manifest={manifest_version:3,name,version:'0.0.1',browser_specific_settings:{gecko:{id:addonId}},
    // Gecko projects tabs.captureVisibleTab only when the effective namespace
    // declares this API permission; there is no toolbar invocation in this lane.
    // Every attempt still requires the real optional <all_urls> grant.
    permissions:['activeTab'],optional_host_permissions:['<all_urls>'],optional_permissions:['idle'],host_permissions:[],
    background:{scripts:['firefox-fixture.js']},action:{default_title:name},incognito:'not_allowed',
    content_security_policy:{extension_pages:"script-src 'self'; object-src 'none'; worker-src 'self'; connect-src 'none'"}};
  result.manifest=manifest;
  configure('geckoApiExposure',{declaredActiveTabForNamespace:true,toolbarActionGrantUsed:false,optionalHostGrantRequired:true});
  const {build}=await import(new URL('../../.test-tools/node_modules/esbuild/lib/main.js',import.meta.url).href);
  await build({entryPoints:{'firefox-fixture':fileURLToPath(new URL('firefox-fixture.js',import.meta.url)),
    'vault-worker':fileURLToPath(new URL('../../packages/storage/src/vault-worker.ts',import.meta.url))},outdir:packageDir,bundle:true,
    minify:true,format:'iife',platform:'browser',banner:{js:'globalThis.spikeConfig='+JSON.stringify({origin,otherOrigin,fixtureKey:key})+';'}});
  await writeFile(join(packageDir,'manifest.json'),JSON.stringify(manifest));
  await writeFile(join(packageDir,'consent.html'),'<!doctype html><meta charset=utf-8><title>Earlier Synthetic Controls</title><button>Request synthetic fixture permissions</button><output></output><script src="consent.js"></script>');
  await writeFile(join(packageDir,'consent.js'),`document.querySelector('button').onclick=async e=>{
    if(!e.isTrusted||!navigator.userActivation.isActive)return;
    const out=document.querySelector('output');
    out.value='trusted-request';
    try{out.value=await browser.permissions.request({origins:['<all_urls>']})?'granted':'declined';}
    catch{out.value='rejected';}
  };`);
  configure('backgroundGzipBytes',gzipSync(await readFile(join(packageDir,'firefox-fixture.js'))).length);
  step('browser');
  const binary=process.env.EARLIER_FIREFOX_EXECUTABLE;
  if(process.platform==='win32'){
    assert(binary,'missing-signed-firefox');
    const verified=JSON.parse(execFileSync('pwsh.exe',['-NoProfile','-NonInteractive','-Command',
      "$ErrorActionPreference='Stop';$p=$env:EARLIER_FIREFOX_EXECUTABLE;$sig=Get-AuthenticodeSignature -LiteralPath $p;if($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch '(?:^|,\\s*)O=Mozilla Corporation(?:,|$)'){throw 'Firefox signer mismatch'};@{version=(Get-Item -LiteralPath $p).VersionInfo.ProductVersion;signed=$true} | ConvertTo-Json -Compress"],{encoding:'utf8',timeout:20000}));
    assert.equal(verified.signed,true);configure('identity',verified);
  }
  const reservation=createServer(),driverPort=await listen(reservation);
  await close(reservation);
  endpoint='http://127.0.0.1:'+driverPort;
  const driver=process.env.EARLIER_GECKODRIVER||(process.env.GECKOWEBDRIVER?
    join(process.env.GECKOWEBDRIVER,process.platform==='win32'?'geckodriver.exe':'geckodriver'):'geckodriver');
  launcher=spawn(driver,['--host','127.0.0.1','--port',String(driverPort),'--allow-system-access'],{stdio:'ignore',windowsHide:true});
  let failure;
  launcher.once('error',()=>{failure='geckodriver-executable-unavailable';});
  await until(async()=>failure||await webdriver('/status'),x=>!!failure||x?.ready,'geckodriver-not-ready');
  if(failure)throw Error(failure);
  const prefs={'extensions.webextensions.uuids':JSON.stringify({[addonId]:uuid}),'intl.locale.requested':'en-US',
    'network.proxy.type':1,'network.proxy.http':'127.0.0.1','network.proxy.http_port':port,'network.proxy.ssl':'127.0.0.1',
    'network.proxy.ssl_port':port,'network.proxy.no_proxies_on':'127.0.0.1,localhost','network.proxy.failover_direct':false};
  const launch=await webdriver('/session','POST',{capabilities:{alwaysMatch:{browserName:'firefox',webSocketUrl:true,
    'moz:firefoxOptions':{...(binary?{binary}:{}),args:['-profile',profile,'-no-remote',...(process.env.EARLIER_FIREFOX_HEADLESS==='1'?['-headless']:[])],prefs}}}});
  sessionId=launch.sessionId;
  assert.equal(launch.capabilities.browserName,'firefox');
  configure('browser',{version:launch.capabilities.browserVersion,headless:process.env.EARLIER_FIREFOX_HEADLESS==='1'});
  send=await bidi(launch.capabilities.webSocketUrl);
  await send('session.subscribe',{events:['network.beforeRequestSent']});
  ws.addEventListener('message',event=>{
    const m=JSON.parse(event.data);
    if(m.method!=='network.beforeRequestSent'||!/^https?:\/\//.test(m.params.request.url))return;
    const p=m.params, ident=p.initiator?.stackTrace?.callFrames?.[0]?.url;
    if(extContexts.has(p.context)||(typeof ident==='string'&&ident.startsWith(originExt+'/')))count++;
    else if(p.request.url===route('article'))ordinary++;
  });
  const ext=await send('webExtension.install',{extensionData:{type:'path',path:packageDir}});
  assert.equal(ext.extension,addonId);
  const open=async url=>{
    const context=(await send('browsingContext.create',{type:'tab'})).context;
    if(url===controlURL)extContexts.add(context);
    await send('browsingContext.navigate',{context,url,wait:'complete'});
    return context;
  };
  const paint=async(context,url)=>{
    if(url)await send('browsingContext.navigate',{context,url,wait:'complete'});
    await send('browsingContext.activate',{context});
    await until(()=>evalOn(context,'document.hasFocus()&&document.visibilityState==="visible"'),Boolean,'firefox-fixture-focus-unattested');
    await evalOn(context,'new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
  };
  control=await open(controlURL);
  const first=await call('state'), empty=await call('inspect');
  assert.equal(first.hostGrant,false);assert.equal(first.active,false);assert.equal(first.acquired,0);assert.equal(empty.rows,0);assert.equal(empty.files,0);
  configure('freshInstall',{rows:0,framesAcquired:0,hostGrant:false,visibleTabApi:first.visibleTabApi});
  result.variantB=await evalOn(control,"typeof browser.tabCapture?.getMediaStreamId==='function'")?'API EXISTS; STREAM NOT RUN':'NOT SUPPORTED: tabCapture API absent';
  step('host-consent');
  // The current selected classic WebDriver context follows this browser tab
  // only after switching explicitly to its coordinator-created handle.
  await webdriver('/session/'+sessionId+'/window','POST',{handle:control});
  const point=await evalOn(control,"(()=>{const b=document.querySelector('button'),r=b.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};})()");
  await send('input.performActions',{context:control,actions:[{type:'pointer',id:'fixture-mouse',parameters:{pointerType:'mouse'},actions:[
    {type:'pointerMove',...point,duration:0},{type:'pointerDown',button:0},{type:'pointerUp',button:0}]}]});
  await until(()=>evalOn(control,"document.querySelector('output').value"),x=>x==='trusted-request','trusted-host-request-not-observed');
  configure('hostConsent',await enableChrome());
  const granted=await until(()=>call('state'),v=>v?.hostGrant===true,'verified-host-grant-absent');
  configure('visibleTabAfterGrant',granted.visibleTabApi);
  assert.equal(granted.visibleTabApi,true,'firefox-visible-tab-api-missing-after-grant');
  step('calibration');
  const main=await open(route('article')), diagram=await open(route('diagram')), bad=await open(route('login'));
  await paint(diagram,route('diagram')+'&calibration=1');
  assert.equal(await call('start'),true);
  const calibration=await call('attempt','calibration');
  reason(calibration,'calibration-no-write');
  assert.equal(calibration.magenta,true);
  assert.equal((await call('inspect')).rows,0);
  await call('stop');
  configure('magentaPositiveCalibration',{raw:true,durableRows:0});
  step('positive-dupe-group');
  await paint(main,route('article'));
  assert.equal(await call('start'),true);
  const positive=await call('attempt');reason(positive,'kept');
  await sleep(1600);
  reason(await call('attempt'),'duplicate');
  await paint(diagram,route('diagram'));
  await sleep(1600);
  const distinct=await call('attempt');reason(distinct,'kept');
  const baseline=await call('inspect');
  assert.deepEqual([baseline.rows,baseline.files,baseline.groups],[2,2,1]);
  configure('positive',{first:positive,distinct,duplicates:(await call('state')).duplicates,durable:baseline});
  step('protected-excluded');
  for(const [p,h] of [['login',origin],['checkout',origin],['article',otherOrigin]]){
    await paint(bad,route(p,h));
    reason(await call('attempt'),'policy');
  }
  assert.equal((await call('inspect')).rows,2);
  configure('protectedAndExcludedDurableRowsDelta',0);
  step('canary-races');
  for(let i=0;i<15;i++){
    const kind=i%3===0?'tab-switch':'same-tab-navigation';
    await paint(main,route('article'));await sleep(1600);
    const race=call('attempt','race');
    void race.catch(()=>{});
    await until(()=>call('held'),Boolean,'race-rendezvous-not-entered');
    await paint(kind==='tab-switch'?bad:main,route(i%5===4?'checkout':'login'));
    await sleep(150);
    await call('release');
    const actual=await race;
    result.race.push({kind,...actual});
    reason(actual,'post-denied');
    assert.equal(typeof actual.magenta,'boolean');
    assert.equal((await call('inspect')).rows,2);
  }
  step('pause-kill-switch');
  await paint(main,route('article'));await sleep(1600);
  const paused=call('attempt','pre-commit');void paused.catch(()=>{});
  await until(()=>call('held'),Boolean,'pause-rendezvous-not-entered');
  await call('stop');
  await call('release');
  const pauseSample=await paused;
  reason(pauseSample,'post-denied');
  reason(await call('attempt'),'off');
  const pausedVault=await call('inspect');
  assert.equal(pausedVault.rows,baseline.rows);
  configure('pause',{transport:'fixture-stop-pause-coordinator',sampleBeforePause:typeof pauseSample.magenta==='boolean',
    postPauseRows:pausedVault.rows-baseline.rows});
  step('permission-revoke-kill-switch');
  assert.equal(await call('start'),true);
  const race=call('attempt','pre-commit');void race.catch(()=>{});
  await until(()=>call('held'),Boolean,'revoke-rendezvous-not-entered');
  assert.equal(await evalOn(control,"browser.permissions.remove({origins:['<all_urls>']})"),true);
  await until(()=>call('state'),v=>v&&v.active===false&&v.hostGrant===false,'revocation-did-not-stop');
  await call('release');
  const revokedSample=await race;
  reason(revokedSample,'post-denied');
  reason(await call('attempt'),'off');
  const ending=await call('inspect');
  configure('finalVault',ending);
  assert.deepEqual([ending.rows,ending.files,ending.magentaPersistedToDisk,ending.originOnly],[2,2,0,true]);
  assert(ordinary>0,'no-bidi-network-positive-control');
  assert.equal(count,0,'extension-attributed-network-observed');
  configure('kill',{postKillFrames:ending.rows-baseline.rows,permissionRevoked:true,sampleBeforeRevoke:typeof revokedSample.magenta==='boolean'});
  const timings=[positive.millis,distinct.millis];
  configure('performance',{workerHeapSamplePeakDelta:null,p50AcquisitionMs:q(timings,.5),p95AcquisitionMs:q(timings,.95),latencySampleCount:timings.length});
  configure('permissionMetadata',{installWarnings:'NOT MEASURED: temporary add-on install; exact optional runtime warning recorded separately'});
  result.status='MEASURED';result.variantA='MEASURED';result.phase='complete';
}catch(e){
  const msg=String(e?.message??'');
  result.failure=/^[a-z0-9.-]{1,120}$/i.test(msg)?msg:'firefox-a-unclassified-fixture-error';
  process.exitCode=1;
}finally{
  result.magentaAcquiredInRam=result.race.length?result.race.filter(x=>x.magenta===true).length:null;
  result.rawFramesSampledInRaces=result.race.filter(x=>typeof x.magenta==='boolean').length;
  result.racesCompleted=result.race.length;
  result.magentaPersistedToDisk=result.diagnostics.finalVault?.magentaPersistedToDisk??null;
  configure('network',{attributedRequestCount:ordinary>0?count:null,ordinaryPositiveCount:ordinary,proxyTripsUnattributed:proxyTrips,
    scope:'non-forwarding proxy + BiDi page and available initiator attribution; no strict event-page attribution guarantee'});
  if(ws?.readyState===WebSocket.OPEN)ws.close();
  if(sessionId)await webdriver('/session/'+sessionId,'DELETE').catch(()=>{});
  if(launcher?.exitCode===null){launcher.kill();await Promise.race([once(launcher,'exit'),sleep(1600)]).catch(()=>{});}
  await close(fixture);
  await rm(root,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
  await mkdir(process.env.OUT,{recursive:true});
  await writeFile(join(process.env.OUT,'firefox-'+process.platform+'-'+variant+'.json'),JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify(result));
}
