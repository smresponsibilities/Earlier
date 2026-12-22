import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { chromium } from 'playwright';
import { fixture } from './webp-fixture.mjs';
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/') {
      res.setHeader('Content-Type', 'text/html');
      res.end('<!doctype html><title>Fixture</title><script type="importmap">{"imports":{"mediabunny":"/mediabunny.mjs"}}</script>');
      return;
    }
    if (url.pathname === '/mediabunny.mjs') {
      res.setHeader('Content-Type', 'text/javascript');
      res.end(await readFile(new URL('../../node_modules/mediabunny/dist/bundles/mediabunny.mjs', import.meta.url), 'utf8'));
      return;
    }
    if (url.pathname === '/core/src/dhash.ts' || url.pathname === '/media/src/compaction.ts') {
      const source = url.pathname === '/core/src/dhash.ts'
        ? await readFile(new URL('../../packages/core/src/dhash.ts', import.meta.url), 'utf8')
        : (await readFile(new URL('../../packages/media/src/compaction.ts', import.meta.url), 'utf8')).replaceAll('../../core/src/', '/core/src/')
          // Dedicated workers cannot use import maps: rewrite the bare specifier.
          .replaceAll("'mediabunny'", "'/mediabunny.mjs'");
      res.setHeader('Content-Type', 'text/javascript');
      res.end(stripTypeScriptTypes(source, { mode: 'transform' }));
      return;
    }
    const file = /^\/(index|client|vault|vault-worker|reel-redact|search-storage|search-sync|maintenance|compaction-vault|search|chaptering)\.ts$/.exec(url.pathname)?.[1];
    if (!file) { res.writeHead(404); res.end(); return; }
    const base = file === 'search' || file === 'chaptering' ? 'core' : file === 'reel-redact' ? 'storage' : 'storage';
    let code = await readFile(new URL('../../packages/' + base + '/src/' + file + '.ts', import.meta.url), 'utf8');
    code = code.replace('../../core/src/search.ts', './search.ts');
    if (file === 'vault-worker') code += `
      const realWrite = FileSystemSyncAccessHandle.prototype.write;
      const query = new URL(self.location.href).searchParams;
      let failures = Number(query.get('quota') || 0), writeAttempt = 0;
      const fatalAt = Number(query.get('fatalAt') || 0);
      FileSystemSyncAccessHandle.prototype.write = function (...args) {
        if (++writeAttempt === fatalAt) throw new Error('Synthetic stage failure');
        if (failures-- > 0) throw new DOMException('Synthetic quota exhaustion', 'QuotaExceededError');
        return realWrite.apply(this,args);
      };`;
    res.setHeader('Content-Type', 'text/javascript');
    res.end(stripTypeScriptTypes(code, { mode: 'transform' }));
  } catch (e) {
    res.writeHead(500); res.end(String(e));
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch();
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto('http://127.0.0.1:' + server.address().port);
  const second = await ctx.newPage();
  await second.goto(page.url());
  await second.evaluate(async () => {
    const { VaultClient } = await import('/index.ts');
    const alternate = new VaultClient();
    globalThis.other = alternate;
  });
  const work = page.evaluate(async encoded => {
    const { VaultClient, openVault, DIRECTORY, framesOnDay, readFrame } = await import('/index.ts');
    const client = new VaultClient();
    const db = await openVault();
    const putSegment = (id, pinned, start) => client.request({ kind:'segment', segment:{id,pinned,start,day:'2026-12-18',status:'ready'} });
    await putSegment('pinned', true, 1);
    await putSegment('old', false, 2);
    await putSegment('later', false, 3);
    const webp = Uint8Array.from(atob(encoded), c => c.charCodeAt(0)).buffer;
    if (webp.byteLength < 32000 || webp.byteLength > 38000) throw new Error('Fixture outside size budget');
    const decoded = await createImageBitmap(new Blob([webp], { type:'image/webp' }));
    if (decoded.width !== 256 || decoded.height !== 256) throw new Error('Invalid WebP fixture');
    decoded.close();
    const put = (id, segment, target=client) => {
      const buffer = webp.slice(0);
      const frame = { id, day:'2026-12-18', ts:Number(id.slice(1)) || 0, title: id === 'evict' ? 'obsolete delta' : 'renderer chapter ' + id, visibleText:'synthetic browsing fixture', segment, domain:'example.org', url:'https://example.org/' };
      const sent = target.request({ kind:'put', frame, buffer });
      if (target === client && buffer.byteLength !== 0) throw new Error('Buffer not transferred');
      return sent;
    };
    await put('pin', 'pinned');
    await put('evict', 'old');
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY);
    const samples = [];
    let reads = 0, writing = true;
    const reader = (async () => {
      while (writing) {
        const pinned = await readFrame(db, dir, 'pin');
        if (!pinned || pinned.size !== webp.byteLength) throw new Error('Concurrent immutable read failed');
        reads++;
        await new Promise(resolve => setTimeout(resolve, 1));
      }
    })();
    try {
      for(let i=0;i<200;i++) { const t=performance.now(); await put('f'+i,'later'); samples.push(performance.now()-t); }
    } finally { writing = false; await reader; }
    if (!reads) throw new Error('Concurrent reader never ran');
    // A separately instantiated writer runs under the same Web Lock.
    const quota = new Worker('/vault-worker.ts?quota=1', {type:'module'});
    const result = await new Promise((resolve,reject) => {
      quota.onmessage = ({data}) => data.error ? reject(Error(data.error)) : resolve(data.value);
      quota.postMessage({id:7,input:{kind:'put',frame:{id:'retry',day:'2026-12-18',ts:1,segment:'later',domain:'example.org',url:'https://example.org/'},buffer:webp.slice(0)}});
    });
    quota.terminate();
    if (!result.file || await readFrame(db,dir,'evict') || !(await readFrame(db,dir,'pin'))) throw new Error('Quota recovery failed');
    const { searchMonth } = await import('/index.ts');
    const startRead = performance.now();
    const rows = await framesOnDay(db, '2026-12-18');
    const fullDayMs = performance.now()-startRead;
    if ((await searchMonth(db,'2026-12','obsolete')).length) throw new Error('Quota eviction left a ghost search hit');
    const priorHits = await searchMonth(db,'2026-12','renderer');
    const reopened = await openVault();
    const nextHits = await searchMonth(reopened,'2026-12','renderer');
    if (!priorHits.length || JSON.stringify(priorHits)!==JSON.stringify(nextHits)) throw new Error('Monthly BM25 ranks did not round-trip');
    reopened.close();
    if (rows.length !== 202) throw new Error('Incorrect metadata count: '+rows.length);
    const broken = await readFrame(db, dir, 'retry');
    if (broken?.size !== webp.byteLength) throw new Error('Missing committed bytes');
    let replacing = true;
    const sameFrameReads = (async () => {
      let count = 0;
      while (replacing) {
        if ((await readFrame(db,dir,'retry'))?.size !== webp.byteLength) throw new Error('Same-frame replacement lost a reader');
        count++;
      }
      return count;
    })();
    try { for (let i = 0; i < 8; i++) await put('retry','later'); }
    finally { replacing = false; }
    const replacementReads = await sameFrameReads;
    if (!replacementReads) throw new Error('Same-frame reader did not run');
    client.close(); db.close();
    return { reads, replacementReads, samples, fullDayMs, webpBytes:webp.byteLength };
  }, fixture);
  const parallel = second.evaluate(async () => {
    for (let i=0; i<20; i++) {
      const check = await globalThis.other.request({kind:'repair'});
      if (check.pruned || check.missing.length) throw new Error('Concurrent repair disturbed live files');
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  });
  const [result] = await Promise.all([work, parallel]);
  await page.evaluate(async () => {
    const { VaultClient, DIRECTORY, openVault, framesOnDay, readRequest, commit } = await import('/index.ts');
    const client = new VaultClient();
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY);
    for (let i=0;i<10;i++) await dir.getFileHandle('frame-010'+i, {create:true});
    const repaired = await client.request({kind:'repair'});
    if (repaired.pruned !== 10 || repaired.missing.length) throw new Error(JSON.stringify(repaired));
    const db = await openVault();
    const target = (await framesOnDay(db, '2026-12-18')).find(row => row.id === 'f0');
    // Deliberate fixture-only disk damage, after every writer has stopped.
    await dir.removeEntry(target.file);
    await dir.getFileHandle(target.file, { create:true });
    for (let pass = 0; pass < 2; pass++) {
      const report = await client.request({kind:'repair'});
      if (report.pruned || report.missing.length !== 1 || report.missing[0] !== 'f0') throw new Error(JSON.stringify(report));
      if (!(await framesOnDay(db, '2026-12-18')).some(row => row.id === 'f0')) throw new Error('Repair silently discarded metadata');
    }
    const getReport = () => readRequest(db.transaction('settings').objectStore('settings').get('vault-maintenance-v1'));
    const secondBroken = (await framesOnDay(db,'2026-12-18')).find(row=>row.id==='f1');
    await dir.removeEntry(secondBroken.file);
    await client.request({kind:'repair'});
    const reported = await getReport();
    if (reported?.missingCount !== 2 || reported.stale) throw new Error('Direct repair did not publish the new count');
    await client.request({kind:'deleteFrames',ids:['f0']});
    const invalidated = await getReport();
    if (!invalidated?.stale || invalidated.completedAt !== reported.completedAt) throw new Error('Deletion did not stale the missing diagnosis atomically');
    const reopened = new VaultClient();
    const actual = await reopened.request({kind:'maintenance'});
    if (actual.skipped || actual.missingCount !== 1 || (await getReport()).stale)
      throw new Error('Reopening hid a second still-missing payload');
    const cached = await reopened.request({kind:'maintenance'});
    if (!cached.skipped || cached.missingCount !== 1) throw new Error('A fresh diagnostic bypassed the cooldown');
    await reopened.request({kind:'deleteFrames',ids:['f1']});
    const cleared = await reopened.request({kind:'maintenance'});
    if (cleared.skipped || cleared.missingCount || (await getReport()).stale)
      throw new Error('Reconciliation did not clear the last missing payload');
    reopened.close();
    await dir.getFileHandle('frame-090', {create:true});
    const direct = await client.request({kind:'repair'});
    if (direct.pruned !== 1 || direct.missing.length || (await getReport()).stale)
      throw new Error('Explicit repair did not replace the cached report');
    const pinnedRow = (await framesOnDay(db,'2026-12-18')).find(row => row.id === 'pin');
    await commit(db,['frames'],tx=>tx.objectStore('frames').put({...pinnedRow,bytes:NaN}));
    const blocked = await client.request({kind:'maintenance',retentionDays:7});
    if (!blocked.invalidByteAccounting || blocked.segmentsPruned !== 0 ||
        !(await framesOnDay(db,'2026-12-18')).some(row=>row.id==='retry'))
      throw new Error('Invalid bytes on a pinned row failed to block old-frame pruning');
    await commit(db,['frames'],tx=>tx.objectStore('frames').put(pinnedRow));
    const {searchMonth} = await import('/index.ts');
    await client.request({kind:'segment',segment:{id:'batch',day:'2026-12-18',start:4,status:'ready',pinned:false}});
    const batch = ['batchone','batchtwo'].map((id,i)=>({frame:{ id, title:'batchedfixture', day:'2026-12-18', ts:301+i, segment:'batch',domain:'example.org',url:'https://example.org/' },buffer:new ArrayBuffer(35000)}));
    const negative = new Worker('/vault-worker.ts?fatalAt=2', {type:'module'});
    const failed = await new Promise(resolve => {
      negative.onmessage = ({data}) => resolve(data.error);
      negative.postMessage({id:10,input:{kind:'putBatch',frames:batch}});
    });
    negative.terminate();
    if (failed !== 'Synthetic stage failure') throw new Error('Fixture did not hit stage failure');
    if ((await framesOnDay(db,'2026-12-18')).some(row => row.segment === 'batch') ||
        (await searchMonth(db,'2026-12','batchedfixture')).length) throw new Error('Batch partially committed');
    if ((await client.request({kind:'repair'})).pruned) throw new Error('Failed batch leaked staged binary');
    const pending = client.request({kind:'putBatch',frames:batch,durability:'relaxed'});
    if (batch.some(item=>item.buffer.byteLength !== 0)) throw new Error('Batch did not transfer buffers');
    await pending;
    if ((await searchMonth(db,'2026-12','batchedfixture')).length !== 2) throw new Error('Batch search rows missing');
    await client.request({kind:'forget',day:'2026-12-18',after:301,before:301});
    if ((await searchMonth(db,'2026-12','batchedfixture')).length !== 1) throw new Error('Forget left ghost hits');
    await client.request({kind:'delete',segment:'batch'});
    if ((await searchMonth(db,'2026-12','batchedfixture')).length) throw new Error('Delete left ghost hits');

    const month = '2027-01', day = month + '-02';
    for (let i = 0; i <= 50; i++) {
      const id = 'guarded-' + i;
      const draft = {id, segment:id, day, ts:Date.parse(day+'T06:00:00Z') + i,
        title:'guardedboundfixture', domain:'example.org', url:'https://example.org/'};
      if (i === 50) {
        const readCount = store => new Promise((resolve,reject) => {
          const request=db.transaction(store).objectStore(store).count(store==='search_shards'?month:undefined);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const originalFrames = (await framesOnDay(db,day)).length;
        const beforeDeltas = await readCount('search_deltas');
        const stagedNames = async () => { const names = []; for await (const name of dir.keys()) names.push(name); return names.sort().join(','); };
        const priorNames = await stagedNames();
        const phases = [];
        const preDenied = await client.guardedPut(draft, new ArrayBuffer(32), async () => {
          phases.push('commit'); return true;
        }, {beforeStage:async () => {
          phases.push(await stagedNames() === priorNames ? 'stage' : 'stage-already-written');
          return false;
        }}).then(() => '', error => error.message);
        if (preDenied !== 'Capture staging authorization invalidated' || phases.join(',') !== 'stage' ||
            await stagedNames() !== priorNames) throw new Error('Denied pre-stage guard touched the vault');
        phases.length = 0;
        const denied = await client.guardedPut(draft, new ArrayBuffer(32), async () => {
          phases.push('commit'); return false;
        }, {beforeStage:async () => { phases.push('stage'); return true; }}).then(() => '', error => error.message);
        if (phases.join(',') !== 'stage,commit' || await stagedNames() !== priorNames)
          throw new Error('Staged commit denial skipped a phase or left a payload');
        if (denied !== 'Capture authorization invalidated' || (await framesOnDay(db,day)).length !== originalFrames ||
            (await readCount('search_shards')) !== 0 || (await readCount('search_deltas')) !== beforeDeltas ||
            (await client.request({kind:'repair'})).pruned) throw new Error('Denied capture altered durable state or left staged data');
      }
      await client.guardedPut(draft, new ArrayBuffer(32), async () => true,
        i === 50 ? {beforeStage:async () => true} : undefined);
    }
    const readStore = (store, key) => readRequest(db.transaction(store).objectStore(store).get(key));
    const deltaCount = await readRequest(db.transaction('search_deltas').objectStore('search_deltas').index('by_month').count(month));
    if (deltaCount !== 1 || (await readStore('search_shards',month))?.frames.length !== 50 ||
        (await framesOnDay(db,day)).length !== 51) throw new Error('Guarded saves did not compact once at the monthly bound');
    const dstDay = '2027-01-03', now = Date.parse(dstDay+'T00:05:00+05:30');
    await client.request({kind:'segment',segment:{id:'tz-ready',day:dstDay,start:now,status:'ready',pinned:false}});
    await client.request({kind:'segment',segment:{id:'tz-pinned',day:dstDay,start:now,status:'ready',pinned:true}});
    await client.request({kind:'segment',segment:{id:'tz-busy',day:dstDay,start:now,status:'writing',pinned:false}});
    await client.request({kind:'segment',segment:{id:'tz-shared',day:dstDay,start:now,status:'ready',pinned:false}});
    const fixtureFrames = [['remove','tz-ready',now],['unpin-keep','tz-pinned',now],['busy-keep','tz-busy',now],
      ['shared-remove','tz-shared',now],['shared-outside','tz-shared',now-900_001]]
      .map(([id,segment,ts])=>({frame:{id,segment,ts,day:dstDay,domain:'example.org',url:'https://example.org/'},buffer:new ArrayBuffer(32)}));
    await client.request({kind:'putBatch',frames:fixtureFrames});
    if (await client.request({kind:'forgetRecent',after:now-900_000,before:now}) !== 4 ||
        (await framesOnDay(db,dstDay)).map(frame=>frame.id).join(',') !== 'shared-outside' ||
        (await readStore('segments','tz-ready')) ||
        !(await readStore('segments','tz-pinned')) || !(await readStore('segments','tz-busy')) ||
        !(await readStore('segments','tz-shared'))) throw new Error('Wrong timestamp range or segment preservation after Forget Recent');
    db.close(); client.close();
  });
  assert.equal(result.samples.length, 200);
  const p95 = result.samples.sort((a,b)=>a-b)[189];
  console.log(JSON.stringify({ writes:200, concurrentReads:result.reads, replacementReads:result.replacementReads, webpBytes:result.webpBytes, p95Ms:p95, fullDayMs:result.fullDayMs, targetMs:25, targetMet:p95 < 25 }));
} finally { await browser?.close(); server.close(); }
