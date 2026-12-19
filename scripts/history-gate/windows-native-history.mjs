import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {launchRawSignedChromium} from '../smoke/raw-signed-chromium.mjs';

const mode=process.argv[2];
const brand=process.argv[3]??'chrome';
assert(['deny','grant','revoke'].includes(mode),'Select a single permission scenario');
assert(['chrome','edge'].includes(brand),'Unsupported signed Chromium browser');
const grant=mode!=='deny';
const fixtureTitle='Earlier CI consent '+randomBytes(12).toString('hex');
assert.equal(process.platform,'win32','Windows hosted fixture required');
const sha=process.env.EARLIER_EXPECTED_SHA;
const dir=process.env.EARLIER_HISTORY_RECEIPT_DIRECTORY;
assert(/^[0-9a-f]{40}$/.test(sha??'')&&dir,'Missing exact candidate SHA or receipt directory');
assert.equal(execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),sha);
const dist=fileURLToPath(new URL('../../apps/extension/.output/'+brand+'-mv3/',import.meta.url));
const helper=fileURLToPath(new URL('./windows-history-input.ps1',import.meta.url));
let profile=await mkdtemp(join(tmpdir(),'earlier-history-'));
const fixture=createServer((_request,response)=>{
  response.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
  response.end('<meta charset=utf-8><title>earlier-synthetic-title</title><h1>Synthetic History fixture</h1>');
});
const note={schema:2,sha,mode,browser:brand,hostedWindows:true,physicalWindows:false,
  requestTransport:'target-scoped-cdp-mouse',trustedRequestClicks:0,nativePrompt:false,exactPromptActionFocused:false,nativeDecision:false,
  permissionInitiallyAbsent:false,permissionAfter:null,previewNoPersistence:false,
  captureDisabled:false,zeroFrames:false,storedCount:null,minimized:false,deleted:false,passed:false};
let browser,phase='listen';
const run=(page,fn,...args)=>page.evaluate('('+fn.toString()+')('+args.map(value=>JSON.stringify(value)).join(',')+')');
async function eventually(check,message,ms=9000){
  const limit=Date.now()+ms;
  do{const value=await check();if(value)return value;await delay(100)}while(Date.now()<limit);
  throw Error(message);
}
function native(launched,action){
  const res=spawnSync('pwsh.exe',['-NoProfile','-NonInteractive','-File',helper,'-ExpectedPid',
    String(launched.pid),'-ExpectedBinary',launched.executablePath,'-Mode',action,'-FixtureTitle',fixtureTitle],
  {encoding:'utf8',windowsHide:true,timeout:25000});
  if(res.status!==0||res.error){
    const stderr=(res.stderr??'').replace(/\x1b\[[0-9;]*m/g,'').replace(/\r?\n\s*\|\s*/g,'');
    note.nativeError=['no-interactive-desktop','foreground-not-signed-test-pid','prompt-foreground-changed',
      'unique-native-history-prompt-not-found','prompt-action-not-focused','edge-fixture-title-invalid','edge-fixture-window-unattested','edge-exact-window-not-foreground'].find(reason=>stderr.includes('history-input:'+reason))??
      (res.error?.code==='ETIMEDOUT'?'helper-timeout':/ParserError|MissingEndCurlyBrace|ParserException/.test(stderr)?'helper-parser-error':'helper-failed');
    note.nativeExitCode=res.status;
    const diagnostic=(res.stdout??'').match(/^earlier-history-diagnostic (\{[^\r\n]+\})\r?$/m)?.[1];
    if(diagnostic) {
      try {
        const seen=JSON.parse(diagnostic);
        const keys=['historyLong','historyShort','historyReadOnly','allow','deny','cancel','notNow','addExtension','ownerWindowCount',
          'historyToken','extensionConsentToken','signInToken','syncToken','confirmToken','cancelToken','notNowSecondary','scanCapped'];
        if(keys.every(key=>Number.isSafeInteger(seen[key])&&seen[key]>=0)) {
          note.nativeDiagnostic=Object.fromEntries(keys.map(key=>[key,seen[key]]));
          const flags=['foreground','bound'];
          const counters=['exactExtensionRequest','historyWarning','historyMention','extensionPermissionMention',
            'allow','deny','cancel','confirm','continue','notNow','ok','addExtension','visits'];
          if(Array.isArray(seen.ownedWindowEvidence)&&seen.ownedWindowEvidence.length<=8&&seen.ownedWindowEvidence.every(row=>
            flags.every(k=>typeof row[k]==='boolean')&&counters.every(k=>Number.isInteger(row[k])&&row[k]>=0&&row[k]<=220))) {
            note.nativeDiagnostic.ownedWindowEvidence=seen.ownedWindowEvidence.map(row=>
              Object.fromEntries([...flags,...counters].map(k=>[k,row[k]])));
          }
        }
      } catch {}
    }
    throw Error('Native input did not complete');
  }
  return JSON.parse(res.stdout.trim());
}
const status=page=>run(page,()=>document.querySelector('main [role=status]')?.textContent.trim());
const hasHistory=page=>run(page,()=>chrome.permissions.contains({permissions:['history']}));
const click=(page,label)=>run(page,label=>{
  const found=[...document.querySelectorAll('main button')].filter(x=>x.textContent.trim()===label&&x.checkVisibility()&&!x.disabled);
  if(found.length!==1)return false;
  found[0].click();return true;
},label);
const state=page=>run(page,async()=>{
  const names=(await indexedDB.databases()).map(d=>d.name);
  async function read(name,store,op){
    if(!names.includes(name))return undefined;
    const db=await new Promise((resolve,reject)=>{
      const req=indexedDB.open(name);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    });
    try{
      return await new Promise((resolve,reject)=>{
        const request=op(db.transaction(store).objectStore(store));
        request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
      });
    }finally{db.close()}
  }
  return {
    record:await read('earlier-onboarding','settings',s=>s.get('earlier-privacy-v1')),
    settings:(await chrome.storage.local.get('earlier-privacy-v1'))['earlier-privacy-v1'],
    frames:await read('earlier-vault-v1','frames',s=>s.count())??0,
  };
});

// Seed one real, decodable OPFS WebP + committed IDB frame/segment in the
// disposable extension. This is storage preservation evidence, not a user save.
async function revocationFrame(page,seed){
  return run(page,async seed=>{
    const name='earlier-vault-v1',id='0f7d2314-7167-4c24-82b9-28d171fcfbd2',file='frame-'+id;
    const read=request=>new Promise((resolve,reject)=>{
      request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
    });
    if(!(await indexedDB.databases()).some(x=>x.name===name))throw Error('Fixture vault not initialized');
    const db=await read(indexedDB.open(name));
    try{
      const directory=await (await navigator.storage.getDirectory()).getDirectoryHandle(name,{create:seed});
      if(seed){
        const canvas=new OffscreenCanvas(32,32),ctx=canvas.getContext('2d');
        ctx.fillStyle='#187f65';ctx.fillRect(0,0,32,32);
        ctx.fillStyle='#f3e4d0';ctx.fillRect(2,2,12,12);
        const encoded=await canvas.convertToBlob({type:'image/webp'});
        if(encoded.type!=='image/webp'||encoded.size<25||encoded.size>8192)throw Error('Synthetic WebP unavailable');
        const writer=await (await directory.getFileHandle(file,{create:true})).createWritable();
        await writer.write(encoded);await writer.close();
        const ts=Date.now(),d=new Date(ts);
        const day=[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
        await new Promise((resolve,reject)=>{
          const tx=db.transaction(['frames','segments'],'readwrite',{durability:'strict'});
          tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
          tx.objectStore('segments').add({id,day,start:ts,status:'ready',pinned:false,pinKey:0});
          tx.objectStore('frames').add({id,ts,day,segment:id,url:'https://captured.test/',domain:'captured.test',
            file,bytes:encoded.size,reelOffsetMs:null,stripIndex:null,dpr:1,zoomFactor:1,source:'browser'});
        });
      }
      const tx=db.transaction(['frames','segments']);
      const [frame,segment,count]=await Promise.all([read(tx.objectStore('frames').get(id)),
        read(tx.objectStore('segments').get(id)),read(tx.objectStore('frames').count())]);
      const stored=await (await directory.getFileHandle(file)).getFile();
      const bytes=Array.from(new Uint8Array(await stored.arrayBuffer()));
      if(bytes.length<25||bytes.length>8192||frame?.bytes!==bytes.length||frame?.segment!==segment?.id||count!==1)throw Error('Synthetic vault frame invariant failed');
      const decoded=await createImageBitmap(stored);
      const dimensions=[decoded.width,decoded.height];
      decoded.close();
      return {frame,segment,bytes,dimensions};
    }finally{db.close();}
  },seed);
}

try{
  await new Promise((resolve,reject)=>{fixture.once('error',reject);fixture.listen(0,'127.0.0.1',resolve)});
  const site='http://127.0.0.1:'+fixture.address().port;
  phase='signed-browser';
  let launched;
  for(let i=0;i<2;i++){
    try{launched=await launchRawSignedChromium(profile,dist,brand);break;}
    catch(error){
      const msg=String(error?.message??'');
      note.launchError=/Raw CDP Extensions\.loadUnpacked rejected/.test(msg)?'unpacked-load-rejected':
        /Raw CDP Browser\.getVersion/.test(msg)?'version-transport':
        /signature|signed|Authenticode|signing organization/i.test(msg)?'signature-or-identity':
        /pipe closed/i.test(msg)?'pipe-closed':'other';
      // Retry only an observed startup timeout, not identity errors, CDP
      // rejections, or failures loading the extension.
      if(i===1||msg!=='Raw CDP Browser.getVersion timed out')throw error;
      note.launchRetry='version-timeout';
      await rm(profile,{recursive:true,force:true,maxRetries:4}).catch(()=>{});
      profile=await mkdtemp(join(tmpdir(),'earlier-history-'));
      await delay(400);
    }
  }

  ({browser}=launched);note.version=launched.version;
  phase='fixture-history-navigation';
  await browser.newPage(site+'/article?private=synthetic-query#synthetic-fragment');
  await browser.newPage(site+'/login?private=synthetic-login');
  const welcome=await browser.newPage(launched.origin+'/welcome.html');
  await welcome.bringToFront();
  await eventually(()=>click(welcome,'Next'),'Welcome screen did not advance');
  assert.equal(await hasHistory(welcome),false,'History permission existed without consent');
  note.permissionInitiallyAbsent=true;
  if(brand==='edge') assert.equal(await run(welcome,title=>{document.title=title;return document.title},fixtureTitle),fixtureTitle);
  const initial=await state(welcome);
  assert.equal(initial.record,undefined,'Onboarding data existed before consent');
  assert.equal(initial.settings?.captureEnabled??false,false);
  assert.equal(initial.frames,0);
  phase='trusted-request';
  const label='Allow history and preview';
  const point=await eventually(()=>run(welcome,label=>{
    const buttons=[...document.querySelectorAll('main button')].filter(b=>b.textContent.trim()===label&&b.checkVisibility()&&!b.disabled);
    if(buttons.length!==1||!document.hasFocus()||document.visibilityState!=='visible')return false;
    const button=buttons[0];
    button.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
    const rect=button.getBoundingClientRect();
    const x=rect.left+rect.width/2,y=rect.top+rect.height/2;
    if(!button.contains(document.elementFromPoint(x,y)))return false;
    window.__earlierHistoryTest={trusted:0,activated:0};
    button.addEventListener('click',e=>{
      if(e.isTrusted)window.__earlierHistoryTest.trusted++;
      if(e.isTrusted&&navigator.userActivation.isActive)window.__earlierHistoryTest.activated++;
    });
    return {x,y};
  },label),'History request control could not be attested');
  phase='trusted-request-input';
  // Target-scoped, browser-trusted renderer gesture; not native OS click.
  await welcome.send('Input.dispatchMouseEvent',{...point,type:'mousePressed',button:'left',buttons:1,clickCount:1});
  await welcome.send('Input.dispatchMouseEvent',{...point,type:'mouseReleased',button:'left',buttons:0,clickCount:1});
  phase='trusted-request-readback';
  const counts=await eventually(async()=>{
    const value=await welcome.evaluate('window.__earlierHistoryTest');
    return value?.trusted?value:null;
  },'No browser-trusted request click');
  note.trustedRequestClicks=counts.trusted;
  note.activeRequestClicks=counts.activated;
  assert.equal(note.trustedRequestClicks,1);
  assert.equal(note.activeRequestClicks,1);
  phase='native-permission-prompt';
  let decision;
  try { decision=native(launched,grant?'grant':'deny'); }
  catch(error) {
    const current=await status(welcome).catch(()=>null);
    note.rendererStatusAfterNativeFailure=current==='History access was declined. You can continue without it.'?'declined':
      current==='Preview ready. Nothing has been saved.'?'preview':'no-terminal-status';
    note.permissionAfterNativeFailure=await hasHistory(welcome).catch(()=>null);
    throw error;
  }
  note.nativePrompt=decision.nativeWarningAndTwoActions===true;
  assert(['verified-edge-owned-panel','exact-foreground-prompt'].includes(decision.promptBinding));
  note.promptBinding=decision.promptBinding;
  if(brand==='edge')note.edgeForegroundRetargeted=decision.edgeForegroundRetargeted===true;
  note.exactPromptActionFocused=decision.exactPromptActionFocused===true;
  note.nativeDecision=decision.nativeDecisionKey===true;
  assert(note.nativePrompt&&note.exactPromptActionFocused&&note.nativeDecision);
  phase='decision-readback';
  const expectedStatus=grant?'Preview ready. Nothing has been saved.':'History access was declined. You can continue without it.';
  await eventually(async()=>await status(welcome)===expectedStatus,'History decision did not reach UI');
  note.permissionAfter=await hasHistory(welcome);
  assert.equal(note.permissionAfter,grant);
  assert.equal(await run(welcome,()=>!!document.querySelector('[aria-label="Seven-day preview"]')),grant);
  const preview=await state(welcome);
  assert.equal(preview.record,undefined,'History was persisted before the save decision');
  assert.equal(preview.frames,0);
  note.previewNoPersistence=true;
  phase='finish-onboarding';
  assert(await click(welcome,grant?'Use this import':'Skip import'));
  assert(await click(welcome,'Next'));
  assert(await click(welcome,'Start Visual Timeline'));
  await eventually(()=>run(welcome,()=>document.querySelector('h1')?.textContent==='Your timeline'),'Timeline did not open');
  const saved=await state(welcome);
  assert.equal(saved.record?.captureEnabled,false);
  assert.equal(saved.settings?.captureEnabled,false);
  assert.equal(saved.frames,0);
  assert(!Object.hasOwn(saved.settings,'history'),'History unexpectedly written to capture settings');
  note.captureDisabled=true;note.zeroFramesBeforeSeed=true;note.zeroFrames=mode!=='revoke';
  const rows=saved.record.history;
  note.storedCount=rows.length;
  if(grant){
    assert.equal(rows.length,1,'Exactly one allowed synthetic visit must survive; login must not');
    assert.deepEqual(Object.keys(rows[0]).sort(),['origin','ts']);
    assert.equal(rows[0].origin,site);
    assert(Number.isFinite(rows[0].ts)&&rows[0].ts>=Date.now()-7*86400000&&rows[0].ts<=Date.now());
    note.minimized=true;
    let originalFrame;
    if(mode==='revoke'){
      phase='seed-revocation-vault-frame';
      const overview=await browser.newPage(launched.origin+'/rewind.html');
      await eventually(()=>run(overview,async()=>(await indexedDB.databases()).some(x=>x.name==='earlier-vault-v1')),'Vault database did not initialize');
      originalFrame=await revocationFrame(overview,true);
      assert.deepEqual(originalFrame.dimensions,[32,32]);
      note.vaultFrameOrigin='seeded-test-only-opfs-idb-webp';
      await overview.close();
      await welcome.bringToFront();
    }
    phase=mode==='revoke'?'api-revoke-and-reload':'delete-and-reload';
    if(mode==='revoke'){
      // Exercise real permission revocation from this disposable extension only.
      // Not native browser-settings UI: the fixture calls the documented add-on API.
      assert.equal(await run(welcome,()=>chrome.permissions.remove({permissions:['history']})),true);
      await eventually(async()=>await hasHistory(welcome)===false,'History permission still present');
      note.revocationTransport='extension-api';
      note.permissionAfterRevoke=false;
    }else{
      assert(await click(welcome,'Delete imported history'));
    }
    await eventually(async()=>(await state(welcome)).record?.history.length===0,'History purge not durable');
    await welcome.send('Page.reload');
    await eventually(()=>run(welcome,()=>document.querySelector('h1')?.textContent==='Your timeline'),'Timeline did not reopen');
    assert.equal((await state(welcome)).record.history.length,0);
    assert.equal(await run(welcome,()=>document.querySelector('main')?.textContent.includes('No imported history.')),true);
    const after=await state(welcome);
    assert.equal(after.record.captureEnabled,false);
    assert.equal(after.settings.captureEnabled,false);
    if(mode==='revoke'){
      assert.equal(await hasHistory(welcome),false);
      assert.equal(after.frames,1);
      const preserved=await revocationFrame(welcome,false);
      assert.deepEqual(preserved,originalFrame);
      note.revocationPurge=true;
      note.vaultFramePreserved=true;
      note.vaultFrameCountAfterRevoke=after.frames;
    }else{
      assert.equal(after.frames,0);
      note.deleted=true;
    }
  }else assert.equal(rows.length,0,'Declined History was persisted');
  phase='complete';note.passed=true;
}catch(error){
  const msg=String(error?.message??'');
  note.stop=/^Raw CDP Input\.dispatchMouseEvent rejected/.test(msg)?'renderer-input-rejected':
    /could not be attested/.test(msg)?'request-control-unattested':
    /No browser-trusted request click/.test(msg)?'trusted-click-not-seen':
    /Windows|Native input/.test(msg)?'native-helper-rejected':'assertion-or-transport';
  process.exitCode=1;
}finally{
  note.phase=phase;
  await browser?.close();
  fixture.close();
  await rm(profile,{recursive:true,force:true,maxRetries:4}).catch(()=>{});
  await mkdir(dir,{recursive:true});
  await writeFile(join(dir,mode+'.json'),JSON.stringify(note,null,2)+'\n');
  console.log(JSON.stringify(note));
}
