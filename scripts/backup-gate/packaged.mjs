import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {launchOfficialEdge} from '../smoke/official-edge.mjs';
const {chromium} = await import(new URL('../../.test-tools/node_modules/playwright/index.mjs',import.meta.url).href);
const mode=process.argv[2]??'chromium';
assert(['chromium','official-edge'].includes(mode),'Unknown backup gate mode');
const build=mode==='chromium'?'chrome-mv3':'edge-mv3';
const dist=fileURLToPath(new URL('../../apps/extension/.output/'+build+'/',import.meta.url));
const profile = await mkdtemp(join(tmpdir(),'earlier-backup-smoke-'));
let context;
try {
  let origin, version;
  if(mode!=='chromium'){
    const result=await launchOfficialEdge(chromium,profile,dist);
    if(result.blocked){
      console.log(result.blocked+(result.version?' ('+result.version+')':''));
      process.exitCode=2;
    }else{
      ({context,origin,version}=result);
    }
  }else{
    const executablePath=process.env.EARLIER_CHROMIUM_EXECUTABLE;
    context=await chromium.launchPersistentContext(profile,{...(executablePath?{executablePath}:{channel:'chromium'}),
      acceptDownloads:true,args:['--disable-extensions-except='+dist,'--load-extension='+dist]});
    const sw=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker',{timeout:15000});
    origin='chrome-extension://'+new URL(sw.url()).host;
    version=context.browser()?.version();
  }
  if(context)await checkBackup(context,origin,version);
}finally{try { await context?.close(); } finally { await rm(profile,{recursive:true,force:true,maxRetries:4,retryDelay:250}); }}

async function checkBackup(context,origin,version,_executablePath){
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

  const exportButton=p.getByRole('button',{name:'Export metadata backup'});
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
  const payload=await readFile(await first.path(),'utf8');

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
  const delayedMs=Math.floor(performance.now()-before);
  assert(delayedMs>=2400,'Delayed fixture download did not occur after the expected delay');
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
  await input.setInputFiles({name:'downloaded.json',mimeType:'application/json',buffer:Buffer.from(payload)});
  await p.getByText('Imported metadata: 1 exclusions added, 1 labels and 1 pins matched, 0 unmatched.',{exact:true}).waitFor();
  await p.getByRole('button',{name:/Restored label.*Pinned/}).waitFor();
  assert.equal((await storageState()).frameCount,1);
  const card = p.getByRole('button',{name:/Restored label.*Pinned/});
  await card.focus();
  await p.keyboard.press('Enter');
  const details = p.getByRole('region',{name:'Segment details'});
  await p.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Segment details');
  const remove = details.getByRole('button',{name:'Delete selected screenshot'});
  await remove.focus();
  await p.keyboard.press('Enter');
  await p.getByRole('status').filter({hasText:'Saved screenshot deleted.'}).waitFor();
  await p.getByText('No saved moments yet.').waitFor();
  await p.waitForFunction(() => document.activeElement === document.querySelector('h1'));
  const receipt={status:'PASS',mode,version,build,negativePolicy:true,cancelUnchanged:true,
    keyboardExport:true,keyboardDeleteFocus:true,backupRoundtrip:true,delayedMs,nativeSaveAs:false,physicalWindows:false};
  console.log(JSON.stringify(receipt));
}
