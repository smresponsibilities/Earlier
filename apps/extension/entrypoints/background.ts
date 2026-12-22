import { defineBackground } from 'wxt/utils/define-background';
import { browser } from 'wxt/browser';
import { registerOnboarding } from './welcome/install';
import { singleFlightOffscreen } from '../media/chromium-offscreen';
import { projectImageMetadata, validManualImageRequest, validSyntheticRequest } from '../media/protocol';
import { readImageSession } from '../media/session';
import { isPackageSender } from '../media/sender';
import { ImageWorkerUnavailable, runImageWithBuffer } from '../media/worker-client';
import type { TransferImage } from '../media/storage-seam';
import { registerForegroundCapture } from '../media/foreground-background';

export default defineBackground(() => {
  registerOnboarding();
  // Only package pages may invoke a synthetic check. No passive capture listeners.
  const chromeApi = (globalThis as unknown as { chrome?: { offscreen?: Parameters<typeof singleFlightOffscreen>[1]; runtime: Parameters<typeof singleFlightOffscreen>[0] } }).chrome;
  const createDocument = !import.meta.env.FIREFOX && chromeApi?.offscreen ?
    singleFlightOffscreen(chromeApi.runtime, chromeApi.offscreen) : undefined;
  let working = false;
  let completed:Promise<void>|undefined;
  let changing:Promise<void>|undefined;
  async function transition(media: boolean) {
    if (changing) await changing;
    if (completed) await completed;
    if (changing) return transition(media);
    changing=(async()=>{
      if (media) await createDocument?.(true);
      else if (chromeApi?.offscreen?.closeDocument) await chromeApi.offscreen.closeDocument().catch(()=>{});
    })().finally(()=>{changing=undefined;});
    await changing;
  }
  if (!import.meta.env.FIREFOX && createDocument) registerForegroundCapture(
    ()=>transition(true), ()=>transition(false),
  );
  browser.runtime.onMessage.addListener((message, sender, respond) => {
    const packagePage = isPackageSender(sender, browser.runtime.id, browser.runtime.getURL(''), 'page');
    const synthetic = packagePage && validSyntheticRequest(message);
    const manual = packagePage && validManualImageRequest(message);
    if (!synthetic && !manual) return;
    if (working || changing) { respond({ error: 'Image bridge busy' }); return; }
    const navigation = message.navigation;
    const dedup = !manual || message.dedup !== false;
    working = true;
    completed = (async () => {
      if (!browser.storage.session) throw new Error('Session storage unavailable');
      // One pipeline for synthetic checks and real manual saves: the last
      // dHash is keyed in session storage by navigation identity, so closing
      // and reopening the popup still skips visually identical screens.
      const session = await readImageSession(browser.storage.session, navigation);
      const request = { route: 'synthetic-image' as const, jpeg: message.jpeg, previousHash: dedup ? session.hash : undefined };
      let reply: TransferImage;
      if (import.meta.env.FIREFOX) {
        try { reply = await runImageWithBuffer(request); }
        catch (error) {
          if (!(error instanceof ImageWorkerUnavailable)) throw error;
          const { firefoxEventPageImageFallback } = await import('../media/firefox-fallback');
          reply = await firefoxEventPageImageFallback(request);
        }
      }
      else {
        if (!createDocument) throw new Error('Offscreen unavailable');
        await createDocument();
        reply = await browser.runtime.sendMessage({ ...request, route: 'offscreen-image' }) as TransferImage;
      }
      const metadata = projectImageMetadata(reply);
      if (!metadata.duplicate) await session.save(metadata.hash);
      if (!manual) return metadata;
      if (metadata.duplicate) return { metadata };
      const buffer = 'buffer' in reply ? reply.buffer : undefined;
      if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== metadata.bytes) throw new Error('Image processing unavailable');
      return { metadata, buffer };
    })().then(respond, () => respond({ error: 'Image processing unavailable' })).finally(() => { working = false; completed=undefined; });
    return true;
  });
});
