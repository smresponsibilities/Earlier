import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { chromium } from 'playwright';
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/') { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>Fixture</title>'); return; }
    const file = /^\/(index|vault|vault-worker)\.ts$/.exec(url.pathname)?.[1];
    if (!file) { res.writeHead(404); res.end(); return; }
    let code = await readFile(new URL('../../packages/storage/src/' + file + '.ts', import.meta.url), 'utf8');
    if (file === 'vault-worker') code += `
      const realWrite = FileSystemSyncAccessHandle.prototype.write;
      let failures = Number(new URL(self.location.href).searchParams.get('quota') || 0);
      FileSystemSyncAccessHandle.prototype.write = function (...args) {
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
  const work = page.evaluate(async () => {
    const { VaultClient, openVault, DIRECTORY, framesOnDay, readFrame } = await import('/index.ts');
    const client = new VaultClient();
    const db = await openVault();
    const putSegment = (id, pinned, start) => client.request({ kind:'segment', segment:{id,pinned,start,day:'2026-12-18',status:'ready'} });
    await putSegment('pinned', true, 1);
    await putSegment('old', false, 2);
    await putSegment('later', false, 3);
    const put = (id, segment, target=client) => {
      const buffer = Uint8Array.from({ length: 4096 }, (_, index) => index % 251).buffer;
      const frame = { id, day:'2026-12-18', ts:Number(id.slice(1)) || 0, segment, domain:'example.org', url:'https://example.org/' };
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
        if (!pinned || pinned.size !== 4096) throw new Error('Concurrent immutable read failed');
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
      quota.postMessage({id:7,input:{kind:'put',frame:{id:'retry',day:'2026-12-18',ts:1,segment:'later',domain:'example.org',url:'https://example.org/'},buffer:new ArrayBuffer(4096)}});
    });
    quota.terminate();
    if (!result.file || await readFrame(db,dir,'evict') || !(await readFrame(db,dir,'pin'))) throw new Error('Quota recovery failed');
    const rows = await framesOnDay(db, '2026-12-18');
    if (rows.length !== 202) throw new Error('Incorrect metadata count: '+rows.length);
    const broken = await readFrame(db, dir, 'retry');
    if (broken?.size !== 4096) throw new Error('Missing committed bytes');
    let replacing = true;
    const sameFrameReads = (async () => {
      let count = 0;
      while (replacing) {
        if ((await readFrame(db,dir,'retry'))?.size !== 4096) throw new Error('Same-frame replacement lost a reader');
        count++;
      }
      return count;
    })();
    try { for (let i = 0; i < 8; i++) await put('retry','later'); }
    finally { replacing = false; }
    const replacementReads = await sameFrameReads;
    if (!replacementReads) throw new Error('Same-frame reader did not run');
    client.close(); db.close();
    return { reads, replacementReads, samples };
  });
  const parallel = second.evaluate(async () => {
    for (let i=0; i<20; i++) {
      const check = await globalThis.other.request({kind:'repair'});
      if (check.pruned || check.missing.length) throw new Error('Concurrent repair disturbed live files');
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  });
  const [result] = await Promise.all([work, parallel]);
  await page.evaluate(async () => {
    const { VaultClient, DIRECTORY, openVault, framesOnDay } = await import('/index.ts');
    const client = new VaultClient();
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY);
    await dir.getFileHandle('frame-0101', {create:true});
    const repaired = await client.request({kind:'repair'});
    if (repaired.pruned !== 1 || repaired.missing.length) throw new Error(JSON.stringify(repaired));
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
    db.close(); client.close();
  });
  assert.equal(result.samples.length, 200);
  const p95 = result.samples.sort((a,b)=>a-b)[189];
  console.log(JSON.stringify({ writes:200, concurrentReads:result.reads, replacementReads:result.replacementReads, p95Ms:p95, targetMs:25, targetMet:p95 < 25 }));
} finally { await browser?.close(); server.close(); }
