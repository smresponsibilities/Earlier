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

import { applyShardPatches, buildShardChanges, searchVault, vaultMonths, writeShardChanges } from '../../packages/storage/src/index.ts';
import { loadMonth, saveBase, SEARCH_STORES } from '../../packages/storage/src/search-storage.ts';
import { commit } from '../../packages/storage/src/vault.ts';
import type { Frame, Segment } from '../../packages/storage/src/vault.ts';

const webpBuffer = () => Uint8Array.from(atob(fixture), value => value.charCodeAt(0)).buffer;

test('cross-month search reads every shard and delta and prunes with after:/before:', async () => {
  const client = new VaultClient();
  const db = await openVault();
  const markerA = 'crossmontha' + crypto.randomUUID().slice(0, 8);
  const markerB = 'crossmonthb' + crypto.randomUUID().slice(0, 8);
  const ids: string[] = [];
  try {
    for (const [day, ts, marker] of [
      ['2026-11-20', Date.UTC(2026, 10, 20, 10), markerA],
      ['2026-12-18', Date.UTC(2026, 11, 18, 10), markerB],
    ] as const) {
      const id = crypto.randomUUID();
      ids.push(id);
      await client.request({kind:'segment',segment:{id,day,start:ts,status:'ready',pinned:false}});
      await client.request({kind:'put',frame:{id,day,ts,segment:id,domain:'example.org',url:'https://example.org/',title:marker},buffer:webpBuffer()});
    }
    const both = await searchVault(db, 'crossmonth');
    expect(both.map(hit => hit.id).sort()).toEqual([...ids].sort());
    expect(both.map(hit => hit.day).sort()).toEqual(['2026-11-20','2026-12-18']);
    expect(await searchVault(db, markerA + ' after:2026-12-01')).toEqual([]);
    expect((await searchVault(db, 'crossmonth before:2026-12-01')).map(hit => hit.id)).toEqual([ids[0]]);
    const joined = await client.request({kind:'search',query:markerA,limit:5}) as {id:string;day:string;ts:number;url:string;title:string;snippet:string}[];
    expect(joined).toHaveLength(1);
    expect(joined[0]).toMatchObject({id:ids[0],day:'2026-11-20',ts:Date.UTC(2026,10,20,10),url:'https://example.org/'});
    expect(joined[0].title).toBe(markerA);
    expect(joined[0].snippet.length).toBeGreaterThan(0);
    expect(await vaultMonths(db)).toEqual(expect.arrayContaining(['2026-11','2026-12']));
  } finally {
    for (const id of ids) await client.request({kind:'delete',segment:id});
    db.close(); client.close();
  }
});

test('search sync patches merge onto stored shard content without dropping fields', async () => {
  const client = new VaultClient();
  const db = await openVault();
  const id = crypto.randomUUID();
  const day = '2026-12-18';
  const marker = 'renamesync' + crypto.randomUUID().slice(0, 8);
  try {
    await client.request({kind:'segment',segment:{id,day,start:1,status:'ready',pinned:false}});
    await client.request({kind:'put',frame:{id,day,ts:1,segment:id,domain:'example.org',url:'https://example.org/',title:marker,visibleText:'synthetic browsing fixture'},buffer:webpBuffer()});
    const label = 'renamed' + crypto.randomUUID().slice(0, 8);
    await applyShardPatches(db, [{frame:{id,day,url:'https://example.org/',title:label}}]);
    expect((await searchVault(db, label)).map(hit => hit.id)).toContain(id);
    expect(await searchVault(db, marker)).toEqual([]);
    const stored = (await loadMonth(db, '2026-12')).index.exportMonth('2026-12').find(frame => frame.id === id);
    expect(stored).toMatchObject({title:label,visibleText:'synthetic browsing fixture',pinned:false});
  } finally {
    await client.request({kind:'delete',segment:id});
    db.close(); client.close();
  }
});

test('pin sync marks every frame across months and import reconciliation merges overrides', async () => {
  const client = new VaultClient();
  const db = await openVault();
  const segment = crypto.randomUUID();
  const markerA = 'pinsynca' + crypto.randomUUID().slice(0, 8);
  const markerB = 'pinsyncb' + crypto.randomUUID().slice(0, 8);
  const rows = [
    {id:crypto.randomUUID(), day:'2026-11-20', ts:Date.UTC(2026,10,20,9), marker:markerA},
    {id:crypto.randomUUID(), day:'2026-12-18', ts:Date.UTC(2026,11,18,9), marker:markerB},
  ];
  try {
    await client.request({kind:'segment',segment:{id:segment,day:'2026-11-20',start:rows[0]!.ts,status:'ready',pinned:false}});
    for (const row of rows)
      await client.request({kind:'put',frame:{id:row.id,day:row.day,ts:row.ts,segment,domain:'example.org',url:'https://example.org/',title:row.marker},buffer:webpBuffer()});
    expect(await searchVault(db, 'pinned:true ' + markerA)).toEqual([]);
    // The backup-import reconciliation path: overrides describe the state the
    // restore transaction is about to commit, merged onto stored content.
    const changes = await buildShardChanges(db, rows.map(row => ({
      frame: {id:row.id, day:row.day, url:'https://example.org/', title:row.marker, pinned:true},
    })));
    expect(changes).toHaveLength(2);
    await writeShardChanges(db, changes);
    expect((await searchVault(db, 'pinned:true ' + markerA)).map(hit => hit.id)).toEqual([rows[0]!.id]);
    expect((await searchVault(db, 'pinned:true ' + markerB)).map(hit => hit.id)).toEqual([rows[1]!.id]);
    const stored = (await loadMonth(db, '2026-11')).index.exportMonth('2026-11').find(frame => frame.id === rows[0]!.id);
    expect(stored).toMatchObject({pinned:true, title:markerA});
  } finally {
    await client.request({kind:'delete',segment});
    db.close(); client.close();
  }
});

test('a patch for a frame without stored shard content becomes its full searchable content', async () => {
  const client = new VaultClient();
  const db = await openVault();
  const fresh = {id:crypto.randomUUID(), day:'2026-11-05', url:'https://example.org/', title:'freshpatch' + crypto.randomUUID().slice(0, 8), pinned:false};
  try {
    const changes = await buildShardChanges(db, [{frame:fresh}]);
    expect(changes).toEqual([{version:1,monthKey:'2026-11',op:'upsert',payload:expect.objectContaining({id:fresh.id,title:fresh.title,pinned:false})}]);
    await writeShardChanges(db, changes);
    expect((await searchVault(db, fresh.title)).map(hit => hit.id)).toContain(fresh.id);
  } finally {
    // The synthetic frame has no frames-store row, so purge cannot clean it;
    // remove the shard content directly the way saveBase does.
    const month = await loadMonth(db, '2026-11');
    month.index.remove(fresh.id);
    await commit(db, SEARCH_STORES, tx => saveBase(tx, '2026-11', month));
    expect(await searchVault(db, fresh.title)).toEqual([]);
    db.close(); client.close();
  }
});

test('a bounded session owns one segment created atomically and survives a live rename', async () => {
  const client = new VaultClient();
  const db = await openVault();
  const session = crypto.randomUUID();
  const marker = 'sessionseg' + crypto.randomUUID().slice(0, 8);
  const frames = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  const webp = webpBuffer();
  const editKey = 'segment:' + session + ':2026-12-18:https://example.org';
  try {
    // The first frame creates the session segment atomically (ensureSegment).
    await client.guardedPut({id:frames[0]!,segment:session,day:'2026-12-18',ts:1,domain:'example.org',url:'https://example.org/',title:marker},
      webp.slice(0), async () => true, {beforeStage: async () => true, ensureSegment:{id:session,day:'2026-12-18',start:1}});
    expect(await readRequest<Segment|undefined>(db.transaction('segments').objectStore('segments').get(session)))
      .toMatchObject({id:session,pinned:false,status:'ready'});
    // Later frames keep joining the same session segment.
    await client.guardedPut({id:frames[1]!,segment:session,day:'2026-12-18',ts:2,domain:'example.org',url:'https://example.org/',title:marker},
      webp.slice(0), async () => true, {beforeStage: async () => true});
    // A live rename in Overview stores an edit for the block; the session
    // still appends new frames into that same segment instead of fracturing.
    await commit(db, ['settings'], tx => tx.objectStore('settings').put({id:'overview-edits-v1', edits:{[editKey]:{title:'Renamed live'}}}));
    await client.guardedPut({id:frames[2]!,segment:session,day:'2026-12-18',ts:3,domain:'example.org',url:'https://example.org/',title:marker},
      webp.slice(0), async () => true, {beforeStage: async () => true});
    expect((await readRequest<Frame[]>(db.transaction('frames').objectStore('frames').index('by_segment').getAll(session)))
      .map(row => row.id).sort()).toEqual([...frames].sort());
    const row = await readRequest<Frame|undefined>(db.transaction('frames').objectStore('frames').get(frames[0]!));
    expect(row).toMatchObject({title:marker,dpr:1,zoomFactor:1,source:'browser'});
  } finally {
    await commit(db, ['settings'], tx => tx.objectStore('settings').delete('overview-edits-v1'));
    await client.request({kind:'delete',segment:session});
    db.close(); client.close();
  }
});

test('scheduled Tier 2 put creates its segment atomically via ensureSegment (T-32B regression)', async () => {
  const client = new VaultClient();
  const db = await openVault();
  const day = '2026-12-18';
  // createTier2Sampler mints a fresh segmentId on every URL transition and
  // writes through kind:'put' (no user-gesture port). Before T-36B the worker
  // refused to create the segment without an authorize challenge, so every
  // scheduled capture failed with 'Unknown segment' and stored zero frames.
  const segmentId = crypto.randomUUID();
  const frameId = crypto.randomUUID();
  try {
    const bytes = () => Uint8Array.from(atob(fixture), value => value.charCodeAt(0));
    const buffer = await new Blob([bytes()], {type:'image/webp'}).arrayBuffer();
    await client.request({kind:'put', frame:{id:frameId, day, ts:77, segment:segmentId, domain:'fixture.example', url:'https://fixture.example/'}, buffer,
      ensureSegment:{id:segmentId, day, start:77}});
    expect(buffer.byteLength).toBe(0);
    const row = await readRequest<{segment:string}>(db.transaction('frames').objectStore('frames').get(frameId));
    expect(row?.segment).toBe(segmentId);
    expect(await readRequest(db.transaction('segments').objectStore('segments').get(segmentId)))
      .toMatchObject({id:segmentId, day, start:77, status:'ready', pinned:false});
    expect(await readFrame(db, await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY), frameId)).toBeDefined();
    // Untracked writes still fail closed: a put without ensureSegment must not
    // invent segments.
    await expect(client.request({kind:'put', frame:{id:crypto.randomUUID(), day, ts:78, segment:crypto.randomUUID(),
      domain:'fixture.example', url:'https://fixture.example/'}, buffer: await new Blob([bytes()], {type:'image/webp'}).arrayBuffer()}))
      .rejects.toThrow('Unknown segment');
  } finally {
    await client.request({kind:'delete', segment:segmentId});
    db.close(); client.close();
  }
});
