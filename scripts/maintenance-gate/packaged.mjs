import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
const { chromium } = await import(new URL('../../.test-tools/node_modules/playwright/index.mjs', import.meta.url).href);

const path = fileURLToPath(new URL('../../apps/extension/.output/chrome-mv3/',import.meta.url));
const executablePath = process.env.EARLIER_CHROMIUM_EXECUTABLE ?? process.env.EARLIER_CHROMIUM;
const dir = await mkdtemp(join(tmpdir(), 'earlier-maintenance-fixture-'));
let context;
try {
  context = await chromium.launchPersistentContext(dir, {
    ...(executablePath ? {executablePath} : {channel:'chromium'}),
    args:[`--disable-extensions-except=${path}`, `--load-extension=${path}`],
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const origin = 'chrome-extension://' + new URL(worker.url()).host;
  const page = await context.newPage();
  await page.goto(origin + '/rewind.html');
  const storage=page.locator('details.storage');
  const autoCapture=page.locator('details.auto-capture-drawer');
  assert.equal(await storage.count(),1,'Storage & Backup is a distinct drawer');
  assert.equal(await autoCapture.count(),1,'Auto-capture has its own drawer');
  const prune=page.getByRole('button',{name:'Prune local screenshots'});
  assert.equal(await storage.evaluate(node=>node.open),false,'Maintenance controls start collapsed');
  assert.equal(await prune.isVisible(),false);
  const ready = async () => {
    if (!await storage.evaluate(node=>node.open)) await storage.locator('summary').click();
    await prune.waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll('details.storage[open] button')].some(button =>
      button.textContent === 'Prune local screenshots' && !button.disabled));
  };
  await ready();
  assert.equal(await autoCapture.evaluate(node=>node.open),false,'Opening Storage & Backup leaves Auto-capture closed');
  // Test-only storage helpers are installed in the disposable page after each navigation.
  const fixture = (op, rows = []) => page.evaluate(async ({op,rows}) => {
    const vaultName = 'earlier-vault-v1';
    const open = name => new Promise((resolve, reject) => {
      const r = indexedDB.open(name);
      r.onerror = () => reject(r.error);
      r.onsuccess = () => resolve(r.result);
    });
    const read = req => new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const write = (db, stores, f) => new Promise((resolve, reject) => {
      const tx = db.transaction(stores, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      f(tx);
    });
    const db = await open(vaultName);
    try {
      const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(vaultName,{create:true});
      if (op === 'read') {
        const tx = db.transaction(['frames','settings']);
        const [ids, report] = await Promise.all([
          read(tx.objectStore('frames').getAllKeys()),
          read(tx.objectStore('settings').get('vault-maintenance-v1')),
        ]);
        const files = [];
        for await (const name of folder.keys()) files.push(name);
        return {ids,files:files.sort(),completedAt:report?.completedAt};
      }
      if (op === 'expire') {
        await write(db,['settings'], tx => tx.objectStore('settings').put({
          id:'vault-maintenance-v1', completedAt:Date.now()-6*3600_000-1000,
        }));
        return;
      }
      if (op === 'remove-file') {
        for (const {file} of rows) await folder.removeEntry(file);
        return;
      }
      if (op === 'setup') {
        const settings = await open('earlier-onboarding');
        try {
          await write(settings,['settings'], tx => tx.objectStore('settings').put({
            onboardingCompleted:true,captureEnabled:false,retentionDays:14,excludedDomains:[],history:[],
          },'earlier-privacy-v1'));
        } finally { settings.close(); }
        return;
      }
      for (const {file,bytes=3} of rows) {
        const writer = await (await folder.getFileHandle(file, {create:true})).createWritable();
        if (bytes <= 3) await writer.write(new Uint8Array([1,2,3]).slice(0,bytes));
        else await writer.truncate(bytes);
        await writer.close();
      }
      await write(db,['segments','frames'], tx => {
        for (const {id,file,pinned=false,age=31,status='ready',bytes=3} of rows) {
          if (!id) continue;
          const ts = Date.now()-age*86400000;
          const day = new Date(ts).toISOString().slice(0,10);
          tx.objectStore('segments').put({id,day,start:ts,status,pinned,pinKey:Number(pinned)});
          tx.objectStore('frames').put({id,day,ts,segment:id,domain:id+'.example',url:'https://'+id+'.example',file,bytes});
        }
      });
    } finally { db.close(); }
  }, {op,rows});
  const startup = state => page.locator('main[data-startup-maintenance="'+state+'"]').waitFor();
  const waitForRepair = async name => {
    await startup('completed');
    let state;
    for (let attempt=0; attempt<120; attempt++) {
      state = await fixture('read');
      // Report commit is after the deletion loop, under the same writer lock.
      if (Number.isFinite(state.completedAt) && !state.files.includes(name)) return state;
      await delay(100);
    }
    assert.fail('Reconciliation did not remove ' + name + ': ' + JSON.stringify(state));
  };
  const click = async accept => {
    await ready();
    const handled = page.waitForEvent('dialog').then(async dialog => {
      const message = dialog.message();
      if (accept) await dialog.accept();
      else await dialog.dismiss();
      return message;
    });
    const [message] = await Promise.all([handled,prune.click()]);
    assert.match(message,/older than 14 days/);
  };

  await fixture('put', [
    {id:'old',file:'frame-a',age:20},
    {id:'pinned',file:'frame-b',pinned:true,age:20},
    {file:'frame-c'},
    {id:'future',file:'frame-d',age:-1},
    {id:'unfinished',file:'frame-e',status:'building',age:20},
  ]);
  await fixture('setup');
  await page.reload();
  const ran = await waitForRepair('frame-c');
  assert(Number.isFinite(ran.completedAt));
  assert.deepEqual(ran.ids,['future','old','pinned','unfinished']);
  assert.deepEqual(ran.files,['frame-a','frame-b','frame-d','frame-e']);
  await fixture('put',[{file:'frame-f'}]);
  await page.reload();
  await startup('throttled');
  await ready();
  const throttled = await fixture('read');
  assert.equal(throttled.completedAt,ran.completedAt);
  assert(throttled.files.includes('frame-f'));
  await fixture('expire');
  await page.reload();
  await waitForRepair('frame-f');
  await ready();

  // The automatic pass never evicts committed data. Cancel also leaves it intact.
  await click(false);
  assert.deepEqual((await fixture('read')).ids,ran.ids);

  // Missing committed bytes block the entire manual prune; repairing the
  // fixture makes the same user-confirmed action eligible again.
  await fixture('remove-file',[{file:'frame-d'}]);
  await fixture('expire');
  await page.reload();
  const warning = page.getByRole('alert').filter({hasText:'Some saved screenshot files are missing'});
  await startup('completed');
  await warning.waitFor();
  await page.reload();
  // A throttled startup still surfaces the prior aggregate warning.
  await startup('throttled');
  await warning.waitFor();
  await click(true);
  await page.getByText(/Some capture files are missing/).waitFor();
  assert.deepEqual((await fixture('read')).ids,ran.ids);
  await fixture('put',[{file:'frame-d'}]);
  await fixture('expire');
  await page.reload();
  await startup('completed');
  await ready();
  await warning.waitFor({state:'hidden'});

  // Show the chosen capture before deletion and verify that the timeline refreshes.
  const day = page.getByRole('combobox',{name:'Day'});
  const oldest = await day.locator('option').last().getAttribute('value');
  assert(oldest);
  await day.selectOption(oldest);
  const old = page.getByRole('button',{name:/old\.example/}).last();
  await old.waitFor({state:'visible'});
  await click(true);
  await page.getByText('Screenshot segments pruned: 1.').waitFor();
  await old.waitFor({state:'hidden'});
  let result = await fixture('read');
  assert.deepEqual(result.ids,['future','pinned','unfinished']);
  assert.deepEqual(result.files,['frame-b','frame-d','frame-e']);

  // Pressure test: one sparse OPFS file accounts for the target. A recent
  // unpinned segment can be trimmed, never the pinned or non-ready records.
  await fixture('put',[
    {id:'pinned',file:'frame-b',pinned:true,bytes:512*1024*1024},
    {id:'recent',file:'frame-a',age:1},
  ]);
  await click(true);
  await ready();
  await page.getByRole('status').getByText('Screenshot segments pruned: 1.',{exact:true}).waitFor();
  result = await fixture('read');
  assert.deepEqual(result.ids,['future','pinned','unfinished']);
  assert.deepEqual(result.files,['frame-b','frame-d','frame-e']);
  console.log('PASS: packaged Overview reconciles and throttles; missing payload blocks pruning; Cancel is safe; confirmed retention and storage pressure remove only eligible IDB and OPFS data; timeline refreshes.');
} finally {
  await context?.close();
  await rm(dir,{recursive:true,force:true});
}
