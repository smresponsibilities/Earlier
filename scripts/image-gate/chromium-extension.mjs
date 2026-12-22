import { checkPopupForget } from './popup-recovery.mjs';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = await import(new URL('../../.test-tools/node_modules/playwright/index.mjs', import.meta.url).href);

const path=fileURLToPath(new URL('../../apps/extension/.output/chrome-mv3/',import.meta.url));
const profile=await mkdtemp(join(tmpdir(),'earlier-t05-browser-'));
let context;
try {
  const executablePath=process.env.EARLIER_CHROMIUM_EXECUTABLE;
  context=await chromium.launchPersistentContext(profile,{
    ...(executablePath ? { executablePath } : { channel:'chromium' }),
    args:['--disable-extensions-except='+path,'--load-extension='+path],
  });
  const background=context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const extension=new URL(background.url()).origin==='null' ? background.url().split('/').slice(0,3).join('/') : new URL(background.url()).origin;
  let welcome;
  for (let i=0; !welcome && i<40; i++) {
    welcome=context.pages().find(page => page.url()===extension+'/welcome.html');
    if (!welcome) await new Promise(resolve => setTimeout(resolve,250));
  }
  assert(welcome,'fresh install must open welcome.html');
  const errors=[];
  const external=[];
  welcome.on('pageerror', error => errors.push(String(error)));
  welcome.on('request', request => { if (/^https?:/.test(request.url())) external.push(request.url()); });
  await welcome.getByRole('heading',{name:'Find the moment you remember.'}).waitFor();
  const scrub=welcome.getByRole('slider');
  await scrub.focus();
  await scrub.press('End');
  assert.equal(await scrub.inputValue(),'11');
  await scrub.press('Home');
  assert.equal(await scrub.inputValue(),'0');
  await welcome.getByRole('button',{name:'Next'}).press('Enter');
  await welcome.getByRole('button',{name:'Skip import'}).press('Enter');
  await welcome.getByLabel('Exclude a site').fill('private.example');
  await welcome.getByRole('button',{name:'Add',exact:true}).click();
  const retention = welcome.getByRole('group',{name:'Retention for imported visits and screenshot pruning'});
  const thirty = retention.getByRole('button',{name:'30 days',exact:true});
  await thirty.click();
  assert.equal(await thirty.getAttribute('aria-pressed'),'true');
  await welcome.getByRole('button',{name:'Next'}).click();
  await welcome.getByRole('button',{name:'Start Visual Timeline'}).click();
  await welcome.getByRole('heading',{name:'Your timeline'}).waitFor();
  await welcome.reload();
  await welcome.getByText('No imported history.').waitFor();
  assert.deepEqual(await welcome.evaluate(async () => (await chrome.storage.local.get('earlier-privacy-v1'))['earlier-privacy-v1']),
    { onboardingCompleted:true, captureEnabled:false, retentionDays:30, excludedDomains:['private.example'] });
  assert.equal(await welcome.evaluate(() => chrome.permissions.contains({permissions:['history']})),false);
  assert.deepEqual(errors,[]);
  assert.deepEqual(external,[]);
  await welcome.close();
  console.log('Chromium welcome opened on install; synthetic scrub, no-import setup and durable local preferences passed.');
  const page=await context.newPage();
  await page.goto(extension+'/popup.html');
  await page.getByRole('button',{name:'Pause 15 min',exact:true}).click();
  await page.getByText('Screenshot saving paused until', {exact:false}).waitFor({state:'visible'});
  await page.reload();
  await page.getByText('Screenshot saving paused until', {exact:false}).waitFor({state:'visible'});
  await page.getByRole('button',{name:'Resume manual saving',exact:true}).click();
  await page.getByText('No eligible web tab',{exact:true}).waitFor({state:'visible'});
  const quickSettings = await page.evaluate(async () => (await chrome.storage.local.get('earlier-privacy-v1'))['earlier-privacy-v1']);
  assert.equal(quickSettings.pauseUntil,0);
  assert.deepEqual(quickSettings.excludedDomains,['private.example']);
  assert.equal(quickSettings.captureEnabled,false);
  const replies=await page.evaluate(async () => {
    const canvas=document.createElement('canvas');
    canvas.width=320; canvas.height=160;
    const p=canvas.getContext('2d');
    p.fillStyle='#84ccaa'; p.fillRect(0,0,320,160);
    const jpeg=canvas.toDataURL('image/jpeg',0.9);
    const navigation={tabId:10,openerTabId:null,navigationId:'synthetic',url:'https://fixture.test/page'};
    window.__imageFixture={route:'synthetic-image',jpeg,navigation};
    const first=await chrome.runtime.sendMessage(window.__imageFixture);
    const second=await chrome.runtime.sendMessage(window.__imageFixture);
    return {first,second};
  });
  assert.equal(replies.first?.duplicate,false,JSON.stringify(replies));
  assert.equal(replies.first.mime,'image/webp');
  assert.deepEqual(Object.keys(replies.first).sort(), ['bytes','duplicate','hash','height','mime','width']);
  assert.equal(replies.second?.duplicate,true,JSON.stringify(replies));
  await background.evaluate(() => chrome.offscreen.closeDocument());
  const received=await page.evaluate(() => chrome.runtime.sendMessage(window.__imageFixture));
  assert.equal(received?.duplicate,true,JSON.stringify(received));
  const save=page.locator('.manual-save .save-current');
  const saveStatus=page.locator('.manual-save [role="status"]');
  await save.waitFor();
  assert.equal(await save.textContent(),'Save current tab');
  assert.equal(await save.isEnabled(),true);
  assert.equal(await page.locator('.manual-save input[type="checkbox"]').count(),0);
  const statusBeforeSynthetic=await saveStatus.textContent();
  await save.dispatchEvent('click');
  assert.equal(await saveStatus.textContent(),statusBeforeSynthetic,'Synthetic click must not start capture');
  assert.equal(await save.isEnabled(),true);
  // A trusted one-shot gesture in an extension-document tab still must not
  // authorize capture. This suite does not replace the real toolbar test.
  await save.press('Enter');
  await saveStatus.filter({hasText:/^No eligible tab was found\. Keep a normal web page focused and reopen Earlier from the toolbar\.$|^Screenshot was not saved\. Reopen on a permitted tab and try again\.$/}).waitFor({state:'visible'});
  assert.equal(await save.isEnabled(),true,'A denied attempt must release the in-flight control');
  assert.equal(await page.evaluate(async () => (await indexedDB.databases()).some(db=>db.name==='earlier-vault-v1')),false);
  console.log('Chromium packaged popup refused synthetic and extension-page capture; no durable vault opened.');
  const recoverySummary=page.locator('#popup-recovery-drawer summary');
  await recoverySummary.press('Enter');
  await page.getByLabel('Choose site export').setInputFiles({
    name:'fixture.txt',mimeType:'text/plain',buffer:Buffer.from('https://import-fixture.test/private?token=synthetic | Label\nfile:///fake | Ignore')
  });
  await page.getByRole('button',{name:'Preview selected export'}).click();
  await page.getByText('Pin 1 site origins?',{exact:false}).waitFor();
  const confirmRecovery=page.getByRole('button',{name:'Confirm previewed action'});
  await confirmRecovery.click();
  await page.getByText('Pinned recovery sites were saved and verified. No tabs were closed.').waitFor();
  await page.reload();
  await recoverySummary.click();
  assert.equal(await page.getByRole('link',{name:'https://import-fixture.test'}).getAttribute('href'),'https://import-fixture.test');
  assert.equal(await page.getByText('token=synthetic',{exact:false}).count(),0);
  await page.getByRole('button',{name:'Preview screenshot forget'}).click();
  await page.getByRole('button',{name:'Cancel preview'}).click();
  assert(await confirmRecovery.isDisabled());
  await page.getByRole('button',{name:'Preview recovery shelf clear'}).click();
  await confirmRecovery.click();
  await page.getByText('Pinned recovery sites cleared.').waitFor();
  assert.equal(await page.getByRole('link',{name:'https://import-fixture.test'}).count(),0);
  console.log('Chromium quick controls: local import preview, origin-only persistence, cancel and shelf clear passed.');

  console.log('Chromium packaged extension emitted metadata only and restored dedup after offscreen replacement.');
  const overview = await context.newPage();
  const overviewErrors = [];
  const overviewNetwork = [];
  overview.on('pageerror', err => overviewErrors.push(String(err)));
  overview.on('request', req => { if (/^https?:/.test(req.url())) overviewNetwork.push(req.url()); });
  await overview.goto(extension + '/rewind.html');
  await overview.getByText('No saved moments yet.').waitFor();
  const expectedDates = await overview.evaluate(async () => {
    const db = await new Promise((ok, fail) => {
      const request = indexedDB.open('earlier-vault-v1', 1);
      request.onsuccess = () => ok(request.result);
      request.onerror = () => fail(request.error);
    });
    try {
      const now = new Date();
      now.setHours(12,30,0,0);
      const day = [now.getFullYear(), String(now.getMonth()+1).padStart(2,'0'), String(now.getDate()).padStart(2,'0')].join('-');
      const ts = +now;
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('earlier-vault-v1', {create:true});
      const handle = await dir.getFileHandle('fixture.webp', {create:true});
      const canvas = new OffscreenCanvas(32, 32);
      const canvasCtx = canvas.getContext('2d');
      canvasCtx.fillStyle = '#2e9c60'; canvasCtx.fillRect(0,0,32,32);
      const image = await canvas.convertToBlob({type:'image/webp'});
      const out = await handle.createWritable();
      await out.write(image);
      await out.close();
      const older = new Date(now);
      older.setDate(older.getDate()-1);
      const olderDay = older.toISOString().slice(0,10);
      const olderLocalDay = [older.getFullYear(),String(older.getMonth()+1).padStart(2,'0'),String(older.getDate()).padStart(2,'0')].join('-');
      const tx = db.transaction(['frames','segments'], 'readwrite');
      await new Promise((ok, fail) => {
        tx.oncomplete = ok;
        tx.onabort = () => fail(tx.error);
        tx.objectStore('segments').put({id:'test',day,start:ts,status:'ready',pinned:false,pinKey:0});
        const store = tx.objectStore('frames');
        const common = {day, segment:'test', domain:'fixture.test', url:'https://fixture.test', file:'fixture.webp', bytes:image.size};
        store.put({...common,id:'a',ts});
        store.put({...common,id:'b',ts:ts+1000});
        store.put({...common,id:'c',ts,url:'https://denied.test/personal'});
        store.put({...common,day:olderDay,id:'yesterday',ts:+older,url:'https://older.test'});
      });
      return [day, olderLocalDay];
    } finally { db.close(); }
  });
  // Kill the real installed MV3 worker between two image bridge calls, not
  // the browser, offscreen document, or a mock. Await the exact stopped event
  // before sending a new request that must reuse session-scoped dedup state.
  const snapshotVault=async()=>overview.evaluate(async () => {
    const read=r=>new Promise((resolve,reject)=>{
      r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
    });
    const db=await read(indexedDB.open('earlier-vault-v1'));
    try{
      const tx=db.transaction(['frames','segments']);
      const [frames,segments]=await Promise.all([
        read(tx.objectStore('frames').getAll()),read(tx.objectStore('segments').getAll()),
      ]);
      const root=await (await navigator.storage.getDirectory()).getDirectoryHandle('earlier-vault-v1');
      const file=await (await root.getFileHandle('fixture.webp')).getFile();
      return {frames,segments,image:Array.from(new Uint8Array(await file.arrayBuffer()))};
    }finally{db.close();}
  });
  const durableBefore=await snapshotVault();
  assert.equal(durableBefore.frames.length,4);
  assert(durableBefore.image.length>20);
  const cdp=await context.newCDPSession(page);
  let previousVersion;
  let observedStop=false,observedRestart=false;
  cdp.on('ServiceWorker.workerVersionUpdated',({versions})=>{
    for(const version of versions){
      if(version.scriptURL!==background.url())continue;
      if(!previousVersion&&version.runningStatus==='running'){
        previousVersion=version.versionId;
      }else if(version.versionId===previousVersion&&version.runningStatus==='stopped'){
        observedStop=true;
      }else if(observedStop&&version.runningStatus==='running'){
        observedRestart=true;
      }
    }
  });
  const until=async (test,label)=>{
    const deadline=Date.now()+10000;
    while(!test()&&Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,40));
    assert(test(),label);
  };
  try{
    await cdp.send('ServiceWorker.enable');
    const before=await page.evaluate(()=>{
      // The popup was reloaded during Recovery checks, so build a fresh,
      // uniquely keyed synthetic request rather than reusing a page global.
      const canvas=document.createElement('canvas');
      canvas.width=96;canvas.height=64;
      const draw=canvas.getContext('2d');
      draw.fillStyle='#265e83';draw.fillRect(0,0,96,64);
      draw.fillStyle='#ffaa56';draw.fillRect(10,10,24,18);
      window.__workerRestartFixture={route:'synthetic-image',jpeg:canvas.toDataURL('image/jpeg',0.92),
        navigation:{tabId:10,openerTabId:null,navigationId:'worker-restart',url:'https://restart-fixture.test/'}};
      return chrome.runtime.sendMessage(window.__workerRestartFixture);
    });
    assert.equal(before?.duplicate,false,'Bridge did not seed fresh session dedup state');
    assert.equal(before.mime,'image/webp');
    await until(()=>previousVersion,'Did not observe the exact packaged extension worker running');
    await cdp.send('ServiceWorker.stopWorker',{versionId:previousVersion});
    await until(()=>observedStop,'CDP did not observe the exact worker stop');
    const after=await page.evaluate(()=>chrome.runtime.sendMessage(window.__workerRestartFixture));
    assert.equal(after?.duplicate,true,'Replacement worker lost duplicate detection');
    await until(()=>observedRestart,'CDP did not observe the extension worker restart');
    assert.deepEqual(await snapshotVault(),durableBefore,'Worker recovery changed durable IDB or OPFS data');
    console.log(JSON.stringify({mv3Worker:'cdp-stopped-and-restarted',sessionDedupRecovered:true,durableFrames:4,opfsBytesIntact:true}));
  }finally{
    await cdp.send('ServiceWorker.disable');
    await cdp.detach();
  }
  await overview.reload();
  const captureCard=overview.locator('.card').filter({hasText:'fixture.test'});
  await captureCard.waitFor();
  const thumbnail=captureCard.locator('.thumbnail canvas');
  await thumbnail.waitFor({state:'visible'});
  assert.equal(await thumbnail.evaluate(node=>node.getContext('2d').getImageData(56,36,1,1).data[3]),255);
  assert.equal(await thumbnail.locator('..').getAttribute('aria-hidden'),'true');
  assert.equal(await overview.locator('.card').filter({hasText:'older.test'}).count(), 0);
  const dayPicker = overview.getByRole('combobox', {name:'Day',exact:true});
  assert.deepEqual(await dayPicker.locator('option').evaluateAll(options => options.map(option => option.value)), expectedDates);
  await dayPicker.selectOption({index:1});
  await overview.locator('.card').filter({hasText:'older.test'}).waitFor();
  assert.equal(await overview.locator('.card').filter({hasText:'fixture.test'}).count(), 0);
  await dayPicker.selectOption({index:0});
  await overview.getByRole('group', {name:'Day ribbon'}).getByRole('button', {name:/fixture\.test/}).click();
  await overview.waitForFunction(() => document.querySelector('canvas[aria-label="Local screenshot"]')?.getContext('2d')?.getImageData(480,270,1,1).data[3] === 255);
  const timelineSlider = overview.getByRole('slider', {name:'Moment'});
  await timelineSlider.focus();
  await timelineSlider.press('End');
  assert.equal(await timelineSlider.inputValue(), '1');
  await timelineSlider.press('Home');
  assert.equal(await timelineSlider.inputValue(), '0');
  await timelineSlider.press('ArrowRight');
  assert.equal(await timelineSlider.inputValue(), '1');
  assert.equal(await overview.getByText('denied.test').count(), 0);
  await overview.getByLabel('Label', {exact:true}).fill('Saved documentation');
  await overview.getByRole('button', {name:'Rename'}).click();
  await overview.getByRole('button', {name:'Pin segment'}).click();
  await overview.getByRole('button', {name:'Unpin segment'}).waitFor();
  assert.equal(await overview.evaluate(async () => {
    const db = await new Promise((resolve,reject) => {
      const req = indexedDB.open('earlier-vault-v1',1);
      req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
    });
    try {
      return await new Promise((resolve,reject) => {
        const req = db.transaction('segments').objectStore('segments').index('by_pinned').get(1);
        req.onsuccess = () => resolve(req.result?.id === 'test' && req.result.pinned === true);
        req.onerror = () => reject(req.error);
      });
    } finally { db.close(); }
  }), true);
  await overview.reload();
  await overview.getByRole('button', {name:'Organized'}).click();
  await overview.getByRole('heading', {name:'Research'}).waitFor();
  await overview.getByRole('checkbox', {name:'Pinned'}).check();
  await overview.locator('.card').filter({hasText:'Saved documentation'}).waitFor();
  await overview.getByRole('searchbox').fill('no-match');
  await overview.getByText('No matching moments.').waitFor();
  await overview.getByRole('searchbox').fill('docum');
  // Cross-day search renders per-frame result rows; clicking one must open
  // the matching block at the exact matching moment (jumpToResult).
  await overview.locator('.result').filter({hasText:'Saved documentation'}).first().click();
  await overview.getByRole('button', {name:'Play saved moments'}).click();
  await overview.getByRole('button', {name:'Play saved moments'}).waitFor();
  assert.equal(await overview.getByRole('slider',{name:'Moment'}).inputValue(), '1');
  await overview.getByRole('button', {name:'Split at selected moment'}).click();
  await overview.getByRole('status').getByText('Split the overview segment.').waitFor();
  await overview.reload();
  await overview.locator('.card').nth(1).waitFor();
  assert.equal(await overview.locator('.card').count(), 2);
  await overview.locator('.card').first().click();
  await overview.getByRole('button', {name:'Merge with next'}).click();
  await overview.getByRole('status').getByText('Merged the overview segments.').waitFor();
  await overview.reload();
  await overview.locator('.card').first().waitFor();
  assert.equal(await overview.locator('.card').count(), 1);
  await overview.locator('.card').first().click();
  overview.once('dialog', dialog => dialog.accept());
  await overview.getByRole('button',{name:'Delete selected screenshot'}).click();
  await overview.getByRole('status').getByText('Saved screenshot deleted.').waitFor();
  await overview.reload();
  await overview.locator('.card').first().getByText('1 moment').waitFor();
  assert.deepEqual(overviewNetwork, []);
  assert.deepEqual(overviewErrors, []);
  console.log('Chromium packaged overview: exact day options, day switching, BM25 prefix, keyboard scrub, playback, persistent labels, pins, split/merge and exact screenshot delete; no observed outbound requests.');
  await checkPopupForget(page);
} finally {
  await context?.close();
  await rm(profile,{force:true,recursive:true});
}

// A separate disposable package pre-grants history solely to exercise a native
// onVisitRemoved. Neither the production package nor its manifest is changed.
const historyFixture = await mkdtemp(join(tmpdir(),'earlier-history-ci-'));
let fixtureContext;
try {
  const fixturePath = join(historyFixture,'extension');
  await cp(path,fixturePath,{recursive:true});
  const manifestPath = join(fixturePath,'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath,'utf8'));
  assert(manifest.optional_permissions.includes('history'));
  assert(!manifest.permissions.includes('history'));
  manifest.optional_permissions = manifest.optional_permissions.filter(p => p !== 'history');
  manifest.permissions.push('history');
  await writeFile(manifestPath,JSON.stringify(manifest));
  fixtureContext = await chromium.launchPersistentContext(join(historyFixture,'profile'),{
    ...(process.env.EARLIER_CHROMIUM_EXECUTABLE ? {executablePath:process.env.EARLIER_CHROMIUM_EXECUTABLE} : {channel:'chromium'}),
    args:['--disable-extensions-except='+fixturePath,'--load-extension='+fixturePath],
  });
  const worker = fixtureContext.serviceWorkers()[0] ?? await fixtureContext.waitForEvent('serviceworker');
  const base = worker.url().split('/').slice(0,3).join('/');
  let opening;
  for (let i=0; !opening && i<40; i++) {
    opening=fixtureContext.pages().find(page=>page.url()===base+'/welcome.html');
    if (!opening) await new Promise(resolve=>setTimeout(resolve,250));
  }
  assert(opening);
  await opening.close();
  const page = await fixtureContext.newPage();
  await page.goto(base+'/rewind.html');
  await page.getByText('No saved moments yet.').waitFor();
  const before = await page.evaluate(async()=>{
    await chrome.history.addUrl({url:'https://history-fixture.test/'});
    const db = await new Promise((resolve,reject)=>{
      const request=indexedDB.open('earlier-onboarding',1);
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error);
    });
    try {
      const tx=db.transaction('settings','readwrite');
      return await new Promise((resolve,reject)=>{
        const store=tx.objectStore('settings');
        const request=store.get('history-epoch');
        tx.onabort=()=>reject(tx.error);
        request.onsuccess=()=>{
          const epoch=Number(request.result ?? 0);
          store.put({onboardingCompleted:true,captureEnabled:false,retentionDays:30,excludedDomains:[],
            history:[{origin:'https://history-fixture.test',ts:Date.now()}]},'earlier-privacy-v1');
          tx.oncomplete=()=>resolve(epoch);
        };
      });
    } finally { db.close(); }
  });
  await page.reload();
  const importedCard=page.locator('.card').filter({hasText:'history-fixture.test'});
  await importedCard.waitFor();
  assert.equal(await importedCard.locator('.thumbnail canvas').count(),0,'Imported visits must use a monogram rather than a screenshot');
  assert.equal((await importedCard.locator('.thumbnail').textContent())?.trim(),'H');
  await page.evaluate(() => chrome.history.deleteAll());
  await page.getByText('No saved moments yet.').waitFor();
  await page.reload();
  await page.getByText('No saved moments yet.').waitFor();
  const state = await page.evaluate(async()=>{
    const db=await new Promise((resolve,reject)=>{
      const request=indexedDB.open('earlier-onboarding',1);
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error);
    });
    try {
      const one=key=>new Promise((resolve,reject)=>{
        const req=db.transaction('settings').objectStore('settings').get(key);
        req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
      });
      return {count:(await one('earlier-privacy-v1')).history.length,epoch:await one('history-epoch')};
    } finally { db.close(); }
  });
  assert.equal(state.count,0);
  assert(state.epoch > before);
  console.log('Chromium native history deletion cleared imported origins in the background with Welcome closed.');
} finally {
  await fixtureContext?.close();
  await rm(historyFixture,{force:true,recursive:true});
}
