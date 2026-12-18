import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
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
  await welcome.getByRole('button',{name:'Next'}).click();
  await welcome.getByRole('button',{name:'Skip import'}).click();
  await welcome.getByLabel('Exclude a site').fill('private.example');
  await welcome.getByRole('button',{name:'Add',exact:true}).click();
  await welcome.getByLabel('Imported history retention').selectOption('30');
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
  await page.getByText('Ready for manual saves',{exact:true}).waitFor({state:'visible'});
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
  const save=page.getByRole('button',{name:'Save current tab'});
  const consent=page.getByRole('checkbox',{name:'Allow one screenshot of this tab'});
  assert(await save.isDisabled());
  await consent.check();
  await save.dispatchEvent('click');
  assert.equal(await page.getByRole('status').allTextContents().then(values => values.includes('Screenshot saved in this browser.')),false);
  // A trusted click in an extension-document tab does not authorize capturing that tab.
  await save.click();
  await page.getByText('Screenshot was not saved. Reopen on a permitted tab and try again.').waitFor({state:'visible'});
  assert(await save.isDisabled());
  assert.equal(await page.evaluate(async () => (await indexedDB.databases()).some(db=>db.name==='earlier-vault-v1')),false);
  console.log('Chromium packaged popup refused synthetic and extension-page capture; no durable vault opened.');
  console.log('Chromium packaged extension emitted metadata only and restored dedup after offscreen replacement.');
  const overview = await context.newPage();
  const overviewErrors = [];
  const overviewNetwork = [];
  overview.on('pageerror', err => overviewErrors.push(String(err)));
  overview.on('request', req => { if (/^https?:/.test(req.url())) overviewNetwork.push(req.url()); });
  await overview.goto(extension + '/rewind.html');
  await overview.getByText('No saved moments yet.').waitFor();
  await overview.evaluate(async () => {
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
      const tx = db.transaction('frames', 'readwrite');
      await new Promise((ok, fail) => {
        tx.oncomplete = ok;
        tx.onabort = () => fail(tx.error);
        const store = tx.objectStore('frames');
        const common = {day, segment:'test', domain:'fixture.test', url:'https://fixture.test', file:'fixture.webp', bytes:image.size};
        store.put({...common,id:'a',ts});
        store.put({...common,id:'b',ts:ts+1000});
        store.put({...common,id:'c',ts,url:'https://denied.test/personal'});
      });
    } finally { db.close(); }
  });
  await overview.reload();
  await overview.getByRole('button', {name:/fixture\.test/}).click();
  await overview.waitForFunction(() => document.querySelector('canvas').getContext('2d').getImageData(480,270,1,1).data[3] === 255);
  const timelineSlider = overview.getByRole('slider', {name:'Moment'});
  await timelineSlider.focus();
  await timelineSlider.press('End');
  assert.equal(await timelineSlider.inputValue(), '1');
  assert.equal(await overview.getByText('denied.test').count(), 0);
  await overview.getByLabel('Label', {exact:true}).fill('Saved documentation');
  await overview.getByRole('button', {name:'Rename'}).click();
  await overview.getByRole('button', {name:'Pin segment'}).click();
  await overview.getByRole('button', {name:'Unpin segment'}).waitFor();
  await overview.reload();
  await overview.getByRole('button', {name:'Organized'}).click();
  await overview.getByRole('heading', {name:'fixture.test'}).waitFor();
  await overview.getByRole('checkbox', {name:'Pinned'}).check();
  await overview.getByRole('button', {name:/Saved documentation/}).waitFor();
  await overview.getByRole('searchbox').fill('no-match');
  await overview.getByText('No matching segments.').waitFor();
  assert.deepEqual(overviewNetwork, []);
  assert.deepEqual(overviewErrors, []);
  console.log('Chromium packaged overview: local filtering, keyboard scrub, labels and pins persisted; no observed outbound requests.');
} finally {
  await context?.close();
  await rm(profile,{force:true,recursive:true});
}
