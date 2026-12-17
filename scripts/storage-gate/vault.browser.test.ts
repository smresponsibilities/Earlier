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
