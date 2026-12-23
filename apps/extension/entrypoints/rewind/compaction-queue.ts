import { createReelWorker, runIdleCompactionPass, type CompactionPermit } from '../../media/idle-compaction';

export interface IdleCompaction {
  /** Aborts the in-flight compaction immediately; the queue restarts itself. */
  pause(): void;
  stop(): void;
}

/**
 * Idle worker queue: compacts closed segments with enough frames, one at a
 * time, only while the Overview is visible. Encoding happens on this page,
 * while reel publication runs in the dedicated compaction worker — the window
 * thread cannot createSyncAccessHandle() on the immutable media files. The
 * candidate scan and publication live in media/idle-compaction.ts so the
 * background idle worker (T-37B) runs the identical bounded pass when
 * rewind.html stays closed. Raw WebP frames stay untouched — deletion and
 * pruning invalidate compactions through the vault, and any pause aborts the
 * encode via the AbortController.
 */
export function startIdleCompaction(): IdleCompaction {
  let controller = new AbortController();
  let stopped = false, running = false;
  let queued: ReturnType<typeof setTimeout> | undefined;
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  const vault = createReelWorker();
  const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';
  const permit = (): CompactionPermit => ({ signal: controller.signal, stillIdle: visible });
  async function pass() {
    if (stopped || running || !visible()) return;
    running = true;
    try { await runIdleCompactionPass({ permit: permit(), vault }); }
    catch { /* Aborted or transient: the keep-alive schedules a fresh pass. */ }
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