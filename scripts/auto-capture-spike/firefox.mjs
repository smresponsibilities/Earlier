import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as sleep} from 'node:timers/promises';

assert.equal(process.env.GITHUB_ACTIONS,'true');
assert(process.env.OUT&&/^[0-9a-f]{40}$/.test(process.env.EXPECTED_SHA||''));
const sha=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
assert.equal(sha,process.env.EXPECTED_SHA);
const dir=await mkdtemp(join(tmpdir(),'earlier-firefox-spike-'));
const profile=join(dir,'profile'), dist=join(dir,'extension');
await mkdir(profile); await mkdir(dist);
const addonId='capture-spike-test@earlier.invalid', uuid='f127aff2-bb08-4419-9d46-bc72de93e218';
const result={schema:1,engine:'firefox',platform:process.platform,sha,status:'BLOCKED',variantA:'NOT MEASURED',variantB:'NOT MEASURED'};
let child, ws;
try {
  const exec=process.env.EARLIER_FIREFOX_EXECUTABLE||'firefox';
  if(process.platform==='win32') {
    assert(process.env.EARLIER_FIREFOX_EXECUTABLE,'Expected Firefox executable');
    const id=JSON.parse(execFileSync('pwsh.exe',['-NoProfile','-Command',"$ErrorActionPreference='Stop'; $x=$env:EARLIER_FIREFOX_EXECUTABLE; $s=Get-AuthenticodeSignature -LiteralPath $x; if($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch 'O=Mozilla Corporation') { throw 'Firefox signature not valid' }; @{version=(Get-Item -LiteralPath $x).VersionInfo.ProductVersion; signed=$true} | ConvertTo-Json -Compress"],{encoding:'utf8',timeout:20000}));
    assert.equal(id.signed,true);
    result.identity=id;
  }
  await writeFile(join(profile,'user.js'),'user_pref("extensions.webextensions.uuids", '+JSON.stringify(JSON.stringify({[addonId]:uuid}))+');\n');
  const manifest={manifest_version:3,name:'Earlier Firefox Synthetic Capability Probe',version:'0.0.1',
    browser_specific_settings:{gecko:{id:addonId}},
    permissions:['activeTab','tabCapture'],optional_host_permissions:['<all_urls>'],optional_permissions:['idle'],
    content_security_policy:{extension_pages:"script-src 'self'; object-src 'none'; connect-src 'none'"}};
  result.manifest=manifest;
  await writeFile(join(dist,'manifest.json'),JSON.stringify(manifest));
  await writeFile(join(dist,'probe.html'),'<!doctype html><title>Synthetic Firefox permission probe</title>');
  child=spawn(exec,['--headless','--no-remote','--profile',profile,'--remote-debugging-port','0','about:blank'],
    {stdio:['ignore','pipe','pipe'],env:{...process.env,MOZ_REMOTE_ALLOW_SYSTEM_ACCESS:'1'}});
  let timer;
  const endpoint=await new Promise((resolve,reject)=>{
    const read=b=>{const url=/WebDriver BiDi listening on (ws:\/\/127[.]0[.]0[.]1:\d+)/.exec(String(b))?.[1]; if(url){clearTimeout(timer);resolve(url);}};
    child.stdout.on('data',read);child.stderr.on('data',read);child.once('error',reject);child.once('exit',()=>reject(new Error('firefox-exited')));
    timer=setTimeout(()=>reject(new Error('firefox-bidi-timeout')),20000);
  }).finally(()=>clearTimeout(timer));
  ws=new WebSocket(endpoint+'/session');
  await Promise.race([once(ws,'open'),once(ws,'error').then(()=>{throw new Error('bidi-open-failed');})]);
  let sequence=0;
  const send=(method,params)=>new Promise((resolve,reject)=>{
    const id=++sequence;
    const end=()=>{clearTimeout(timer);ws.removeEventListener('message',receive);};
    const receive=event=>{
      const m=JSON.parse(event.data);
      if(m.id!==id)return;
      end();
      m.type==='success'?resolve(m.result):reject(new Error(method+'-rejected'));
    };
    const timer=setTimeout(()=>{end();reject(new Error(method+'-timed-out'));},15000);
    ws.addEventListener('message',receive);
    ws.send(JSON.stringify({id,method,params}));
  });
  const session=await send('session.new',{capabilities:{alwaysMatch:{}}});
  result.version=session.capabilities?.browserVersion??null;
  const loaded=await send('webExtension.install',{extensionData:{type:'path',path:dist}});
  assert.equal(loaded.extension,addonId);
  const context=(await send('browsingContext.getTree',{maxDepth:0})).contexts[0].context;
  await send('browsingContext.navigate',{context,url:'moz-extension://'+uuid+'/probe.html',wait:'complete'});
  const probe=await send('script.evaluate',{target:{context},awaitPromise:true,expression:"(async()=>JSON.stringify({visibleTab:typeof browser.tabs.captureVisibleTab==='function', tabCapture:typeof browser.tabCapture?.getMediaStreamId==='function', offscreen:!!browser.offscreen, tabCaptureGrantEnumerated:(await browser.permissions.getAll()).permissions.includes('tabCapture'), freshHostGrant:await browser.permissions.contains({origins:['<all_urls>']})}))()"});
  assert.equal(probe.type,'success');
  result.capabilities=JSON.parse(probe.result.value);
  assert.equal(result.capabilities.freshHostGrant,false);
  result.variantA=result.capabilities.visibleTab?'API AVAILABLE IN THIS DECLARED ACTIVE-TAB DIAGNOSTIC':'API NOT EXPOSED BEFORE A GRANT; see separate capture lane';
  result.variantB=result.capabilities.tabCapture?'API EXISTS; stream suite NOT RUN':'NOT SUPPORTED: tabCapture API absent';
  result.status='CAPABILITY PROBE ONLY';
  await send('webExtension.uninstall',{extension:addonId});
  await send('browser.close',{}).catch(()=>{});
} catch (e) {
  result.failure=/^[a-zA-Z.-]{1,100}$/.test(String(e?.message))?String(e.message):'firefox-probe-unattested';
  process.exitCode=1;
} finally {
  ws?.close();
  if(child?.exitCode===null) {
    child.kill();
    await Promise.race([once(child,'exit'),sleep(2200)]).catch(()=>{});
  }
  await rm(dir,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
  await mkdir(process.env.OUT,{recursive:true});
  await writeFile(join(process.env.OUT,'firefox-'+process.platform+'.json'),JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify(result));
}
