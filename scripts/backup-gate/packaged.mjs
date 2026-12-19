import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {launchOfficialEdge} from '../smoke/official-edge.mjs';
const {chromium} = await import(new URL('../../.test-tools/node_modules/playwright/index.mjs',import.meta.url).href);
const mode=process.argv[2]??'chromium';
assert(['chromium','official-edge','native-edge-save-as'].includes(mode),'Unknown backup gate mode');
const nativeSaveAs=mode==='native-edge-save-as';
const build=mode==='chromium'?'chrome-mv3':'edge-mv3';
const dist=fileURLToPath(new URL('../../apps/extension/.output/'+build+'/',import.meta.url));
const profile = await mkdtemp(join(tmpdir(),'earlier-backup-smoke-'));
const downloads=join(profile,'synthetic-downloads');
let context;
try {
  let origin, version, executablePath;
  if(mode!=='chromium'){
    if (nativeSaveAs) {
      const preferences=join(profile,'Default');
      await mkdir(preferences,{recursive:true});
      await mkdir(downloads,{recursive:true});
      await writeFile(join(preferences,'Preferences'),JSON.stringify({download:{prompt_for_download:true,default_directory:downloads,directory_upgrade:true},savefile:{default_directory:downloads}}),{flag:'wx'});
    }
    const result=await launchOfficialEdge(chromium,profile,dist,{native:nativeSaveAs,browserOwnedDownloads:nativeSaveAs});
    if(nativeSaveAs) assert(!result.blocked,result.blocked);
    if(result.blocked){
      console.log(result.blocked+(result.version?' ('+result.version+')':''));
      process.exitCode=2;
    }else{
      ({context,origin,version,executablePath}=result);
      if(nativeSaveAs){
        await verifyNativeDownloadPrompt(context);
        // Native launch bypasses Playwright download setup entirely. Do not send Browser.setDownloadBehavior here.
        console.log(JSON.stringify({phase:'native-save-as-transport',browserOwnedDownloads:true,playwrightDownloadOverride:false}));
      }
    }
  }else{
    const executablePath=process.env.EARLIER_CHROMIUM_EXECUTABLE;
    context=await chromium.launchPersistentContext(profile,{...(executablePath?{executablePath}:{channel:'chromium'}),
      acceptDownloads:true,args:['--disable-extensions-except='+dist,'--load-extension='+dist]});
    const sw=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker',{timeout:15000});
    origin='chrome-extension://'+new URL(sw.url()).host;
    version=context.browser()?.version();
  }
  if(context)await checkBackup(context,origin,version,executablePath);
}finally{try { await context?.close(); } finally { await rm(profile,{recursive:true,force:true,maxRetries:4,retryDelay:250}); }}

async function verifyNativeDownloadPrompt(context) {
  const settings=await context.newPage();
  try {
    await settings.goto('edge://settings/downloads',{waitUntil:'domcontentloaded'});
    const label=/ask (?:me )?(?:what to do with (?:each|every) download|where to save (?:each|every) file|where to save (?:downloaded files|downloads))/i;
    const discovery=async()=>{
      const screenshotFreeShape=await settings.evaluate(async ()=>{
        const counts={shadowHosts:0,roleToggles:0,customToggles:0,knownPromptPref:null};
        const roots=[document];
        while(roots.length && counts.shadowHosts<=100){
          for(const entry of roots.shift().querySelectorAll('*')){
            if(entry.shadowRoot){roots.push(entry.shadowRoot);counts.shadowHosts++;}
            if(entry.matches('[role=switch],[role=checkbox]'))counts.roleToggles++;
            if(entry.matches('settings-toggle-button,edge-toggle-button,cr-toggle,fluent-switch,mwc-switch'))counts.customToggles++;
          }
        }
        if(globalThis.chrome?.settingsPrivate?.getPref){
          counts.knownPromptPref=await Promise.race([
            new Promise(resolve=>chrome.settingsPrivate.getPref('download.prompt_for_download',pref=>resolve(typeof pref?.value==='boolean'?pref.value:null))),
            new Promise(resolve=>setTimeout(()=>resolve(null),500)),
          ]);
        }
        return counts;
      }).catch(()=>({shadowHosts:0,roleToggles:0,customToggles:0,knownPromptPref:null}));
      return {...screenshotFreeShape,internalDownloadsPage:settings.url().startsWith('edge://settings/downloads')};
    };
    const role=settings.getByRole('switch',{name:label}).or(settings.getByRole('checkbox',{name:label}));
    const custom=settings.locator('settings-toggle-button,edge-toggle-button,fluent-switch,mwc-switch')
      .filter({hasText:label});
    const state=toggle=>toggle.evaluate(node=>{
      const read=element=>{
        const aria=element.getAttribute('aria-checked');
        if(aria==='true'||aria==='false')return aria==='true';
        return typeof element.checked==='boolean'?element.checked:null;
      };
      return read(node)??Array.from(node.shadowRoot?.querySelectorAll('[role=switch],[role=checkbox],cr-toggle,input[type=checkbox]')??[])
        .map(read).find(value=>value!==null)??null;
    });
    const candidates=async locator=>{
      const hits=[];
      for(const match of (await locator.all()).slice(0,16)){
        if(await match.isVisible()&&await state(match)!==null) hits.push(match);
      }
      return hits;
    };
    const locate=async budget=>{
      const deadline=Date.now()+budget;
      do {
        const primary=await candidates(role);
        if(primary.length===1)return {toggle:primary[0],method:'accessible-toggle'};
        if(primary.length>1)return {multiple:true};
        const secondary=await candidates(custom);
        if(secondary.length===1)return {toggle:secondary[0],method:'associated-custom-toggle'};
        if(secondary.length>1)return {multiple:true};
        await delay(150);
      } while(Date.now()<deadline);
      return {};
    };
    const first=await locate(9000);
    const info=await discovery();
    assert(info.internalDownloadsPage,'Signed Edge internal downloads settings were not reached');
    if(first.multiple)throw new Error('Multiple Edge download prompt controls matched; no browser setting was changed');
    if(!first.toggle){
      console.log(JSON.stringify({phase:'native-download-settings',observation:'no-visible-prompt-toggle',...info}));
      // Exact known pref read from the browser is only an admission diagnostic.
      // It never substitutes for the signed native dialog and file hold proof.
      assert.equal(info.knownPromptPref,true,'Edge download prompt configuration could not be verified');
      return;
    }
    const before=await state(first.toggle);
    assert.notEqual(before,null,'Edge did not expose readable download prompt state');
    if(!before) await first.toggle.click({timeout:4000});
    await settings.reload({waitUntil:'domcontentloaded'});
    const after=await locate(9000);
    const afterInfo=await discovery();
    const persisted=!after.multiple && (after.toggle?await state(after.toggle):afterInfo.knownPromptPref)===true;
    console.log(JSON.stringify({phase:'native-download-settings',method:first.method,promptEnabledBefore:before,promptEnabledAfter:persisted,...afterInfo}));
    assert(persisted,'Edge download prompt setting did not persist');
  } finally { await settings.close(); }
}

async function observeNativeDownload(context) {
  const page=await context.newPage();
  try {
    await page.goto('edge://downloads/all',{waitUntil:'domcontentloaded',timeout:4500});
    await delay(400);
    return await page.evaluate(()=>{
      const pending=[document];
      let downloadManagerPresent=false,expectedDownloadPresent=false,expectedDownloadState='not-observed',seen=0;
      while(pending.length&&seen<5000){
        for(const el of pending.shift().querySelectorAll('*')){
          if(++seen>=5000)break;
          if(el.shadowRoot)pending.push(el.shadowRoot);
          if(el.localName==='downloads-manager')downloadManagerPresent=true;
          if(el.localName!=='downloads-item')continue;
          const data=el.data??el.item??{};
          const title=[data.fileName,data.filePath,el.shadowRoot?.textContent].some(v=>typeof v==='string'&&v.includes('earlier-metadata-v1.json'));
          if(!title)continue;
          expectedDownloadPresent=true;
          const state=String(data.state??'').toUpperCase();
          expectedDownloadState=['COMPLETE','IN_PROGRESS','INTERRUPTED','CANCELLED','PAUSED'].includes(state)?state:'other';
        }
      }
      return {downloadManagerPresent,expectedDownloadPresent,expectedDownloadState};
    });
  } catch {
    return {downloadManagerPresent:false,expectedDownloadPresent:false,expectedDownloadState:'unavailable'};
  } finally { await page.close().catch(()=>{}); }
}

async function checkBackup(context,origin,version,executablePath){
  const p=await context.newPage();
  await p.goto(origin+'/rewind.html');
  const storage=p.locator('details.storage');
  const storageSummary=storage.locator('summary');
  const input = p.getByLabel('Import metadata backup');
  const openStorage=async()=>{
    assert.equal(await storage.evaluate(node=>node.open),false,'Storage disclosure starts closed');
    assert.equal(await input.isVisible(),false);
    await storageSummary.press('Enter');
    await input.waitFor();
  };
  await p.getByText('No saved moments yet.').waitFor();
  await openStorage();
  let accept=true;
  p.on('dialog',d=>accept?d.accept():d.dismiss());
  const id='12345678-1234-4123-a123-123456789abc';
  const missing='12345678-1234-4123-a123-123456789abd';
  const fixture={version:1,exclusions:['https://example.com'],labels:[{frameId:id,title:'Restored label'},{frameId:missing,title:'Absent label'}],pins:[id,missing]};
  await p.evaluate(async id=>{
    await chrome.storage.local.set({'earlier-privacy-v1':{pauseUntil:1234,excludedDomains:['existing.test']}});
    const ts=Date.now();
    const d=new Date(ts); const day=[d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-');
    await new Promise((resolve,reject)=>{
      const r=indexedDB.open('earlier-vault-v1');
      r.onerror=()=>reject(r.error);
      r.onsuccess=()=>{
        const db=r.result, t=db.transaction(['frames','segments'],'readwrite');
        t.oncomplete=()=>{db.close();resolve()};t.onabort=()=>reject(t.error);
        t.objectStore('frames').put({id,ts,day,segment:id,url:'https://captured.test/',domain:'captured.test',file:'fixture.webp',bytes:3,reelOffsetMs:null,stripIndex:null,dpr:1,zoomFactor:1,source:'browser'});
        t.objectStore('segments').put({id,day,start:ts,status:'ready',pinned:false,pinKey:0});
      };
    });
  },id);
  const storageState=()=>p.evaluate(async id=>{
    const options=(await chrome.storage.local.get('earlier-privacy-v1'))['earlier-privacy-v1'];
    const db=await new Promise((resolve,reject)=>{
      const r=indexedDB.open('earlier-vault-v1');
      r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
    });
    const read=request=>new Promise((resolve,reject)=>{
      request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
    });
    try{
      const tx=db.transaction(['frames','segments','settings']);
      const [frameCount,segment,record]=await Promise.all([
        read(tx.objectStore('frames').count()),read(tx.objectStore('segments').get(id)),
        read(tx.objectStore('settings').get('overview-edits-v1')),
      ]);
      return {options,frameCount,pinned:segment.pinned,labels:Object.keys(record?.edits??{}).length};
    }finally{db.close();}
  },id);
  const baseline=await storageState();
  const upload=(name,inputValue)=>input.setInputFiles({name,mimeType:'application/json',buffer:Buffer.from(JSON.stringify(inputValue))});
  await upload('invalid.json',{...fixture,history:[{url:'https://private-fixture.test/'}]});
  await p.getByText('Could not import metadata.',{exact:false}).waitFor();
  assert.deepEqual(await storageState(),baseline,'Rejected history-bearing backup modified local state');
  await upload('invalid-policy.json',{...fixture,exclusions:['file:///synthetic']});
  // Waiting for the input to re-enable observes completion, not stale status text.
  await p.waitForFunction(()=>!document.querySelector('input[type=file]').disabled);
  await p.getByText('Could not import metadata.',{exact:false}).waitFor();
  assert.deepEqual(await storageState(),baseline,'Invalid scheme changed settings or vault');
  accept=false;
  const canceled=p.waitForEvent('dialog');
  await upload('cancel.json',fixture);
  await canceled;
  assert.deepEqual(await storageState(),baseline,'Cancel changed settings or vault');
  accept=true;
  await upload('valid.json',fixture);
  await p.getByText('Imported metadata: 1 exclusions added, 1 labels and 1 pins matched, 2 unmatched.',{exact:true}).waitFor();
  await p.getByRole('button',{name:/Restored label.*Pinned/}).waitFor();

  let payload, delayedMs, nativeFile;
  const exportButton=p.getByRole('button',{name:'Export metadata backup'});
  if(nativeSaveAs) {
    nativeFile=join(downloads,'earlier-metadata-v1.json');
    await p.bringToFront();
    await exportButton.evaluate(node=>{
      globalThis.earlierFixtureExportEvidence={count:0,trusted:false,active:false};
      node.addEventListener('click',event=>{
        const evidence=globalThis.earlierFixtureExportEvidence;
        evidence.count++;
        evidence.trusted=event.isTrusted;
        evidence.active=navigator.userActivation?.isActive===true;
      },{capture:true,once:true});
    });
    await exportButton.focus();
    assert.equal(await exportButton.evaluate(node=>document.hasFocus()&&document.activeElement===node),true);
    // DOM focus is setup only. The PowerShell helper sends both real Windows keys,
    // checks the same native dialog before and after the delay, and then confirms.
    const nativeInput=spawnSync('pwsh.exe',['-STA','-NoProfile','-File',
      fileURLToPath(new URL('./windows-save-as.ps1',import.meta.url)),
      '-ExpectedBinary',executablePath,'-ExpectedFile',nativeFile],
    {encoding:'utf8',timeout:35000,windowsHide:true});
    // Child errors can contain paths and classic console text. Only emit bounded,
    // controlled evidence codes/booleans from the helper, never raw output.
    const proofLine=(nativeInput.stdout??'').split(/\r?\n/).filter(line=>line.trim().startsWith('{')).at(-1);
    const exportEvidence=await p.evaluate(()=>globalThis.earlierFixtureExportEvidence);
    let inputProof;
    try { inputProof=JSON.parse(proofLine??'null'); } catch { /* invalid receipt fails below */ }
    if(nativeInput.error||nativeInput.status!==0||!inputProof?.nativeSaveAs) {
      const allowedCodes=new Set(['auto-saved','dialog-not-observed','native-window-unavailable','native-input-failed']);
      const code=allowedCodes.has(inputProof?.code)?inputProof.code:'native-input-failed';
      const observed=await observeNativeDownload(context);
      console.error(JSON.stringify({phase:'native-save-as',code,exportClickObserved:exportEvidence?.count===1,
        exportTrusted:exportEvidence?.trusted===true,exportUserActive:exportEvidence?.active===true,
        expectedFixtureFileExists:await stat(nativeFile).then(s=>s.isFile()).catch(()=>false),...observed,flyoutFilename:inputProof?.flyoutFilename===true,
        flyoutSaveAs:inputProof?.flyoutSaveAs===true,signedForeground:inputProof?.signedForeground===true,
        ownedNativeDialogSeen:inputProof?.ownedNativeDialogSeen===true,
        sameProcessDialogCount:Math.min(20,Number(inputProof?.sameProcessDialogCount)||0),
        foregroundKind:['edge-window','dialog-save-as','dialog-other','other','none'].includes(inputProof?.foregroundKind)?inputProof.foregroundKind:'other'}));
      throw new Error('Native signed Edge Save As did not verify: '+code);
    }
    assert(exportEvidence?.count===1&&exportEvidence.trusted&&exportEvidence.active,'Trusted native export action was not observed');
    delayedMs=inputProof.heldMs;
    assert(inputProof.nativeSaveAs&&delayedMs>=2350,'Native dialog was not proven to remain open');
    const deadline=Date.now()+8000;
    while(Date.now()<deadline) {
      try { if ((await stat(nativeFile)).size>0) break; } catch(error) { if(error.code!=='ENOENT')throw error; }
      await delay(100);
    }
    payload=await readFile(nativeFile,'utf8');
  } else {
  // Observe the real blob without changing its URL, download or revoke behavior.
  await p.evaluate(()=>{
    const create=URL.createObjectURL.bind(URL);
    URL.createObjectURL=blob=>{
      const url=create(blob);
      if(blob.type==='application/json')globalThis.backupBlobFixture=url;
      return url;
    };
  });
  const download=p.waitForEvent('download');
  await exportButton.focus();
  await exportButton.press('Enter');
  const first=await download;
  assert.equal(first.suggestedFilename(),'earlier-metadata-v1.json');
  assert.equal(await first.failure(),null);
  payload=await readFile(await first.path(),'utf8');

  // A trusted keyboard activation requests the same blob after a real delay.
  // This is browser download evidence, not a native Save As dialog test.
  const before=performance.now();
  await delay(2500);
  await p.evaluate(()=>{
    const url=globalThis.backupBlobFixture;
    if(typeof url!=='string'||!url.startsWith('blob:chrome-extension://'))throw new Error('Backup did not create an extension-origin blob');
    const link=document.createElement('a');
    link.href=url;link.download='earlier-delayed-fixture.json';link.textContent='Download earlier fixture again';
    document.body.append(link);
  });
  const secondEvent=p.waitForEvent('download');
  await p.getByRole('link',{name:'Download earlier fixture again'}).press('Enter');
  const second=await secondEvent;
  assert.equal(second.suggestedFilename(),'earlier-delayed-fixture.json');
  assert.equal(await second.failure(),null);
  assert.equal(await readFile(await second.path(),'utf8'),payload);
  delayedMs=Math.floor(performance.now()-before);
  assert(delayedMs>=2400,'Delayed fixture download did not occur after the expected delay');
  }
  assert.deepEqual(JSON.parse(payload),{version:1,exclusions:['https://example.com','https://existing.test'],labels:[{frameId:id,title:'Restored label'}],pins:[id]});
  assert.ok(!payload.includes('captured.test')&&!payload.includes('fixture.webp'));
  assert.equal((await storageState()).options.pauseUntil,1234);


  // Clear only synthetic edits, not screenshots, then round-trip the actual file.
  await p.evaluate(async id=>{
    await chrome.storage.local.set({'earlier-privacy-v1':{pauseUntil:1234,excludedDomains:['existing.test']}});
    const db=await new Promise((resolve,reject)=>{
      const r=indexedDB.open('earlier-vault-v1');
      r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
    });
    try {
      await new Promise((resolve,reject)=>{
        const tx=db.transaction(['segments','settings'],'readwrite');
        tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
        tx.objectStore('settings').delete('overview-edits-v1');
        const segments=tx.objectStore('segments');
        const existing=segments.get(id);
        existing.onsuccess=()=>segments.put({...existing.result,pinned:false,pinKey:0});
      });
    }finally{db.close();}
  },id);
  await p.reload();
  await openStorage();
  await input.setInputFiles(nativeFile ?? {name:'downloaded.json',mimeType:'application/json',buffer:Buffer.from(payload)});
  await p.getByText('Imported metadata: 1 exclusions added, 1 labels and 1 pins matched, 0 unmatched.',{exact:true}).waitFor();
  await p.getByRole('button',{name:/Restored label.*Pinned/}).waitFor();
  assert.equal((await storageState()).frameCount,1);
  const receipt={status:'PASS',mode,version,build,negativePolicy:true,cancelUnchanged:true,
    keyboardExport:true,backupRoundtrip:true,delayedMs,nativeSaveAs,physicalWindows:false};
  if(nativeSaveAs) {
    const sha=process.env.EARLIER_EXPECTED_SHA;
    assert(/^[0-9a-f]{40}$/.test(sha??''),'Receipt requires exact checkout SHA');
    const dir=process.env.EARLIER_SAVE_AS_RECEIPT_DIRECTORY;
    assert(dir,'Missing Save As evidence directory');
    await mkdir(dir,{recursive:true});
    await writeFile(join(dir,'signed-edge-save-as.json'),JSON.stringify({...receipt,testedSha:sha},null,2)+'\n',{flag:'wx'});
  }
  console.log(JSON.stringify(receipt));
}
