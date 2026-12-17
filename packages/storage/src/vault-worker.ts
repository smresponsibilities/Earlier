import { commit, DIRECTORY, openVault, readRequest } from './vault.ts';
import type { Draft, Frame, Segment } from './vault.ts';

type Input =
  | { kind: 'put'; frame: Draft; buffer: ArrayBuffer }
  | { kind: 'segment'; segment: Segment }
  | { kind: 'delete'; segment: string }
  | { kind: 'repair' }
  | { kind: 'estimate' }
  | { kind: 'persist' };
const scope = self as unknown as DedicatedWorkerGlobalScope;
const STORE = ['frames', 'segments'];
const generation = /^frame-[0-9a-f-]+$/;
let queue: Promise<unknown> = Promise.resolve();
const remove = async (dir: FileSystemDirectoryHandle, file: string) => {
  if (!generation.test(file)) throw new Error('Unknown vault filename');
  try { await dir.removeEntry(file); }
  catch (error) { if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error; }
};
async function writeFrame(dir: FileSystemDirectoryHandle, frame: Draft, bytes: ArrayBuffer): Promise<Frame> {
  const file = 'frame-' + crypto.randomUUID();
  try {
    const handle = await dir.getFileHandle(file, { create: true });
    const sync = await handle.createSyncAccessHandle();
    try {
      if (sync.write(bytes, { at: 0 }) !== bytes.byteLength) throw new Error('Short generation write');
      sync.flush();
    } finally { sync.close(); }
    if ((await handle.getFile()).size !== bytes.byteLength) throw new Error('Generation size mismatch');
    return { ...frame, file, bytes: bytes.byteLength };
  } catch (error) {
    await remove(dir, file).catch(() => {});
    throw error;
  }
}
async function erase(db: IDBDatabase, dir: FileSystemDirectoryHandle, id: string) {
  const frames: Frame[] = await readRequest(db.transaction('frames').objectStore('frames').index('by_segment').getAll(id));
  // Commit metadata first so interrupted deletion leaves only orphan generations.
  await commit(db, STORE, tx => {
    tx.objectStore('segments').delete(id);
    for (const frame of frames) tx.objectStore('frames').delete(frame.id);
  });
  for (const f of frames) await remove(dir, f.file).catch(() => {});
  return frames.length;
}
const isQuota = (e: unknown) => e instanceof DOMException && e.name === 'QuotaExceededError';
async function handle(db: IDBDatabase, dir: FileSystemDirectoryHandle, input: Input): Promise<unknown> {
  switch (input.kind) {
    case 'estimate': return navigator.storage.estimate?.() ?? {};
    case 'persist': return await navigator.storage.persist?.() ?? false;
    case 'segment': {
      const s = input.segment;
      if (!s.id || !Number.isFinite(s.start) || !/^\d{4}-\d{2}-\d{2}$/.test(s.day) || typeof s.pinned !== 'boolean') throw new Error('Invalid segment');
      return commit(db, ['segments'], tx => tx.objectStore('segments').put({id:s.id, day:s.day, start:s.start, status:String(s.status), pinned:s.pinned, pinKey:Number(s.pinned)}));
    }
    case 'delete': return erase(db, dir, input.segment);
    case 'put': {
      const f = input.frame, buffer = input.buffer;
      if (!f.id || !f.segment || !Number.isFinite(f.ts) || !(buffer instanceof ArrayBuffer) || !buffer.byteLength ||
        !/^\d{4}-\d{2}-\d{2}$/.test(f.day) || [f.id, f.domain, f.url].some(v => typeof v !== 'string')) throw new Error('Invalid frame');
      const parent = await readRequest(db.transaction('segments').objectStore('segments').get(f.segment));
      if (!parent) throw new Error('Unknown segment');
      // Pick only typed metadata; never persist caller-supplied binary or arbitrary properties.
      const draft = { id:f.id, ts:f.ts, day:f.day, segment:f.segment, domain:f.domain, url:f.url };
      const previous: Frame | undefined = await readRequest(db.transaction('frames').objectStore('frames').get(f.id));
      const put = async () => {
        const row = await writeFrame(dir, draft, buffer);
        try { await commit(db, ['frames'], tx => tx.objectStore('frames').put(row)); }
        catch (error) { await remove(dir, row.file).catch(() => {}); throw error; }
        if (previous) await remove(dir, previous.file).catch(() => {});
        return row;
      };
      try { return await put(); }
      catch (error) {
        if (!isQuota(error)) throw error;
        const rows: Segment[] = await readRequest(db.transaction('segments').objectStore('segments').index('by_pinned').getAll(0));
        const choices = rows.filter(s => s.id !== f.segment && s.id !== previous?.segment).sort((a,b) => a.start - b.start || (a.id < b.id ? -1 : 1));
        // Drop at most one nonempty, oldest eligible segment before retrying.
        let freed = false;
        for (const choice of choices) {
          const count = await readRequest(db.transaction('frames').objectStore('frames').index('by_segment').count(choice.id));
          if (!count) continue;
          await erase(db, dir, choice.id);
          freed = true;
          break;
        }
        if (!freed) throw new Error('Storage full; pinned segments were preserved');
        try { return await put(); } catch (retry) {
          if (isQuota(retry)) throw new Error('Storage full after retry; pinned segments were preserved');
          throw retry;
        }
      }
    }
    case 'repair': {
      const rows: Frame[] = await readRequest(db.transaction('frames').objectStore('frames').getAll());
      const files = new Set(rows.map(r => r.file));
      const missing: string[] = [];
      for (const row of rows) {
        try { const file = await (await dir.getFileHandle(row.file)).getFile(); if (file.size !== row.bytes) missing.push(row.id); }
        catch (error) { if (error instanceof DOMException && error.name === 'NotFoundError') missing.push(row.id); else throw error; }
      }
      let pruned = 0;
      const enumerable = dir as FileSystemDirectoryHandle & { keys(): AsyncIterable<string> };
      for await (const file of enumerable.keys()) if (generation.test(file) && !files.has(file)) { await remove(dir, file); pruned++; }
      return { pruned, missing };
    }
    default: throw new Error('Unknown storage operation');
  }
}
let dbPromise: Promise<IDBDatabase> | undefined;
scope.onmessage = ({ data }: MessageEvent<{ id: number; input: Input }>) => {
  queue = queue.then(async () => {
    const { id, input } = data;
    try {
      if (!navigator.locks) throw new Error('Exclusive storage writer lock unavailable');
      const value = await navigator.locks.request(DIRECTORY, async () => {
        dbPromise ??= openVault().catch(error => { dbPromise = undefined; throw error; });
        const db = await dbPromise;
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY, { create: true });
        return handle(db, dir, input);
      });
      scope.postMessage({ id, value });
    } catch (error) { scope.postMessage({ id, error: error instanceof Error ? error.message : String(error) }); }
  }).catch(() => {});
};
