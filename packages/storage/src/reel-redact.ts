import { commit } from './vault.ts';
import type { Frame } from './vault.ts';
import { captureReelSnapshot, inspectReel, publishReel } from './compaction-vault.ts';
import type { ReelCandidate } from './compaction-vault.ts';
import type { IdlePermit } from '../../media/src/compaction.ts';

// The media compaction module pulls in mediabunny; it is loaded lazily so the
// vault worker's static graph (loaded on every storage request) stays small.
type CompactionModule = typeof import('../../media/src/compaction.ts');
let compactionModule: Promise<CompactionModule> | undefined;
function loadCompaction(): Promise<CompactionModule> {
  compactionModule ??= import('../../media/src/compaction.ts');
  return compactionModule;
}

/**
 * Safe Redaction & Repack (T-35). Raw WebP sources are reclaimed after a
 * verified compaction, so a frame's pixels can live only inside the segment
 * reel. Deleting such a frame must rebuild the reel (and sprite strip)
 * without it: decode kept samples, re-encode, verify, swap under the
 * DIRECTORY Web Lock, then unlink the old generation. When too few frames
 * remain for a valid reel, the kept samples are restored as raw stills
 * instead — the segment simply stops being compacted.
 */
export type ReelRow = {
  id: string;
  snapshot: { segmentId: string; version: 1; sources: { id: string; file: string }[] };
  codec: 'vp9' | 'avc';
  video: { id: string; bytes: number; sha256: string };
  sprite: { id: string; bytes: number; sha256: string };
  offsets: number[];
  spriteFrames: number[];
  deltas: number[];
};
const compactionKey = (id: string) => 'compaction:' + id;
export const RAW_FILE = /^frame-[a-f0-9-]{36}$/;

function stripTileFor(spriteFrames: readonly number[], index: number): number {
  let tile = 0;
  for (let i = 0; i < spriteFrames.length; i++) if (spriteFrames[i]! <= index) tile = i;
  return tile;
}

export type Redaction =
  | { unchanged: true }
  | { dropped: true }
  | { restored: number }
  | { repacked: true };

export async function redactReel(
  db: IDBDatabase, vault: FileSystemDirectoryHandle, segmentId: string,
  deletedIds: readonly string[], permit: IdlePermit,
): Promise<Redaction> {
  if (!/^[a-z0-9-]{1,120}$/i.test(segmentId)) throw new Error('Invalid compaction segment ID');
  if (!deletedIds.length || deletedIds.some(id => typeof id !== 'string' || !id)) throw new Error('Invalid redaction request');
  const row = await inspectReel(db, vault, segmentId) as ReelRow | undefined;
  if (!row || !Array.isArray(row.offsets) || !Array.isArray(row.spriteFrames) ||
    !row.snapshot || !Array.isArray(row.snapshot.sources)) throw new Error('Compaction unavailable for redaction');
  const deleted = new Set(deletedIds);
  const keptEntries = row.snapshot.sources
    .map((source, index) => ({ source, atSeconds: (row.offsets[index] ?? index * 250) / 1000 }))
    .filter(({ source }) => !deleted.has(source.id));
  if (keptEntries.length === row.snapshot.sources.length) return { unchanged: true };
  const { compactMoments, decodeReelMoments } = await loadCompaction();
  const directory = await vault.getDirectoryHandle('compactions');
  const reel = await (await directory.getFileHandle(row.video.id)).getFile();
  const moments = keptEntries.length
    ? await decodeReelMoments(reel, keptEntries.map(entry => entry.source.id), keptEntries.map(entry => entry.atSeconds), permit)
    : [];
  if (keptEntries.length >= 12) {
    // Re-encode and republish. If no codec verifies in this browser, fall
    // through to restoring raw stills so the delete can still complete.
    const compaction = await compactMoments(moments, permit).catch(() => undefined);
    if (compaction?.kind === 'verified') {
      const current = await captureReelSnapshot(db, segmentId);
      const candidate: ReelCandidate = {
        snapshot: { segmentId, version: 1, sources: current.sources.filter(source => !deleted.has(source.id)) },
        codec: compaction.codec,
        reel: await compaction.media.arrayBuffer(),
        strip: await compaction.sprite.arrayBuffer(),
        deltas: [...compaction.deltas],
        // compaction.offsets is already in milliseconds (INTERVAL / 1000 = 250).
        offsets: [...compaction.offsets],
        spriteFrames: [...compaction.spriteFrames],
      };
      // The caller holds the DIRECTORY Web Lock; ignore the frame IDs about
      // to be deleted atomically in purge() right after redactReel() returns.
      await publishReel(db, vault, candidate, permit.signal, deleted);
      await commit(db, ['frames'], tx => {
        const store = tx.objectStore('frames');
        for (const [index, source] of candidate.snapshot.sources.entries()) {
          const request = store.get(source.id);
          request.onsuccess = () => {
            const prior = request.result as Frame | undefined;
            if (!prior) return;
            store.put({ ...prior, reelOffsetMs: candidate.offsets[index] ?? index * 250,
              stripIndex: stripTileFor(candidate.spriteFrames, index) });
          };
        }
      });
      for (const id of [row.video.id, row.sprite.id]) await directory.removeEntry(id).catch(() => {});
      return { repacked: true };
    }
  }
  if (!keptEntries.length) {
    await commit(db, ['settings'], tx => tx.objectStore('settings').delete(compactionKey(segmentId)));
    return { dropped: true };
  }
  // Too few kept frames for a valid reel: restore them as raw stills.
  const names = new Map(moments.map(moment => [moment.id, 'frame-' + crypto.randomUUID()]));
  await commit(db, ['frames', 'settings'], tx => {
    const store = tx.objectStore('frames');
    for (const moment of moments) {
      const request = store.get(moment.id);
      request.onsuccess = () => {
        const prior = request.result as Frame | undefined;
        if (!prior) return;
        store.put({ ...prior, file: names.get(moment.id)!, bytes: moment.webp.size,
          reelOffsetMs: null, stripIndex: null });
      };
    }
    tx.objectStore('settings').delete(compactionKey(segmentId));
  });
  for (const moment of moments) {
    const file = await vault.getFileHandle(names.get(moment.id)!, { create: true });
    const bytes = await moment.webp.arrayBuffer();
    const writer = await (file as FileSystemFileHandle & { createSyncAccessHandle(): { write(bytes: ArrayBuffer, options?: { at?: number }): number; flush(): void; close(): void } }).createSyncAccessHandle();
    try { if (writer.write(bytes, { at: 0 }) !== bytes.byteLength) throw new Error('Short restored still write'); writer.flush(); }
    finally { writer.close(); }
  }
  return { restored: moments.length };
}

/**
 * Raw reclamation after a verified publication: raw WebP files are deleted
 * and frames become reel-backed (reelOffsetMs/stripIndex, no file). The
 * compaction row's snapshot is updated so inspectReel keeps validating.
 */
export async function reclaimAfterPublish(db: IDBDatabase, vault: FileSystemDirectoryHandle, row: unknown): Promise<number> {
  const reel = row as ReelRow;
  if (!reel?.snapshot || !Array.isArray(reel.snapshot.sources) || !Array.isArray(reel.offsets) ||
    !Array.isArray(reel.spriteFrames)) throw new Error('Invalid compaction row for reclamation');
  const sources = reel.snapshot.sources;
  await commit(db, ['frames', 'settings'], tx => {
    const store = tx.objectStore('frames');
    const rows = tx.objectStore('settings').get(compactionKey(reel.snapshot.segmentId));
    rows.onsuccess = () => {
      const prior = rows.result as ReelRow | undefined;
      if (!prior) return;
      tx.objectStore('settings').put({ ...prior,
        snapshot: { ...prior.snapshot, sources: prior.snapshot.sources.map(source => ({ ...source, file: '' })) } });
    };
    for (const [index, source] of sources.entries()) {
      const request = store.get(source.id);
      request.onsuccess = () => {
        const prior = request.result as Frame | undefined;
        if (!prior || (prior.reelOffsetMs !== null && prior.reelOffsetMs !== undefined)) return;
        store.put({ ...prior, file: '', reelOffsetMs: reel.offsets[index] ?? index * 250,
          stripIndex: stripTileFor(reel.spriteFrames, index) });
      };
    }
  });
  let removed = 0;
  for (const source of sources) if (RAW_FILE.test(source.file)) {
    await vault.removeEntry(source.file).then(() => { removed++; }).catch(() => {});
  }
  return removed;
}
