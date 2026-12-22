import { toImageReplyWire, validImageRequest, validTier2Put, decodeBase64 } from '../../media/protocol';
import { isPackageSender } from '../../media/sender';
import { browser } from 'wxt/browser';
import { runImageWithBuffer } from '../../media/worker-client';
import { makeVaultClient } from '../../media/vault-client';
import type { Draft } from '../../../../packages/storage/src/vault';
import { registerForegroundOffscreen } from '../../media/foreground-offscreen';
registerForegroundOffscreen();
browser.runtime.onMessage.addListener((message, sender, respond) => {
  const trusted = isPackageSender(sender, browser.runtime.id, browser.runtime.getURL(''), 'background');
  if (trusted && typeof message === 'object' && message !== null &&
    (message as { route?: unknown }).route === 'vault-maintenance' &&
    ((message as { retentionDays?: unknown }).retentionDays === undefined ||
      [7, 14, 30].includes((message as { retentionDays: number }).retentionDays))) {
    // Background vault maintenance (T-35): the service worker cannot host the
    // vault's module worker, so repair/prune relays here like Tier 2 writes.
    const retentionDays = (message as { retentionDays?: number }).retentionDays;
    void (async () => {
      const client = makeVaultClient();
      try { return await client.request(retentionDays ? { kind: 'maintenance', retentionDays } : { kind: 'maintenance' }); }
      finally { client.close(); }
    })().then(respond, () => respond({ error: 'Vault maintenance failed' }));
    return true;
  }
  if (trusted && validTier2Put(message)) {
    // Tier 2 writes are relayed here because the MV3 service worker cannot
    // host the vault's module worker. The worker validates the full draft.
    void (async () => {
      const client = makeVaultClient();
      const frame = message.frame as unknown as Draft;
      try {
        // A scheduled transition owns a fresh segmentId (T-32): ensureSegment
        // lets the worker create it atomically with the first frame instead of
        // throwing 'Unknown segment' and silently dropping every capture.
        await client.request({ kind: 'put', frame, buffer: decodeBase64(message.webp),
          ensureSegment: { id: frame.segment, day: frame.day, start: frame.ts } });
        return true;
      } finally { client.close(); }
    })().then(respond, () => respond({ error: 'Vault write failed' }));
    return true;
  }
  if (!trusted || !validImageRequest(message) || message.route !== 'offscreen-image') return;
  // The encoded WebP must reach the background as base64: Chromium
  // JSON-serializes ArrayBuffer into {} across runtime.sendMessage.
  void runImageWithBuffer(message).then(
    reply => respond(toImageReplyWire(reply)),
    () => respond({ error: 'Image processing unavailable' }));
  return true;
});

