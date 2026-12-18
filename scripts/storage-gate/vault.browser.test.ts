import { fixture } from './webp-fixture.mjs';
import { expect, test } from 'vitest';
import { DIRECTORY, openVault, readFrame, searchMonth, VaultClient } from '../../packages/storage/src/index.ts';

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
    await client.request({kind:'delete',segment:id});
    expect(await readFrame(db,dir,id)).toBeUndefined();
    expect(await searchMonth(db,'2026-12','vitestchromiumfixture')).toEqual([]);
  } finally { db.close(); client.close(); }
});

import { CaptureCoordinator, type CaptureSnapshot } from '../../apps/extension/media/capture-coordinator.ts';
import { PolicyEngine } from '../../packages/core/src/policy.ts';
import { commit, type Frame } from '../../packages/storage/src/vault.ts';

test.each([false, true])('synthetic JPEG to durable browser vault, invalidate during staging: %s', async (invalidate) => {
  const id = crypto.randomUUID();
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('capture-test-' + id, {create: true});
  const db = await openVault('capture-test-' + id);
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
        const file = id + '.webp';
        const handle = await dir.getFileHandle(file, {create:true});
        const staging = await handle.createWritable();
        try { await staging.write(webp); await staging.close(); }
        catch (error) { await staging.abort().catch(() => undefined); throw error; }
        let visible = false;
        try {
          if (invalidate) generation++;
          if (!await authorize()) return false;
          const row: Frame = {id,day,ts:100,segment:id,domain:'fixture.example',
            url:state().url,file,bytes:webp.size,reelOffsetMs:null,stripIndex:null,
            dpr:1,zoomFactor:1,source:'browser'};
          await commit(db,['frames'], tx => { tx.objectStore('frames').add(row); });
          visible = true;
          return true;
        } finally {
          if (!visible) await dir.removeEntry(file);
        }
      },
    });
    expect(await coordinator.capture()).toBe(invalidate ? 'invalidated' : 'stored');
    expect(jpeg.every(byte => byte === 0)).toBe(true);
    const stored = await readFrame(db,dir,id);
    if (invalidate) {
      expect(stored).toBeUndefined();
      await expect(dir.getFileHandle(id + '.webp')).rejects.toMatchObject({name:'NotFoundError'});
    } else {
      expect(stored?.size).toBeGreaterThan(0);
      const bitmap = await createImageBitmap(stored!);
      try { expect([bitmap.width,bitmap.height]).toEqual([32,32]); }
      finally { bitmap.close(); }
    }
  } finally {
    db.close();
    await root.removeEntry('capture-test-' + id,{recursive:true});
    await new Promise<void>((resolve, reject) => {
      const deletion = indexedDB.deleteDatabase('capture-test-' + id);
      deletion.onsuccess = () => resolve();
      deletion.onerror = () => reject(deletion.error);
      deletion.onblocked = () => reject(new Error('Fixture database still open'));
    });
  }
});
