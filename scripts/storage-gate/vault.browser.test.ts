import { fixture } from './webp-fixture.mjs';
import { expect, test } from 'vitest';
import { settleVaultOpen, vaultConnectionCache } from '../../packages/storage/src/vault.ts';
import { DIRECTORY, openVault, readFrame, readRequest, searchMonth, VaultClient } from '../../packages/storage/src/index.ts';

test('real Chromium worker transfers, writes and indexes a WebP', async () => {
  const client = new VaultClient();
  const id = crypto.randomUUID();
  const day = '2026-12-18';
  const bytes = Uint8Array.from(atob(fixture), value => value.charCodeAt(0));
  const webp = new Blob([bytes], {type:'image/webp'});
  const bitmap = await createImageBitmap(webp);
  expect([bitmap.width, bitmap.height]).toEqual([256,256]);
  bitmap.close();
  const db = await openVault();
  try {
    await client.request({kind:'segment',segment:{id,day,start:1,status:'ready',pinned:true}});
    const buffer = await webp.arrayBuffer();
    await client.request({kind:'put',frame:{id,day,ts:1,segment:id,domain:'example.org',url:'https://example.org/',title:'vitestchromiumfixture'},buffer});
    expect(buffer.byteLength).toBe(0);
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY);
    expect((await readFrame(db,dir,id))?.size).toBe(webp.size);
    expect((await searchMonth(db,'2026-12','vitestchromiumfixture')).map(result=>result.id)).toContain(id);
    const siblingId = crypto.randomUUID();
    await client.request({kind:'put',frame:{id:siblingId,day,ts:2,segment:id,domain:'example.org',url:'https://example.org/',title:'siblingfixture'},buffer:await webp.arrayBuffer()});
    const original = await readRequest<{file:string}>(db.transaction('frames').objectStore('frames').get(id));
    await client.request({kind:'deleteFrames',ids:[id]});
    expect(await readFrame(db,dir,id)).toBeUndefined();
    await expect(dir.getFileHandle(original.file)).rejects.toHaveProperty('name','NotFoundError');
    expect((await readFrame(db,dir,siblingId))?.size).toBe(webp.size);
    await client.request({kind:'delete',segment:id});
    expect(await searchMonth(db,'2026-12','vitestchromiumfixture')).toEqual([]);
  } finally { db.close(); client.close(); }
});

import { CaptureCoordinator, type CaptureSnapshot } from '../../packages/core/src/capture-coordinator.ts';
import { PolicyEngine } from '../../packages/core/src/policy.ts';


test.each([false, true])('synthetic JPEG to durable browser vault, invalidate during staging: %s', async (invalidate) => {
  const id = crypto.randomUUID();
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle(DIRECTORY, {create:true});
  const db = await openVault();
  const client = new VaultClient();
  const filenames = async () => {
    const out = new Set<string>();
    const entries = dir as FileSystemDirectoryHandle & { keys(): AsyncIterable<string> };
    for await (const file of entries.keys()) out.add(file);
    return out;
  };
  const baseline = await filenames();
  const day = '2026-12-18';
  let generation = 0;
  const raw = new OffscreenCanvas(32, 32);
  const ctx = raw.getContext('2d')!;
  ctx.fillStyle = '#2e6bf5';
  ctx.fillRect(0, 0, 32, 32);
  const jpeg = new Uint8Array(await (await raw.convertToBlob({type:'image/jpeg'})).arrayBuffer());
  const state = (): CaptureSnapshot => ({
    url:'https://fixture.example/guide', tabId:7, windowId:12, navigationGeneration:generation,
    focusGeneration:0, consentGeneration:0, captureEnabled:true, foregroundGesture:true,
    incognito:false, idleState:'active', focused:true, now:100,
  });
  try {
    const coordinator = new CaptureCoordinator({
      now: () => 100,
      snapshot: async () => state(),
      policy: () => new PolicyEngine(),
      acquire: async (id) => { expect(id).toBe(12); return jpeg; },
      prepare: async (input) => {
        const bitmap = await createImageBitmap(new Blob([new Uint8Array(input)], {type:'image/jpeg'}));
        try {
          ctx.drawImage(bitmap, 0, 0);
          const webp = await raw.convertToBlob({type:'image/webp', quality:0.72});
          expect(webp.type).toBe('image/webp');
          return webp;
        } finally { bitmap.close(); }
      },
      commit: async (webp, authorize) => {
        const buffer = await webp.arrayBuffer();
        try {
          await client.guardedPut({id,day,ts:100,segment:id,domain:'fixture.example',url:state().url},buffer,async () => {
            const staged = [...await filenames()].filter(file => !baseline.has(file));
            expect(staged).toHaveLength(1);
            expect(await readFrame(db,dir,id)).toBeUndefined();
            expect(await readRequest(db.transaction('segments').objectStore('segments').get(id))).toBeUndefined();
            if (invalidate) generation++;
            return authorize();
          });
          expect(buffer.byteLength).toBe(0);
          return true;
        } catch (error) {
          if (invalidate && error instanceof Error && error.message === 'Capture authorization invalidated') return false;
          throw error;
        }
      },
    });
    expect(await coordinator.capture()).toBe(invalidate ? 'invalidated' : 'stored');
    expect(jpeg.every(byte => byte === 0)).toBe(true);
    const stored = await readFrame(db,dir,id);
    const segment = await readRequest(db.transaction('segments').objectStore('segments').get(id));
    if (invalidate) {
      expect(stored).toBeUndefined();
      expect(segment).toBeUndefined();
      expect(await filenames()).toEqual(baseline);
    } else {
      expect(segment).toMatchObject({id,pinned:false});
      expect(stored?.size).toBeGreaterThan(0);
      const bitmap = await createImageBitmap(stored!);
      try { expect([bitmap.width,bitmap.height]).toEqual([32,32]); }
      finally { bitmap.close(); }
    }
  } finally {
    try { await client.request({kind:'delete',segment:id}); }
    finally { db.close(); client.close(); }
  }
});

test('recent forget crosses UTC midnight and wipe removes only an exact hostname', async () => {
  const client = new VaultClient();
  const db = await openVault();
  const rows = [
    {id:crypto.randomUUID(), ts:Date.UTC(2026,11,18,23,54), domain:'fixture-wipe.test'},
    {id:crypto.randomUUID(), ts:Date.UTC(2026,11,19,0,1), domain:'fixture-wipe.test'},
    {id:crypto.randomUUID(), ts:Date.UTC(2026,11,18,23,20), domain:'fixture-wipe.test'},
    {id:crypto.randomUUID(), ts:Date.UTC(2026,11,18,23,20), domain:'sub.fixture-wipe.test'},
  ];
  const marker='recentwipefixture';
  try {
    for (const {id,ts,domain} of rows) {
      const day=new Date(ts).toISOString().slice(0,10);
      await client.request({kind:'segment',segment:{id,day,start:ts,status:'ready',pinned:false}});
      const bytes=Uint8Array.from(atob(fixture), v=>v.charCodeAt(0));
      await client.request({kind:'put',frame:{id,day,ts,segment:id,domain,url:'https://'+domain,title:marker},buffer:bytes.buffer});
    }
    const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY);
    const filenames=await Promise.all(rows.map(async r=> (await readFrame(db,dir,r.id))?.name));
    expect(filenames.every(Boolean)).toBe(true);
    await expect(client.request({kind:'forgetRecent',after:Date.UTC(2026,11,18,23,52),before:Date.UTC(2026,11,19,0,7)})).resolves.toBe(2);
    await expect(client.request({kind:'wipeDomain',domain:'fixture-wipe.test'})).resolves.toBe(1);
    for (let i=0;i<3;i++) {
      expect(await readFrame(db,dir,rows[i]!.id)).toBeUndefined();
      await expect(dir.getFileHandle(filenames[i]!)).rejects.toMatchObject({name:'NotFoundError'});
    }
    expect((await searchMonth(db,'2026-12',marker)).map(x=>x.id)).toEqual([rows[3]!.id]);
    expect(await readFrame(db,dir,rows[3]!.id)).toBeDefined();
  } finally {
    for (const row of rows) await client.request({kind:'delete',segment:row.id});
    db.close();client.close();
  }
});

test('a rejected blocked IDB upgrade aborts after the last blocker closes', async () => {
  const name = 'upgrade-blocked-' + crypto.randomUUID();
  // A raw unmanaged tab deliberately does not close in response to versionchange.
  const initial = indexedDB.open(name, 1);
  initial.onupgradeneeded = () => {
    initial.result.createObjectStore('fixture').put({ pinned:true, bytes:7 }, 'frame');
  };
  const blocker = await readRequest(initial);
  try {
    const req = indexedDB.open(name, 2);
    const terminal = new Promise<string>(resolve => {
      req.addEventListener('error', () => resolve(req.error?.name ?? 'error'));
      req.addEventListener('success', () => { req.result.close(); resolve('unexpected success'); });
    });
    let migrated = false;
    await expect(settleVaultOpen(req, open => {
      migrated = true;
      open.result.createObjectStore('never-commit');
    })).rejects.toThrow('Storage upgrade blocked by another tab');
    expect(await readRequest(blocker.transaction('fixture').objectStore('fixture').get('frame'))).toEqual({ pinned:true, bytes:7 });
    blocker.close();
    expect(await terminal).toBe('AbortError');
    expect(migrated).toBe(false);
    const survivor = await readRequest(indexedDB.open(name));
    try {
      expect(survivor.version).toBe(1);
      expect(Array.from(survivor.objectStoreNames)).toEqual(['fixture']);
      expect(await readRequest(survivor.transaction('fixture').objectStore('fixture').get('frame'))).toEqual({ pinned:true, bytes:7 });
    } finally { survivor.close(); }
  } finally { blocker.close(); await readRequest(indexedDB.deleteDatabase(name)); }
});

test('versionchange invalidates a cached vault connection and the next request reopens', async () => {
  const name = 'vault-cache-' + crypto.randomUUID();
  let attempts = 0;
  const fromCache = vaultConnectionCache(async () => {
    attempts++;
    if (attempts === 1) throw new Error('synthetic open failure');
    return openVault(name);
  });
  await expect(fromCache()).rejects.toThrow('synthetic open failure');
  const opening = fromCache();
  expect(fromCache()).toBe(opening);
  const stale = await opening;
  let fresh: IDBDatabase | undefined;
  try {
    await readRequest(indexedDB.deleteDatabase(name));
    expect(() => stale.transaction('meta')).toThrow();
    fresh = await fromCache();
    expect(fresh).not.toBe(stale);
    expect(attempts).toBe(3);
    expect(await readRequest(fresh.transaction('meta').objectStore('meta').get('schemaVersion')))
      .toEqual({ id:'schemaVersion', schemaVersion:1 });
  } finally { fresh?.close(); stale.close(); await readRequest(indexedDB.deleteDatabase(name)); }
});
