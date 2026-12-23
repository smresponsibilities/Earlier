import { compactMoments, type RawMoment } from '../../../packages/media/src/compaction';
import { inspectReel, type ReelCandidate, type ReelSnapshot } from '../../../packages/storage/src/compaction-vault';
import { DIRECTORY, openVault, readFrame, readRequest, type Frame, type Segment } from '../../../packages/storage/src/vault';
import CompactionVaultWorker from '../../../packages/storage/src/compaction-vault-worker.ts?worker';

/**
 * Shared bounded idle-compaction pass (T-37B). The Overview queue and the
 * background idle worker both compact closed, uncompacted segments through
 * this function: encoding happens on the calling context while reel
 * publication runs in the dedicated compaction vault worker. Every caller
 * supplies its own idleness permit, so user activity still aborts the encode.
 */

/** A segment is "closed" when nothing has been written to it for a whole bounded-session lifetime. */
export const CLOSED_AFTER_MS = 600_000;
const MIN_FRAMES = 12;
const MAX_FRAMES = 120;
// Publishing writes immutable reel/strip files through createSyncAccessHandle(),
// which exists only inside dedicated workers.
const REEL_TIMEOUT_MS = 60_000;

export interface CompactionPermit { signal: AbortSignal; stillIdle(): boolean }

type ReelRequest = { kind: 'snapshot'; segmentId: string } | { kind: 'publish'; candidate: ReelCandidate; reclaim?: boolean };
type ReelWorkerReply = { id: number; result?: unknown; error?: string };

/**
 * Publication client for the dedicated compaction worker. A wedged or failed
 * worker is replaced so the idle queue can retry on its next pass instead of
 * stalling behind a dead handle.
 */
export function createReelWorker() {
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

export interface IdlePassOptions {
  /** Idleness permit: aborted signal plus a liveness check re-run between segments. */
  permit: CompactionPermit;
  /** Publication client (createReelWorker) owned by the caller. */
  vault: ReturnType<typeof createReelWorker>;
  /** Upper bound of segments compacted per pass. */
  maxSegments?: number;
}

/**
 * One bounded compaction pass over closed, uncompacted segments. Returns the
 * number of segments compacted. Raw reclamation follows the opt-in
 * `reclaimRaw` setting (T-35) read from the vault settings store.
 */
export async function runIdleCompactionPass({ permit, vault, maxSegments = Number.POSITIVE_INFINITY }: IdlePassOptions): Promise<number> {
  let compacted = 0;
  const db = await openVault();
  try {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY);
    const cutoff = Date.now() - CLOSED_AFTER_MS;
    // Raw reclamation is opt-in (T-35): publish requests carry the flag only
    // when "Compact closed segments and reclaim raw screenshots" is on.
    const prefs = await readRequest<{ autoPrune?: boolean; reclaimRaw?: boolean } | undefined>(
      db.transaction('settings').objectStore('settings').get('overview-edits-v1'));
    const reclaim = prefs?.reclaimRaw === true;
    const segments = await readRequest<Segment[]>(db.transaction('segments').objectStore('segments').getAll());
    const candidates: { id: string; rows: Frame[] }[] = [];
    for (const segment of segments) {
      if (permit.signal.aborted || !permit.stillIdle()) return compacted;
      if (segment.status !== 'ready' || segment.start > cutoff) continue;
      if (await inspectReel(db, dir, segment.id)) continue;
      const rows = await readRequest<Frame[]>(db.transaction('frames').objectStore('frames').index('by_segment').getAll(segment.id));
      if (rows.length < MIN_FRAMES || rows.length > MAX_FRAMES || rows.some(row => row.ts > cutoff)) continue;
      candidates.push({ id: segment.id, rows: rows.sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : 1)) });
    }
    for (const { id, rows } of candidates.sort((a, b) => (b.rows[0]?.ts ?? 0) - (a.rows[0]?.ts ?? 0))) {
      if (permit.signal.aborted || !permit.stillIdle() || compacted >= maxSegments) return compacted;
      const moments: RawMoment[] = [];
      for (const row of rows) {
        const file = await readFrame(db, dir, row.id);
        if (!file) throw new Error('Missing compaction payload');
        // OPFS handles are extensionless (`frame-<uuid>`), so File.type is
        // '' rather than 'image/webp' even for valid WebP payloads. Slice
        // with 'image/webp' (matching reel.ts) so compactMoments accepts
        // real OPFS frames instead of failing with reason 'invalid-input'.
        const webp = file.type === 'image/webp' ? file : file.slice(0, file.size, 'image/webp');
        moments.push({ id: row.id, webp });
      }
      const compaction = await compactMoments(moments, permit);
      if (compaction.kind !== 'verified') continue;
      // Snapshot and publication hold the vault lock inside the dedicated
      // worker; the calling context cannot createSyncAccessHandle().
      const snapshot = await vault.request({ kind: 'snapshot', segmentId: id }) as ReelSnapshot;
      const candidate: ReelCandidate = {
        snapshot,
        codec: compaction.codec,
        reel: await compaction.media.arrayBuffer(),
        strip: await compaction.sprite.arrayBuffer(),
        deltas: [...compaction.deltas],
        // compaction.offsets is already in milliseconds (INTERVAL / 1000 = 250).
        offsets: [...compaction.offsets],
        spriteFrames: [...compaction.spriteFrames],
      };
      await vault.request({ kind: 'publish', candidate, reclaim }, [candidate.reel, candidate.strip]);
      compacted++;
    }
  } finally { db.close(); }
  return compacted;
}
