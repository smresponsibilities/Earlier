import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyFirefoxReel } from './firefox-reel.mjs';
import { createFixture } from '../smoke/windows-fixture-server.mjs';
import { fileURLToPath } from 'node:url';
const native=process.env.EARLIER_WINDOWS_NATIVE_FIREFOX==='1';
const historyMode=process.env.EARLIER_WINDOWS_FIREFOX_HISTORY_MODE;
const historyDiagnostic=process.env.EARLIER_WINDOWS_FIREFOX_HISTORY_DIAGNOSTIC==='1'||Boolean(historyMode);
assert(!historyMode||['deny','grant','revoke'].includes(historyMode),'Invalid Firefox native History scenario');
assert(!historyDiagnostic || native,'Firefox History diagnostics require the signed Windows lane');
const evidenceKey = 'earlier-native-fixture-inline-thumbnail';
const thumbnailProbe = `
  (() => {
    const success = 'Screenshot saved in this browser.';
    const denial = 'Screenshot was not saved. Reopen on a permitted tab and try again.';
    const check = () => {
      const section = document.querySelector('.manual-save');
      const status = section?.querySelector('[role=status]')?.textContent;
      const canvas = section?.querySelector('canvas[aria-label="Screenshot just saved locally"]');
      if (canvas && document.visibilityState === 'visible' && document.hasFocus()) {
        if (status === success && !canvas.hidden && canvas.getClientRects().length &&
            canvas.getContext('2d')?.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data[3] > 0) {
          void browser.storage.local.set({${JSON.stringify(evidenceKey)}: 'visible-painted-native-popup'});
          return;
        }
        if (status === denial && canvas.hidden && !canvas.getClientRects().length) {
          void browser.storage.local.set({${JSON.stringify(evidenceKey)}: 'hidden-after-policy-denial'});
          return;
        }
      }
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  })();
`;
const executable=process.env.EARLIER_FIREFOX_EXECUTABLE;
const testedSha=process.env.EARLIER_EXPECTED_SHA;
const receiptDirectory=process.env.EARLIER_FIREFOX_RECEIPT_DIRECTORY;
if(native){
  assert.equal(process.platform,'win32','Signed Firefox native gate needs Windows');
  assert(executable && receiptDirectory && /^[0-9a-f]{40}$/.test(testedSha??''),'Native Firefox gate requires signed executable and exact-checkout receipt inputs');
  assert.equal(execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),testedSha);
}

let path=fileURLToPath(new URL('../../apps/extension/.output/firefox-mv3/',import.meta.url));
const addonId='earlier@shivammahajan.com';
const uuid='ef020455-4501-47d0-97e5-ba6189d6f498';
const profile=await mkdtemp(join(tmpdir(),'earlier-t05-firefox-'));
const downloads=join(profile,'fixture-downloads');
await mkdir(downloads);
const prefs={
  'extensions.webextensions.uuids':JSON.stringify({[addonId]:uuid}),
  'browser.download.folderList':2,
  'browser.download.dir':downloads,
  'browser.download.useDownloadDir':true,
  'browser.helperApps.neverAsk.saveToDisk':'video/webm,application/octet-stream',
};
await writeFile(join(profile,'user.js'),Object.entries(prefs).map(([key,value])=>
  'user_pref('+JSON.stringify(key)+', '+JSON.stringify(value)+');').join('\n')+'\n');
if(native){
  const signedFile=JSON.parse(execFileSync('pwsh.exe',[
    '-NoProfile','-NonInteractive','-Command',
    "$ErrorActionPreference='Stop'; $p=$env:EARLIER_FIREFOX_EXECUTABLE; $s=Get-AuthenticodeSignature -LiteralPath $p; if ($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch '(?:^|,\\s*)O=Mozilla Corporation(?:,|$)') { throw 'Expected valid Mozilla Authenticode signature' }; $f=Get-Item -LiteralPath $p; @{version=$f.VersionInfo.ProductVersion;sha256=(Get-FileHash -Algorithm SHA256 -LiteralPath $p).Hash.ToLowerInvariant()} | ConvertTo-Json -Compress"
  ],{encoding:'utf8',timeout:30_000}));
  assert(signedFile.version && /^[0-9a-f]{64}$/.test(signedFile.sha256));
  const original=path;
  path=join(profile,'test-addon');
  await cp(original,path,{recursive:true});
  const manifestPath=join(path,'manifest.json');
  const manifest=JSON.parse(await readFile(manifestPath,'utf8'));
  assert((manifest.permissions??[]).includes('activeTab'));
  assert.equal((manifest.host_permissions??[]).length,0);
  if(historyDiagnostic){
    assert(!(manifest.permissions??[]).includes('history'),'History must not be granted standing permission');
    assert.deepEqual(manifest.optional_permissions,['history']);
  }
  manifest.commands??={};
  manifest.commands._execute_action??={suggested_key:{default:'Ctrl+Shift+Y'}};
  assert.equal(manifest.commands._execute_action.suggested_key?.default,'Ctrl+Shift+Y');
  await writeFile(manifestPath,JSON.stringify(manifest));
  const popupPath=join(path,'popup.html');
  const popupHtml=await readFile(popupPath,'utf8');
  assert(popupHtml.includes('</body>'),'Native test addon popup has no body terminator');
  await writeFile(join(path,'native-thumbnail-evidence.js'),thumbnailProbe);
  await writeFile(popupPath,popupHtml.replace('</body>','<script src="/native-thumbnail-evidence.js"></script></body>'));
  await mkdir(receiptDirectory,{recursive:true});
  await writeFile(join(receiptDirectory,'browser.json'),JSON.stringify({testedSha,...signedFile,temporarilyInstalledTestManifest:true},null,2)+'\n');
}
const exec=executable || (await import(new URL('../../.test-tools/node_modules/playwright/index.mjs', import.meta.url).href)).firefox.executablePath();
// Mozilla documents this child-only switch for automation of privileged
// browser pages. Use it only in the isolated hosted native-test profile to
// set up onboarding and inspect the local vault; the Save still uses OS input.
// https://source.firefox.dev/docs/remote/Security.html
const childEnv={...process.env};
if(native) childEnv.MOZ_REMOTE_ALLOW_SYSTEM_ACCESS='1';
const child=spawn(exec,[...(native?[]:['--headless']),'--no-remote','--profile',profile,'--remote-debugging-port','0','about:blank'],
  {stdio:['ignore','pipe','pipe'],env:childEnv});
let ws,timer,server,command;
try {
  const endpoint=await new Promise((resolve,reject)=>{
    const read=b=>{
      const url=/WebDriver BiDi listening on (ws:\/\/127[.]0[.]0[.]1:\d+)/.exec(String(b))?.[1];
      if(url) resolve(url);
    };
    child.stdout.on('data',read); child.stderr.on('data',read);
    child.once('error',reject); child.once('exit',code=>reject(new Error('Firefox exited: '+code)));
    timer=setTimeout(()=>reject(new Error('Firefox BiDi did not start')),20000);
  });
  clearTimeout(timer);
  ws=new WebSocket(endpoint+'/session');
  await Promise.race([once(ws,'open'),once(ws,'error').then(()=>{throw new Error('BiDi websocket failed');})]);
  let next=0;
  command=function(method,params) {
    const id=++next;
    return new Promise((resolve,reject)=>{
      const done=event=>{
        const msg=JSON.parse(event.data);
        if(msg.id!==id)return;
        cleanup();
        if(msg.type==='success') resolve(msg.result);
        else reject(new Error(method+': '+msg.error+' '+msg.message));
      };
      const limit=setTimeout(()=>{cleanup();reject(new Error(method+' timed out'));},20000);
      const cleanup=()=>{clearTimeout(limit);ws.removeEventListener('message',done);};
      ws.addEventListener('message',done);
      ws.send(JSON.stringify({id,method,params}));
    });
  };
  await command('session.new',{capabilities:{alwaysMatch:{}}});
  const initial=(await command('browsingContext.getTree',{maxDepth:0})).contexts[0].context;
  const install=await command('webExtension.install',{extensionData:{type:'path',path}});
  assert.equal(install.extension,addonId);
  const tree=await command('browsingContext.getTree',{maxDepth:0});
  const context=tree.contexts[0].context;
  if(native){
    const deny=process.env.EARLIER_NATIVE_DENIAL_ONLY==='1';
    const origin='moz-extension://'+uuid;
    const evalIn=async(context,expression)=>{
      const result=await command('script.evaluate',{target:{context},expression,awaitPromise:true});
      assert.equal(result.type,'success','Fixture script evaluation failed');
      return result.result.value;
    };
    const poll=async(check,label)=>{
      for(let i=0;i<75;i++){
        const value=await check();
        if(value)return value;
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      throw new Error(label);
    };
    const contexts=async()=>(await command('browsingContext.getTree',{maxDepth:0})).contexts;
    const navigate=(context,url)=>{
      const allowedExtensionPage=url===origin+'/welcome.html'||url===origin+'/rewind.html';
      const fixtureBase=server?.listening?'http://127.0.0.1:'+server.address().port:null;
      const allowedFixturePage=fixtureBase && (url===fixtureBase+'/login'||url===fixtureBase+'/article?tab=1#section-2');
      assert(allowedExtensionPage||allowedFixturePage,'Native Firefox driver only navigates to known test pages');
      return command('browsingContext.navigate',{context,url,wait:'complete'});
    };
    const welcome=tree.contexts.find(tab=>tab.url===origin+'/welcome.html');
    const setup=welcome?.context??(await command('browsingContext.create',{type:'tab'})).context;
    if(!welcome) await navigate(setup,origin+'/welcome.html');
    if(historyDiagnostic){
      let fixtureSite;
      if(historyMode){
        server=createFixture();
        server.listen(0,'127.0.0.1');
        await once(server,'listening');
        fixtureSite='http://127.0.0.1:'+server.address().port;
        await navigate(setup,fixtureSite+'/article?tab=1#section-2');
        await navigate(setup,fixtureSite+'/login');
        await navigate(setup,origin+'/welcome.html');
      }
      await poll(()=>evalIn(setup,'(()=>{const b=[...document.querySelectorAll("main button")].find(b=>b.textContent.trim()==="Next"&&!b.disabled&&b.getClientRects().length);if(!b)return false;b.click();return true})()'),'Firefox Welcome History step did not open');
      const { diagnoseFirefoxHistory } = await import('../history-gate/firefox-history-diagnostic.mjs');
      await diagnoseFirefoxHistory({setup,evalIn,poll,command,child,executable,profile,testedSha,receiptDirectory,
        navigate,origin,fixtureSite,mode:historyMode??'observe'});
    } else {
    for(const caption of ['Next','Skip import','Next','Start Visual Timeline']){
      await poll(()=>evalIn(setup,'(()=>{const target=[...document.querySelectorAll("button")].find(e=>e.textContent.trim()==='+JSON.stringify(caption)+'&&!e.disabled&&e.getClientRects().length);if(!target)return false;target.click();return true})()'),'Welcome fixture step not available');
    }
    const overviewURL=await poll(()=>evalIn(setup,'[...document.querySelectorAll("a")].find(e=>e.textContent.trim()==="Open full overview")?.href??""'),'Onboarding did not finish');
    assert.equal(overviewURL,origin+'/rewind.html','Onboarding did not link to this addon’s own Overview');
    await navigate(setup,overviewURL);
    await poll(()=>evalIn(setup,'document.body?.innerText.includes("No saved moments yet.")'),'Fresh vault was not empty');
    server=createFixture();
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const site='http://127.0.0.1:'+server.address().port;
    const targetURL=site+(deny?'/login':'/article?tab=1#section-2');
    const target=initial===setup?(await command('browsingContext.create',{type:'tab'})).context:initial;
    await navigate(target,targetURL);
    await command('browsingContext.activate',{context:target});
    await poll(()=>evalIn(target,'location.href==='+JSON.stringify(targetURL)+' && document.visibilityState==="visible"'),'Exact local fixture is not the active Firefox tab');
    assert((await contexts()).some(tab=>tab.context===target&&tab.url===targetURL));
    const status=deny?'Screenshot was not saved. Reopen on a permitted tab and try again.':'Screenshot saved in this browser.';
    // UI Automation uses the native .NET Framework assemblies. Do not let
    // the job's PowerShell 7 module path leak into Windows PowerShell 5.
    const frameworkPowerShell=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0');
    const helper=spawnSync(join(frameworkPowerShell,'powershell.exe'),[
      '-STA','-NoProfile','-NonInteractive','-File',fileURLToPath(new URL('../capture-gate/windows-firefox-action.ps1',import.meta.url)),
      '-BrowserPid',String(child.pid),'-BrowserExecutable',executable,'-ProfileDirectory',profile,'-ExpectedStatus',status,'-Scenario',deny?'denial':'positive',
    ],{stdio:['ignore','pipe','inherit'],encoding:'utf8',timeout:50_000,env:{...process.env,PSModulePath:join(frameworkPowerShell,'Modules'),EARLIER_NATIVE_WAIT_INLINE:'1'}});
    const nativeOutput=helper.stdout??'';
    for(const line of nativeOutput.split(/\r?\n/)){
      if(/^Firefox native input phase=/.test(line)) console.log(line);
    }
    assert.equal(helper.status,0,'Windows native Firefox input helper failed');
    const transport=[...nativeOutput.matchAll(/^earlier-native-save-input=(mouse|keyboard)\r?$/gm)];
    assert.equal(transport.length,1,'Missing or ambiguous Firefox native input transport evidence');
    const nativeInput='os-shortcut-and-'+transport[0][1];
    const rows=JSON.parse(await evalIn(setup,'new Promise((resolve,reject)=>{const req=indexedDB.open("earlier-vault-v1");req.onerror=()=>reject(req.error);req.onsuccess=()=>{const db=req.result;const r=db.transaction("frames").objectStore("frames").getAll();r.onsuccess=()=>{db.close();resolve(JSON.stringify(r.result.map(({url,bytes})=>({url,bytes}))));};r.onerror=()=>{db.close();reject(r.error);};};})'));
    assert.equal(rows.length,deny?0:1);
    if(!deny){
      assert.equal(rows[0].url,site+'/','Persist only the local fixture origin');
      assert(rows[0].bytes>0,'Positive fixture has no saved pixels');
    }
    // The exact fixture tab stays active and the native popup stays open until evidence is read.
    // Only a categorical observation leaves the test profile; no image data is written to reports.
    const expectedInline=deny?'hidden-after-policy-denial':'visible-painted-native-popup';
    const inlineThumbnailEvidence=await poll(()=>evalIn(setup,
      'browser.storage.local.get('+JSON.stringify(evidenceKey)+').then(record => record['+JSON.stringify(evidenceKey)+'] ?? "")'),
    'Native Firefox popup did not expose the expected inline thumbnail evidence');
    assert.equal(inlineThumbnailEvidence,expectedInline);
    const report={engine:'signed-mozilla-firefox',nativeInput,scenario:deny?'policy-denial':'query-anchor-save',durableRows:rows.length,preClickProtectedPage:deny,inlineThumbnailEvidence,testedSha,temporarilyInstalledTestManifest:true,physicalWindows:false};
    await writeFile(join(receiptDirectory,report.scenario+'.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
    console.log(JSON.stringify(report));
    }
    await command('webExtension.uninstall',{extension:addonId});
  } else {
  await command('browsingContext.navigate',{context,url:'moz-extension://'+uuid+'/popup.html',wait:'complete'});
  const x=await command('script.evaluate',{target:{context},awaitPromise:true,expression:`(async()=>{
    const canvas=document.createElement('canvas'); canvas.width=96; canvas.height=64;
    const p=canvas.getContext('2d'); p.fillStyle='#7392bb'; p.fillRect(0,0,96,64);
    const jpeg=canvas.toDataURL('image/jpeg',0.9);
    const navigation={tabId:20,openerTabId:null,navigationId:'fixture',url:'https://fixture.test/firefox'};
    const request={route:'synthetic-image',jpeg,navigation};
    const first=await browser.runtime.sendMessage(request);
    const second=await browser.runtime.sendMessage(request);
    return JSON.stringify({first,second});
  })()`});
  assert.equal(x.type,'success',JSON.stringify(x));
  const {first,second}=JSON.parse(x.result.value);
  assert.equal(first?.duplicate,false,JSON.stringify(first));
  assert.equal(first.mime,'image/webp');
  assert.deepEqual(Object.keys(first).sort(),['bytes','duplicate','hash','height','mime','width']);
  assert.equal(second?.duplicate,true,JSON.stringify(second));
  await verifyFirefoxReel({command,context,rewind:'moz-extension://'+uuid+'/rewind.html',downloads});
  await command('webExtension.uninstall',{extension:addonId});
  console.log('Packaged Firefox MV3 event page returned WebP metadata, then a session duplicate.');
  }
} finally {
  if(native && ws?.readyState===WebSocket.OPEN && command){
    await Promise.race([command('browser.close',{}).catch(()=>{}),new Promise(resolve=>setTimeout(resolve,2500))]);
  }
  if(server?.listening){server.closeAllConnections(); await new Promise(resolve=>server.close(resolve));}
  clearTimeout(timer);
  ws?.close();
  if(child.exitCode===null) {
    child.kill();
    await Promise.race([once(child,'exit'),new Promise(resolve=>setTimeout(resolve,2500))]);
  }
  await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:100});
}
