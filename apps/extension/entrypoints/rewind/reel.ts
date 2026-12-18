import { DIRECTORY, openVault, readRequest, type Frame } from '../../../../packages/storage/src/vault';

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
    const rows = await records();
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY);
    let total = 0;
    const moments = [];
    for (const row of rows) {
      signal.throwIfAborted();
      const file = await (await dir.getFileHandle(row.file)).getFile();
      total += file.size;
      if (file.size < 12 || file.size > 2_000_000 || total > LIMIT) throw new Error('Reel input exceeds bounds');
      const header = new TextDecoder('ascii').decode(await file.slice(0, 12).arrayBuffer());
      if (header.slice(0, 4) !== 'RIFF' || header.slice(8) !== 'WEBP') throw new Error('A saved image is not a WebP');
      moments.push({ id: row.id, webp: file.slice(0, file.size, 'image/webp') });
    }
    return { rows, moments };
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
