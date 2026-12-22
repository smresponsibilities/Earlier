import { DIRECTORY, openVault, readRequest, type Frame } from '../../../../packages/storage/src/vault';
import { inspectReel } from '../../../../packages/storage/src/compaction-vault';

const LIMIT = 64 * 1024 * 1024;
export async function exportSegmentReel(segment: string, ids: string[], signal: AbortSignal, deliver: (reel: Blob) => void): Promise<void> {
  if (!navigator.locks || ids.length < 2 || ids.length > 120 || new Set(ids).size !== ids.length) throw new Error('Unsupported reel selection');
  const records = async () => {
    const db = await openVault();
    try {
      const store = db.transaction('frames').objectStore('frames');
      return await Promise.all(ids.map(async id => {
        const row: Frame | undefined = await readRequest(store.get(id));
        if (row?.segment !== segment) throw new Error('Selection changed');
        return row;
      }));
    } finally { db.close(); }
  };
  const snapshot = await navigator.locks.request(DIRECTORY, { signal }, async () => {
    const db = await openVault();
    try {
      const store = db.transaction('frames').objectStore('frames');
      const rows = await Promise.all(ids.map(async id => {
        const row: Frame | undefined = await readRequest(store.get(id));
        if (row?.segment !== segment) throw new Error('Selection changed');
        return row;
      }));
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY);
      let total = 0;
      const blobs = new Map<string, Blob>();
      for (const row of rows) {
        signal.throwIfAborted();
        if (!row.file) continue; // reel-backed: decoded below from the verified reel
        const file = await (await dir.getFileHandle(row.file)).getFile();
        total += file.size;
        if (file.size < 12 || file.size > 2_000_000 || total > LIMIT) throw new Error('Reel input exceeds bounds');
        const header = new TextDecoder('ascii').decode(await file.slice(0, 12).arrayBuffer());
        if (header.slice(0, 4) !== 'RIFF' || header.slice(8) !== 'WEBP') throw new Error('A saved image is not a WebP');
        blobs.set(row.id, file.slice(0, file.size, 'image/webp'));
      }
      // Raw-reclaimed frames (T-35) keep their pixels only inside the segment
      // reel; decode the exact moments so export keeps working after
      // reclamation (T-36B) and never touches getFileHandle('').
      const reelBacked = rows.filter(row => !row.file);
      if (reelBacked.length) {
        if (reelBacked.some(row => row.reelOffsetMs === null || row.reelOffsetMs === undefined)) throw new Error('Missing saved payload');
        const compaction = await inspectReel(db, dir, segment);
        if (!compaction) throw new Error('Missing decoded reel sample');
        const at = (row: Frame) => {
          const index = compaction.snapshot.sources.findIndex((source: { id: string }) => source.id === row.id);
          return ((index >= 0 ? compaction.offsets[index] : undefined) ?? row.reelOffsetMs) / 1000;
        };
        const reel = await (await (await dir.getDirectoryHandle('compactions')).getFileHandle(compaction.video.id)).getFile();
        const { decodeReelMoments } = await import('../../../../packages/media/src/compaction');
        const decoded = await decodeReelMoments(reel, reelBacked.map(row => row.id), reelBacked.map(at),
          { signal, stillIdle: () => !signal.aborted });
        for (const moment of decoded) blobs.set(moment.id, moment.webp);
      }
      if (blobs.size !== rows.length) throw new Error('Missing saved payload');
      const moments = rows.map(row => ({ id: row.id, webp: blobs.get(row.id)! }));
      return { rows, moments };
    } finally { db.close(); }
  });
  const { encodeWebmReel } = await import('../../../../packages/media/src/compaction');
  const reel = await encodeWebmReel(snapshot.moments, { signal, stillIdle: () => !signal.aborted });
  await navigator.locks.request(DIRECTORY, { signal }, async () => {
    const current = await records();
    if (current.some((row, i) => row.file !== snapshot.rows[i]!.file || row.ts !== snapshot.rows[i]!.ts)) throw new Error('Saved screenshots changed during export');
    signal.throwIfAborted();
    deliver(reel);
  });
}
