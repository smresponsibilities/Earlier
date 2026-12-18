import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const path = resolve('apps/extension/.output/chrome-mv3');
const dir = await mkdtemp(join(tmpdir(), 'earlier-maintenance-fixture-'));
let context;
try {
  context = await chromium.launchPersistentContext(dir, {
    ...(process.env.EARLIER_CHROMIUM ? {executablePath:process.env.EARLIER_CHROMIUM} : {channel:'chromium'}),
    args:[`--disable-extensions-except=${path}`, `--load-extension=${path}`],
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const origin = 'chrome-extension://' + new URL(worker.url()).host;
  const page = await context.newPage();
  await page.goto(origin + '/rewind.html');
  await page.getByRole('button', {name:'Prune local screenshots'}).waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent === 'Prune local screenshots' && !button.disabled));
  await page.evaluate(async () => {
    const open = name => new Promise((resolve, reject) => {
      const r = indexedDB.open(name);
      r.onerror = () => reject(r.error);
      r.onsuccess = () => resolve(r.result);
    });
    const write = (db, stores, f) => new Promise((resolve, reject) => {
      const t = db.transaction(stores, 'readwrite');
      t.oncomplete = () => resolve();
      t.onabort = () => reject(t.error);
      f(t);
    });
    const settings = await open('earlier-onboarding');
    const db = await open('earlier-vault-v1');
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('earlier-vault-v1',{create:true});
    const older = Date.now()-31*86400000;
    const day = new Date(older).toISOString().slice(0,10);
    for (const file of ['frame-a','frame-b','frame-c']) {
      const writer = await (await folder.getFileHandle(file, {create:true})).createWritable();
      await writer.write(new Uint8Array([1,2,3]));
      await writer.close();
    }
    await write(db,['segments','frames'], tx => {
      for (const [id,file,pinned] of [['old','frame-a',false],['pinned','frame-b',true]]) {
        tx.objectStore('segments').put({id,day,start:older,status:'ready',pinned,pinKey:Number(pinned)});
        tx.objectStore('frames').put({id,day,ts:older,segment:id,domain:'example.org',url:'https://example.org',file,bytes:3});
      }
    });
    await write(settings,['settings'], tx => tx.objectStore('settings').put({
      onboardingCompleted:true,captureEnabled:false,retentionDays:14,excludedDomains:[],history:[],
    },'earlier-privacy-v1'));
    settings.close();
    db.close();
  });
  await page.reload();
  const state = () => page.evaluate(async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('earlier-vault-v1');
    const db = await new Promise((resolve, reject) => {
      const r = indexedDB.open('earlier-vault-v1');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    try {
      const ids = await new Promise((resolve, reject) => {
        const r = db.transaction('frames').objectStore('frames').getAllKeys();
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      const files = [];
      for await (const name of folder.keys()) files.push(name);
      return {ids,files:files.sort()};
    } finally { db.close(); }
  });
  await page.waitForFunction(async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('earlier-vault-v1');
    try { await folder.getFileHandle('frame-c'); return false; }
    catch (error) { return error.name === 'NotFoundError'; }
  });
  assert.deepEqual(await state(), {ids:['old','pinned'], files:['frame-a','frame-b']});
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByRole('button',{name:'Prune local screenshots'}).click();
  assert.deepEqual(await state(), {ids:['old','pinned'], files:['frame-a','frame-b']});
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button',{name:'Prune local screenshots'}).click();
  await page.getByText('Screenshot segments pruned: 1.').waitFor();
  assert.deepEqual(await state(), {ids:['pinned'], files:['frame-b']});
  console.log('PASS: packaged Overview repairs orphan, Cancel retains captures, Confirm prunes old capture and generation, pinned survives');
} finally {
  await context?.close();
  await rm(dir,{recursive:true,force:true});
}
