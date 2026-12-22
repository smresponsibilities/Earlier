import { compactMoments, type RawMoment } from '../../../../packages/media/src/compaction';
import { inspectReel, type ReelCandidate, type ReelSnapshot } from '../../../../packages/storage/src/compaction-vault';
import { DIRECTORY, openVault, readFrame, readRequest, type Frame, type Segment } from '../../../../packages/storage/src/vault';
import CompactionVaultWorker from '../../../../packages/storage/src/compaction-vault-worker.ts?worker';

const MIN_FRAMES = 12;
const MAX_FRAMES = 120;
// A segment is "closed" when nothing has been written to it for a whole
// bounded-session lifetime, so live recordings are never compacted.
const CLOSED_AFTER_MS = 600_000;
// Publishing writes immutable reel/strip files through
// createSyncAccessHandle(), which exists only inside dedicated workers, so
// snapshot and publication always run in compaction-vault-worker.ts.
const REEL_TIMEOUT_MS = 60_000;

type ReelRequest = { kind: 'snapshot'; segmentId: string } | { kind: 'publish'; candidate: ReelCandidate; reclaim?: boolean };
type ReelWorkerReply = { id: number; result?: unknown; error?: string };

/**
 * Publication client for the dedicated compaction worker. A wedged or failed
 * worker is replaced so the idle queue can retry on its next pass instead of
 * stalling behind a dead handle.
 */
function reelWorker() {
  let worker = new CompactionVaultWorker();
  let sequence = 0;
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  function settle(id: number, error: Error | undefined, result: unknown) {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    clearTimeout(entry.timer);
    if (error) entry.reject(error); else entry.resolve(result);
  }
  function replace(error: Error) {
    worker.terminate();
    for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
    pending.clear();
    worker = new CompactionVaultWorker();
    listen();
  }
  function listen() {
    worker.onmessage = ({ data }: MessageEvent<ReelWorkerReply>) => {
      settle(data.id, data.error ? new Error(data.error) : undefined, data.result);
    };
    worker.onerror = () => replace(new Error('Compaction vault worker failed'));
    worker.onmessageerror = () => replace(new Error('Compaction vault worker reply malformed'));
  }
  listen();
  return {
    request(input: ReelRequest, transfer: ArrayBuffer[] = []): Promise<unknown> {
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('Compaction vault worker timed out'));
          replace(new Error('Compaction vault worker timed out'));
        }, REEL_TIMEOUT_MS);
        pending.set(id, { resolve, reject, timer });
        try { worker.postMessage({ id, request: input }, transfer); }
        catch (error) { settle(id, error instanceof Error ? error : new Error('Compaction vault worker failed'), undefined); }
      });
    },
    /** Aborts in-flight publications; the worker aborts its own lock and commit. */
    cancel() {
      for (const id of pending.keys()) worker.postMessage({ cancel: id });
    },
    stop() {
      worker.terminate();
      for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('Compaction vault worker stopped')); }
      pending.clear();
    },
  };
}

export interface IdleCompaction {
  /** Aborts the in-flight compaction immediately; the queue restarts itself. */
  pause(): void;
  stop(): void;
}

/**
 * Idle worker queue: compacts closed segments with enough frames, one at a
 * time, only while the Overview is visible. Encoding happens on this page,
 * while reel publication runs in the dedicated compaction worker — the window
 * thread cannot createSyncAccessHandle() on the immutable media files. Raw
 * WebP frames stay untouched — deletion and pruning invalidate compactions
 * through the vault, and any pause aborts the encode via the AbortController.
 */
export function startIdleCompaction(): IdleCompaction {
  let controller = new AbortController();
  let stopped = false, running = false;
  let queued: ReturnType<typeof setTimeout> | undefined;
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  const vault = reelWorker();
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
        // Raw reclamation is opt-in (T-35): publish requests carry the flag
        // only when "Compact closed segments and reclaim raw screenshots" is on.
        const prefs = await readRequest<{ autoPrune?: boolean; reclaimRaw?: boolean } | undefined>(
          db.transaction('settings').objectStore('settings').get('overview-edits-v1'));
        const reclaim = prefs?.reclaimRaw === true;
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
          // Snapshot and publication hold the vault lock inside the dedicated
          // worker; the window thread cannot createSyncAccessHandle().
          const snapshot = await vault.request({ kind: 'snapshot', segmentId: id }) as ReelSnapshot;
          const candidate: ReelCandidate = {
            snapshot,
            codec: compaction.codec,
            reel: await compaction.media.arrayBuffer(),
            strip: await compaction.sprite.arrayBuffer(),
            deltas: [...compaction.deltas],
            offsets: compaction.offsets.map(seconds => seconds * 1000),
            spriteFrames: [...compaction.spriteFrames],
          };
          await vault.request({ kind: 'publish', candidate, reclaim }, [candidate.reel, candidate.strip]);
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
      vault.cancel();
      schedule();
    },
    stop() {
      stopped = true;
      controller.abort();
      clearTimeout(queued);
      clearInterval(keepAlive);
      vault.stop();
      document.removeEventListener('visibilitychange', schedule);
    },
  };
}