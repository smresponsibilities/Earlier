import { createReelWorker, runIdleCompactionPass } from './idle-compaction';

type PassReply = { pass: number; compacted: number; error?: string };

/**
 * Background idle-compaction entrypoint (T-37B). The service worker spawns
 * this worker during idle maintenance (idle !== 'active') so closed segments
 * compact and publish valid WebM reels + sprite strips even while rewind.html
 * stays closed. Each pass is bounded and self-cancelling: the encoding work
 * runs here, while publication keeps the vault DIRECTORY lock inside the
 * dedicated compaction vault worker.
 */
self.onmessage = (event: MessageEvent<{ pass?: number }>) => {
  const pass = event.data?.pass;
  if (pass === undefined) return;
  const scope = self as unknown as { postMessage(data: PassReply): void };
  const vault = createReelWorker();
  void runIdleCompactionPass({ permit: { signal: new AbortController().signal, stillIdle: () => true }, vault })
    .then(compacted => scope.postMessage({ pass, compacted }))
    .catch((error: unknown) => scope.postMessage({ pass, compacted: 0,
      error: String((error as Error | undefined)?.message ?? error) }));
};