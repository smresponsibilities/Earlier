import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
const {chromium} = await import(new URL('../../.test-tools/node_modules/playwright/index.mjs',import.meta.url).href);
const dist = fileURLToPath(new URL('../../apps/extension/.output/chrome-mv3/',import.meta.url));
const profile = await mkdtemp(join(tmpdir(),'earlier-backup-smoke-'));
let c;
try {
  c = await chromium.launchPersistentContext(profile,{channel:'chromium',acceptDownloads:true,args:['--disable-extensions-except='+dist,'--load-extension='+dist]});
  const sw = c.serviceWorkers()[0] ?? await c.waitForEvent('serviceworker',{timeout:15000});
  const p = await c.newPage();
  await p.goto('chrome-extension://'+new URL(sw.url()).host+'/rewind.html');
  const input = p.getByLabel('Import metadata backup');
  await p.getByText('No saved moments yet.').waitFor();
  await input.waitFor();
  p.on('dialog',d=>d.accept());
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
  await input.setInputFiles({name:'invalid.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({...fixture,history:[]}))});
  await p.getByText('Could not import metadata.',{exact:false}).waitFor();
  await input.setInputFiles({name:'valid.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(fixture))});
  await p.getByText('Imported metadata: 1 exclusions added, 1 labels and 1 pins matched, 2 unmatched.',{exact:true}).waitFor();
  await p.getByRole('button',{name:/Restored label.*Pinned/}).waitFor();
  const dl = p.waitForEvent('download'); await p.getByRole('button',{name:'Export metadata backup'}).click();
  const payload=await readFile(await (await dl).path(),'utf8');
  assert.deepEqual(JSON.parse(payload),{version:1,exclusions:['https://example.com','https://existing.test'],labels:[{frameId:id,title:'Restored label'}],pins:[id]});
  assert.ok(!payload.includes('captured.test')&&!payload.includes('fixture.webp'));
  assert.equal((await p.evaluate(()=>chrome.storage.local.get('earlier-privacy-v1')))['earlier-privacy-v1'].pauseUntil,1234);
  await input.setInputFiles({name:'valid.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(fixture))});
  await p.getByText('Imported metadata: 0 exclusions added, 1 labels and 1 pins matched, 2 unmatched.',{exact:true}).waitFor();
  console.log('PASS packaged rewind.html: rejection, matching, unmatched, additive exclusions, no capture metadata leak, downloaded schema, repeat import');
} finally {await c?.close();await rm(profile,{recursive:true,force:true});}
