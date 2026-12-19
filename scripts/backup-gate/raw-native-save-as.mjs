import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { launchRawSignedChromium } from '../smoke/raw-signed-chromium.mjs';

const brand=process.argv[2]??'edge';
assert(['edge','chrome'].includes(brand),'Native backup gate accepts edge or chrome only');
assert.equal(process.platform,'win32','Signed Save As gate requires an isolated Windows runner');
const testedSha=process.env.EARLIER_EXPECTED_SHA;
const receipts=process.env.EARLIER_SAVE_AS_RECEIPT_DIRECTORY;
assert(/^[0-9a-f]{40}$/.test(testedSha??'') && receipts,'Exact candidate SHA and receipt directory required');
assert.equal(execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),testedSha);
const build=brand==='edge'?'edge-mv3':'chrome-mv3';
const internal=brand==='edge'?'edge':'chrome';
const dist=fileURLToPath(new URL('../../apps/extension/.output/'+build+'/',import.meta.url));
const profile=await mkdtemp(join(tmpdir(),'earlier-raw-save-as-'));
const downloads=join(profile,'synthetic-downloads');
const filename='earlier-metadata-v1.json';
const nativeFile=join(downloads,filename);
const id='12345678-1234-4123-a123-123456789abc';
const missing='12345678-1234-4123-a123-123456789abd';
const fixture={version:1,exclusions:['https://example.com'],labels:[{frameId:id,title:'Restored label'},{frameId:missing,title:'Absent label'}],pins:[id,missing]};
const expected={version:1,exclusions:['https://example.com','https://existing.test'],labels:[{frameId:id,title:'Restored label'}],pins:[id]};
const importInput='details.storage input[type=file]';
const encode=value=>JSON.stringify(value);
let browser,page,phase='profile',version;
let settings={promptPref:null,settingsPageReached:false};
let inputProof=null,exportEvidence=null,exportStatus='other';
let code='fixture-failed';

function invoke(page,fn,...args) {
  return page.evaluate('('+fn.toString()+')('+args.map(encode).join(',')+')',{awaitPromise:true});
}
async function until(test, message, budget=8000) {
  const end=Date.now()+budget;
  do {
    const value=await test();
    if(value)return value;
    await delay(100);
  } while(Date.now()<end);
  throw new Error(message);
}
async function writeReceipt(suffix,value) {
  await mkdir(receipts,{recursive:true});
  await writeFile(join(receipts,'signed-'+brand+'-save-as'+suffix+'.json'),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
}
const hasNativeFile=()=>stat(nativeFile).then(s=>s.isFile()).catch(()=>false);
function sanitizedInput(raw) {
  if(!raw || typeof raw!=='object')return null;
  const classes=new Set(['chromium-window','dialog','other']);
  const kinds=new Set(['edge-window','chrome-window','browser-window','chromium-window','dialog-save-as','dialog-other','other','none']);
  const safeCount=value=>Number.isInteger(value)&&value>=0?Math.min(value,20):0;
  return {
    nativeSaveAs:raw.nativeSaveAs===true,
    heldMs:Number.isFinite(raw.heldMs)&&raw.heldMs>=0?Math.min(raw.heldMs,60000):null,
    browserFlyout:raw.browserFlyout===true,flyoutFilename:raw.flyoutFilename===true,flyoutSaveAs:raw.flyoutSaveAs===true,
    signedForeground:raw.signedForeground===true,ownedNativeDialogSeen:raw.ownedNativeDialogSeen===true,
    sameProcessDialogCount:safeCount(raw.sameProcessDialogCount),anySessionDialogCount:safeCount(raw.anySessionDialogCount),
    sameProcessWindowClasses:Array.isArray(raw.sameProcessWindowClasses)?raw.sameProcessWindowClasses.filter(x=>classes.has(x)).slice(0,8):[],
    foregroundKind:kinds.has(raw.foregroundKind)?raw.foregroundKind:'other',
    guiFocus:typeof raw.guiFocus==='boolean'?raw.guiFocus:null,
    nativeDialogs:Array.isArray(raw.nativeDialogs)?raw.nativeDialogs.filter(x=>x&&typeof x==='object').slice(0,8).map(x=>({
      titleClass:x.titleClass==='save-as'?'save-as':'other',
      ownerChainReachesExpectedBrowser:x.ownerChainReachesExpectedBrowser===true,
      processClass:['expected-browser','other-browser','explorer','other'].includes(x.processClass)?x.processClass:'other',
    })):[],
  };
}
const readInputCode=raw=>new Set(['auto-saved','dialog-not-observed','native-window-unavailable','native-input-failed','native-helper-error','invalid-native-arm-signal','export-gui-focus-not-verified','export-scancode-not-sent','foreground-owner-mismatch','foreground-changed-before-export','native-dialog-already-present','native-dialog-changed-during-hold','native-dialog-changed-before-confirm','auto-saved-during-hold','auto-saved-before-confirm','flyout-scancode-not-sent','dialog-scancode-not-sent']).has(raw?.code)
  ?raw.code:'native-input-failed';

async function observeSettings() {
  let p;
  try {
    p=await browser.newPage();
    await p.navigate(internal+'://settings/downloads');
    return await invoke(p,async ()=>{
      const read=globalThis.chrome?.settingsPrivate?.getPref;
      const promptPref=typeof read==='function'?await Promise.race([
        new Promise(resolve=>chrome.settingsPrivate.getPref('download.prompt_for_download',p=>resolve(typeof p?.value==='boolean'?p.value:null))),
        new Promise(resolve=>setTimeout(()=>resolve(null),500)),
      ]):null;
      return {promptPref,settingsPageReached:/^(edge|chrome):\/\/settings\/downloads/.test(location.href)};
    });
  }catch{return {promptPref:null,settingsPageReached:false};}
  finally{await p?.close().catch(()=>{});}
}
async function observeDownload() {
  let p;
  const missing={downloadManagerPresent:false,expectedDownloadPresent:false,expectedDownloadState:'unavailable'};
  try {
    p=await browser.newPage();
    await p.navigate(brand==='edge'?'edge://downloads/all':'chrome://downloads/');
    await delay(350);
    return await invoke(p,name=>{
      let manager=false,found=false,state='not-observed',seen=0;
      const pending=[document];
      while(pending.length&&seen<3000) {
        for(const el of pending.shift().querySelectorAll('*')) {
          if(++seen>=3000)break;
          if(el.shadowRoot)pending.push(el.shadowRoot);
          if(el.localName==='downloads-manager')manager=true;
          if(el.localName!=='downloads-item')continue;
          const data=el.data??el.item??{};
          if(![data.fileName,data.filePath,el.shadowRoot?.textContent].some(v=>typeof v==='string'&&v.includes(name)))continue;
          found=true;
          const value=String(data.state??'').toUpperCase();
          state=['COMPLETE','IN_PROGRESS','INTERRUPTED','CANCELLED','PAUSED'].includes(value)?value:'other';
        }
      }
      return {downloadManagerPresent:manager,expectedDownloadPresent:found,expectedDownloadState:state};
    },filename);
  }catch{return missing;}
  finally{await p?.close().catch(()=>{});}
}

async function storageState() {
  return invoke(page,async id=>{
    const options=(await chrome.storage.local.get('earlier-privacy-v1'))['earlier-privacy-v1'];
    const db=await new Promise((resolve,reject)=>{
      const req=indexedDB.open('earlier-vault-v1');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    });
    const get=request=>new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
    try{
      const tx=db.transaction(['frames','segments','settings']);
      const [frameCount,segment,record]=await Promise.all([
        get(tx.objectStore('frames').count()),get(tx.objectStore('segments').get(id)),get(tx.objectStore('settings').get('overview-edits-v1')),
      ]);
      return {options,frameCount,pinned:segment?.pinned??false,labels:Object.keys(record?.edits??{}).length};
    }finally{db.close();}
  },id);
}
async function seed(reset) {
  await invoke(page,async({id,reset})=>{
    await chrome.storage.local.set({'earlier-privacy-v1':{pauseUntil:1234,excludedDomains:['existing.test']}});
    const db=await new Promise((resolve,reject)=>{
      const req=indexedDB.open('earlier-vault-v1');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    });
    try{
      await new Promise((resolve,reject)=>{
        const tx=db.transaction(['frames','segments','settings'],'readwrite');
        tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);tx.onerror=()=>reject(tx.error);
        const segments=tx.objectStore('segments');
        if(reset){
          tx.objectStore('settings').delete('overview-edits-v1');
          const row=segments.get(id);
          row.onsuccess=()=>{if(!row.result){tx.abort();return;}segments.put({...row.result,pinned:false,pinKey:0});};
          return;
        }
        const ts=Date.now(),d=new Date(ts);
        const day=[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
        tx.objectStore('frames').put({id,ts,day,segment:id,url:'https://captured.test/',domain:'captured.test',file:'fixture.webp',bytes:3,reelOffsetMs:null,stripIndex:null,dpr:1,zoomFactor:1,source:'browser'});
        segments.put({id,day,start:ts,status:'ready',pinned:false,pinKey:0});
      });
    }finally{db.close();}
  },{id,reset});
}
async function visibleText(text) {
  return invoke(page,text=>document.body?.innerText.includes(text)===true,text);
}
async function openStorage() {
  await until(()=>invoke(page,()=>!!document.querySelector('details.storage summary')),'Backup controls did not mount');
  assert(await invoke(page,()=>{
    const details=document.querySelector('details.storage');
    const input=details?.querySelector('input[type=file]');
    if(!details||details.open||!input)return false;
    details.querySelector('summary').click();
    return details.open===true;
  }),'Storage disclosure did not open from its initial closed state');
  await until(()=>invoke(page,()=>!!document.querySelector('details.storage input[type=file]')?.getClientRects().length),'Metadata import control not shown');
}
async function selectFile(file,accept) {
  const doc=await page.send('DOM.getDocument',{depth:0});
  const {nodeId}=await page.send('DOM.querySelector',{nodeId:doc.root.nodeId,selector:importInput});
  assert(nodeId>0,'Expected native extension import input');
  if(accept===undefined){
    await page.send('DOM.setFileInputFiles',{nodeId,files:[file]});
    return;
  }
  const decision=page.waitForEvent('Page.javascriptDialogOpening',{timeout:8000}).then(async message=>{
    assert.equal(message.type,'confirm','Unexpected metadata confirmation type');
    await page.send('Page.handleJavaScriptDialog',{accept});
  });
  await Promise.all([decision,page.send('DOM.setFileInputFiles',{nodeId,files:[file]})]);
}
async function importFixture(name,value,accept) {
  const file=join(profile,name);
  await writeFile(file,JSON.stringify(value),{flag:'wx'});
  await selectFile(file,accept);
}
const enabledInput=()=>invoke(page,()=>document.querySelector('details.storage input[type=file]')?.disabled===false);
const readyLabel=()=>invoke(page,()=>[...document.querySelectorAll('button')].some(b=>{
  const text=(b.getAttribute('aria-label')??'')+' '+(b.textContent??'');
  return text.includes('Restored label')&&text.includes('Pinned');
}));

try{
  const prefFolder=join(profile,'Default');
  await mkdir(prefFolder,{recursive:true});
  await mkdir(downloads,{recursive:true});
  await writeFile(join(prefFolder,'Preferences'),JSON.stringify({
    download:{prompt_for_download:true,default_directory:downloads,directory_upgrade:true},
    savefile:{default_directory:downloads},
  }),{flag:'wx'});
  phase='signed-raw-launch';
  const launched=await launchRawSignedChromium(profile,dist,brand);
  ({browser,version}=launched);
  assert(Number.isInteger(launched.pid)&&launched.pid>0,'Exact signed browser PID was not supplied');
  assert.match(launched.origin,/^chrome-extension:\/\/[a-p]{32}$/,'Invalid loaded package origin');
  const overview=launched.origin+'/rewind.html';
  phase='read-only-settings';
  settings=await observeSettings();
  console.log(JSON.stringify({phase,transport:'raw-cdp',browserOwnedDownloads:true,...settings}));
  assert.equal(settings.promptPref,true,'Signed browser did not report an active native download prompt preference');
  phase='open-clean-overview';
  page=await browser.newPage();
  await page.send('Page.enable');
  await page.navigate(overview);
  await until(()=>visibleText('No saved moments yet.'),'Clean overview did not render');
  phase='open-storage-disclosure';
  await openStorage();
  phase='seed-disposable-vault';
  await seed(false);
  phase='verify-disposable-baseline';
  const baseline=await storageState();
  assert.deepEqual(baseline,{options:{pauseUntil:1234,excludedDomains:['existing.test']},frameCount:1,pinned:false,labels:0});
  phase='reject-history-bearing-import';
  await importFixture('invalid-history.json',{...fixture,history:[{url:'https://private-fixture.test/'}]},true);
  await until(()=>visibleText('Could not import metadata.'),'Invalid history-bearing backup was not rejected');
  assert.deepEqual(await storageState(),baseline,'Rejected history-bearing backup changed local state');
  // Reload so invalid-scheme evidence cannot accidentally reuse a previous error label.
  await page.navigate(overview);
  await openStorage();
  phase='reject-invalid-scheme-import';
  await importFixture('invalid-policy.json',{...fixture,exclusions:['file:///synthetic']},true);
  await until(()=>visibleText('Could not import metadata.'),'Invalid scheme was not rejected');
  assert.deepEqual(await storageState(),baseline,'Invalid scheme changed local state');
  phase='canceled-import';
  await importFixture('canceled.json',fixture,false);
  await until(enabledInput,'Canceled backup did not restore import controls');
  assert.deepEqual(await storageState(),baseline,'Canceled import changed local state');
  phase='valid-import';
  await importFixture('valid.json',fixture,true);
  await until(()=>visibleText('Imported metadata: 1 exclusions added, 1 labels and 1 pins matched, 2 unmatched.'),'Valid import counts differ');
  await until(readyLabel,'Imported label and pin not visible in Overview');
  phase='trusted-export-handoff';
  assert(!(await hasNativeFile()),'Disposable Save As target exists before Export');
  const helper=spawn('pwsh.exe',['-STA','-NoProfile','-NonInteractive','-File',
    fileURLToPath(new URL('./windows-save-as.ps1',import.meta.url)),
    '-ExpectedBinary',launched.executablePath,'-ExpectedFile',nativeFile,'-ExpectedPid',String(launched.pid),
    '-Browser',brand==='edge'?'Edge':'Chrome','-WaitForReadySignal'],
  {windowsHide:true,stdio:['pipe','pipe','pipe']});
  let stdout='',timeout=false;
  const readySignal='EARLIER_NATIVE_SAVE_AS_READY';
  helper.stdout.setEncoding('utf8');
  helper.stdout.on('data',chunk=>{stdout=(stdout+chunk).slice(-16384);});
  helper.stderr.resume(); // Never put raw Windows titles or paths into the receipt.
  helper.stdin.on('error',()=>{}); // A failed/closed helper does not authorize input.
  const finished=new Promise(resolve=>{
    helper.once('error',()=>resolve({status:null,error:true}));
    helper.once('close',status=>resolve({status,error:timeout}));
  });
  const deadline=setTimeout(()=>{timeout=true;helper.kill();},45000);
  let child;
  try{
    await until(()=>stdout.split(/\r?\n/).includes(readySignal)||helper.exitCode!==null,'Native helper did not arm',10000);
    assert(stdout.split(/\r?\n/).includes(readySignal)&&helper.exitCode===null,'Native helper exited before readiness');
    await page.bringToFront();
    assert(await invoke(page,async overview=>{
      const buttons=[...document.querySelectorAll('details.storage button')].filter(b=>b.textContent.trim()==='Export metadata backup'&&!b.disabled&&b.getClientRects().length);
      if(buttons.length!==1||!document.hasFocus()||document.visibilityState!=='visible')return false;
      const button=buttons[0];
      const state=globalThis.earlierNativeBackupExport={count:0,trusted:false,active:false,keydown:0,keyup:0,buttonBlur:0,windowBlur:0};
      for(const type of ['keydown','keyup']) window.addEventListener(type,event=>{if(event.isTrusted&&event.key==='Enter')state[type]++;},true);
      button.addEventListener('blur',()=>state.buttonBlur++);
      window.addEventListener('blur',()=>state.windowBlur++);
      button.addEventListener('click',event=>{
        state.count++;state.trusted=event.isTrusted;state.active=navigator.userActivation?.isActive===true;
      },{capture:true});
      button.scrollIntoView({block:'center'});
      button.focus({preventScroll:true});
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      return location.href===overview&&document.activeElement===button&&document.hasFocus()&&document.visibilityState==='visible';
    },overview),'Exact Export button did not hold focus after Windows helper startup');
    helper.stdin.end('ARM_EARLIER_EXPORT\n');
    child=await finished;
  } finally {
    clearTimeout(deadline);
    if(helper.exitCode===null&&helper.signalCode===null)helper.kill();
    await finished;
  }
  let raw;
  try{raw=JSON.parse(stdout.split(/\r?\n/).filter(line=>line.trim().startsWith('{')).at(-1)??'null');}catch{/* missing helper proof fails closed */}
  inputProof=sanitizedInput(raw);
  const seen=await invoke(page,()=>globalThis.earlierNativeBackupExport??null).catch(()=>null);
  const count=key=>Number.isSafeInteger(seen?.[key])&&seen[key]>=0?Math.min(seen[key],20):0;
  exportEvidence={one:seen?.count===1,trusted:seen?.trusted===true,active:seen?.active===true,
    keydown:count('keydown'),keyup:count('keyup'),buttonBlur:count('buttonBlur'),windowBlur:count('windowBlur')};
  exportStatus=await invoke(page,()=>{
    const values=[...document.querySelectorAll('[role="status"]')].map(el=>el.textContent.trim());
    if(values.includes('Metadata backup prepared.'))return 'prepared';
    if(values.some(value=>value.startsWith('Could not export metadata.')))return 'error';
    return 'other';
  }).catch(()=> 'other');
  code=readInputCode(raw);
  assert(exportEvidence.one&&exportEvidence.trusted&&exportEvidence.active,'Expected one OS-triggered trusted Export activation');
  assert(!child.error&&child.status===0&&inputProof?.nativeSaveAs&&inputProof.heldMs>=2350,'Native signed Save As dialog hold and confirmation did not verify');
  assert.equal(exportStatus,'prepared','Native Export did not report a prepared backup');
  phase='download-bytes';
  await until(async()=>await stat(nativeFile).then(s=>s.isFile()&&s.size>0&&s.size<65536).catch(()=>false),'Native Save As did not produce the bounded fixture file');
  const payload=await readFile(nativeFile,'utf8');
  assert.deepEqual(JSON.parse(payload),expected,'Native backup contents did not match expected metadata');
  assert(!payload.includes('captured.test')&&!payload.includes('fixture.webp'),'A native backup leaked synthetic capture data');
  assert.equal((await storageState()).options.pauseUntil,1234,'Export changed pause state');
  phase='download-roundtrip';
  await seed(true);
  assert.deepEqual(await storageState(),baseline,'Reset of synthetic metadata did not restore baseline');
  await page.navigate(overview);
  await openStorage();
  await selectFile(nativeFile,true);
  await until(()=>visibleText('Imported metadata: 1 exclusions added, 1 labels and 1 pins matched, 0 unmatched.'),'Actual exported file did not round-trip');
  await until(readyLabel,'Restored label and pin did not render after actual-file import');
  const final=await storageState();
  assert.equal(final.frameCount,1);
  assert.equal(final.pinned,true);
  assert.equal(final.labels,1);
  assert.equal(final.options.pauseUntil,1234);
  const receipt={status:'PASS',mode:'native-'+brand+'-save-as',transport:'raw-cdp',testedSha,version,build,browser:brand,
    negativePolicy:true,cancelUnchanged:true,exportStatus,keyboardExport:true,backupRoundtrip:true,delayedMs:inputProof.heldMs,nativeSaveAs:true,physicalWindows:false};
  phase='receipt';
  await writeReceipt('',receipt);
  console.log(JSON.stringify(receipt));
}catch{
  const trusted=exportEvidence?.one&&exportEvidence?.trusted&&exportEvidence?.active;
  const actualFile=await hasNativeFile();
  const nativeStage=['trusted-export-handoff','download-bytes','download-roundtrip','receipt'].includes(phase);
  const classified=phase==='trusted-export-handoff'&&!trusted?'trusted-export-not-observed'
    :phase==='trusted-export-handoff'&&actualFile&&!inputProof?.nativeSaveAs?'auto-saved'
      :phase==='trusted-export-handoff'?code:'fixture-failed';
  const download=nativeStage&&browser?await observeDownload():null;
  const diagnostic={status:'FAIL',testedSha,transport:'raw-cdp',browser:brand,version,phase,code:classified,
    expectedFixtureFileExists:actualFile,exportEvidence,exportStatus,settings,inputProof,nativeHelperCode:inputProof?code:null,download,nativeSaveAs:false,physicalWindows:false};
  await writeReceipt('-diagnostic',diagnostic);
  console.error(JSON.stringify(diagnostic));
  process.exitCode=1;
}finally{
  try{await browser?.close();}
  finally{await rm(profile,{recursive:true,force:true,maxRetries:4,retryDelay:200});}
}

