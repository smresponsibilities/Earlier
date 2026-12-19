import { validImageRequest } from '../../media/protocol';
import { isPackageSender } from '../../media/sender';
import { browser } from 'wxt/browser';
import { runImage } from '../../media/worker-client';
import { registerForegroundOffscreen } from '../../media/foreground-offscreen';
registerForegroundOffscreen();
browser.runtime.onMessage.addListener((message, sender, respond) => {
  if (!isPackageSender(sender, browser.runtime.id, browser.runtime.getURL(''), 'background') ||
      !validImageRequest(message) || message.route !== 'offscreen-image') return;
  void runImage(message).then(respond, () => respond({ error: 'Image processing unavailable' }));
  return true;
});

