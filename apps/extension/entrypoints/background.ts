import { defineBackground } from 'wxt/utils/define-background';
import { browser } from 'wxt/browser';
import { registerOnboarding } from './welcome/install';
import { singleFlightOffscreen } from '../media/chromium-offscreen';
import { projectImageMetadata, validImageRequest } from '../media/protocol';
import { isNavigationIdentity, readImageSession } from '../media/session';
import { ImageWorkerUnavailable, runImage } from '../media/worker-client';

export default defineBackground(() => {
  registerOnboarding();
  // Only package pages may invoke a synthetic check. No passive capture listeners.
  const chromeApi = (globalThis as unknown as { chrome?: { offscreen?: Parameters<typeof singleFlightOffscreen>[1]; runtime: Parameters<typeof singleFlightOffscreen>[0] } }).chrome;
  const ensureDocument = !import.meta.env.FIREFOX && chromeApi?.offscreen ?
    singleFlightOffscreen(chromeApi.runtime, chromeApi.offscreen) : undefined;
  let working = false;
  browser.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== browser.runtime.id || !sender.url ||
        !sender.url.startsWith(browser.runtime.getURL('')) ||
        !validImageRequest(message) || message.route !== 'synthetic-image' ||
        !('navigation' in message) || !isNavigationIdentity(message.navigation)) return;
    if (working) { respond({ error: 'Image bridge busy' }); return; }
    const navigation = message.navigation;
    working = true;
    void (async () => {
      if (!browser.storage.session) throw new Error('Session storage unavailable');
      const session = await readImageSession(browser.storage.session, navigation);
      const request = { route: 'synthetic-image' as const, jpeg: message.jpeg, previousHash: session.hash };
      let reply;
      if (import.meta.env.FIREFOX) {
        try { reply = await runImage(request); }
        catch (error) {
          if (!(error instanceof ImageWorkerUnavailable)) throw error;
          const { firefoxEventPageImageFallback } = await import('../media/firefox-fallback');
          reply = await firefoxEventPageImageFallback(request);
        }
      }
      else {
        if (!ensureDocument) throw new Error('Offscreen unavailable');
        await ensureDocument();
        reply = await browser.runtime.sendMessage({ ...request, route: 'offscreen-image' });
      }
      const metadata = projectImageMetadata(reply);
      if (!metadata.duplicate) await session.save(metadata.hash);
      return metadata;
    })().then(respond, () => respond({ error: 'Image processing unavailable' })).finally(() => { working = false; });
    return true;
  });
});
