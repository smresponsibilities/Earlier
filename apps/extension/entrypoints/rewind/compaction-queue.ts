import { compactMoments, type RawMoment } from '../../../../packages/media/src/compaction';
import { captureReelSnapshot, inspectReel, publishReel } from '../../../../packages/storage/src/compaction-vault';
import { DIRECTORY, openVault, readFrame, readRequest, type Frame, type Segment } from '../../../../packages/storage/src/vault';

const MIN_FRAMES = 12;
const MAX_FRAMES = 120;
// A segment is "closed" when nothing has been written to it for a whole
// bounded-session lifetime, so live recordings are never compacted.
const CLOSED_AFTER_MS = 600_000;

export interface IdleCompaction {
  /** Aborts the in-flight compaction immediately; the queue restarts itself. */
  pause(): void;
  stop(): void;
}

/**
 * Idle worker queue: compacts closed segments with enough frames, one at a
 * time, only while the Overview is visible. Raw WebP frames stay untouched —
 * deletion and pruning invalidate compactions through the vault, and any
 * pause aborts the encode via the AbortController.
 */
export function startIdleCompaction(): IdleCompaction {
  let controller = new AbortController();
  let stopped = false, running = false;
  let queued: ReturnType<typeof setTimeout> | undefined;
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';
  const permit = () => ({ signal: controller.signal, stillIdle: visible });
  async function pass() {
    if (stopped || running || !visible()) return;
    running = true;
    try {
      const db = await openVault();
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY);
      try {
        const cutoff = Date.now() - CLOSED_AFTER_MS;
        const segments = await readRequest<Segment[]>(db.transaction('segments').objectStore('segments').getAll());
        const candidates: { id: string; rows: Frame[] }[] = [];
        for (const segment of segments) {
          if (controller.signal.aborted || !visible()) return;
          if (segment.status !== 'ready' || segment.start > cutoff) continue;
          if (await inspectReel(db, dir, segment.id)) continue;
          const rows = await readRequest<Frame[]>(db.transaction('frames').objectStore('frames').index('by_segment').getAll(segment.id));
          if (rows.length < MIN_FRAMES || rows.length > MAX_FRAMES || rows.some(row => row.ts > cutoff)) continue;
          candidates.push({ id: segment.id, rows: rows.sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : 1)) });
        }
        for (const { id, rows } of candidates.sort((a, b) => (b.rows[0]?.ts ?? 0) - (a.rows[0]?.ts ?? 0))) {
          if (controller.signal.aborted || !visible()) return;
          const moments: RawMoment[] = [];
          for (const row of rows) {
            const file = await readFrame(db, dir, row.id);
            if (!file) throw new Error('Missing compaction payload');
            moments.push({ id: row.id, webp: file });
          }
          const compaction = await compactMoments(moments, permit());
          if (compaction.kind !== 'verified') continue;
          const snapshot = await captureReelSnapshot(db, id);
          await publishReel(db, dir, {
            snapshot,
            codec: compaction.codec,
            reel: await compaction.media.arrayBuffer(),
            strip: await compaction.sprite.arrayBuffer(),
            deltas: [...compaction.deltas],
            offsets: compaction.offsets.map(seconds => seconds * 1000),
            spriteFrames: [...compaction.spriteFrames],
          }, controller.signal);
        }
      } finally { db.close(); }
    } catch { /* Aborted or transient: the keep-alive schedules a fresh pass. */ }
    finally { running = false; }
  }
  function schedule() {
    if (stopped) return;
    clearTimeout(queued);
    queued = setTimeout(() => void pass(), 4000);
  }
  document.addEventListener('visibilitychange', schedule);
  keepAlive = setInterval(schedule, 45000);
  schedule();
  return {
    /** Aborts the in-flight compaction immediately and schedules a fresh pass. */
    pause() {
      controller.abort();
      controller = new AbortController();
      schedule();
    },
    stop() {
      stopped = true;
      controller.abort();
      clearTimeout(queued);
      clearInterval(keepAlive);
      document.removeEventListener('visibilitychange', schedule);
    },
  };
}