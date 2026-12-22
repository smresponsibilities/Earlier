import { toImageReplyWire, validImageRequest } from '../../media/protocol';
import { isPackageSender } from '../../media/sender';
import { browser } from 'wxt/browser';
import { runImageWithBuffer } from '../../media/worker-client';
import { registerForegroundOffscreen } from '../../media/foreground-offscreen';
registerForegroundOffscreen();
browser.runtime.onMessage.addListener((message, sender, respond) => {
  if (!isPackageSender(sender, browser.runtime.id, browser.runtime.getURL(''), 'background') ||
      !validImageRequest(message) || message.route !== 'offscreen-image') return;
  // The encoded WebP must reach the background as base64: Chromium
  // JSON-serializes ArrayBuffer into {} across runtime.sendMessage.
  void runImageWithBuffer(message).then(
    reply => respond(toImageReplyWire(reply)),
    () => respond({ error: 'Image processing unavailable' }));
  return true;
});

