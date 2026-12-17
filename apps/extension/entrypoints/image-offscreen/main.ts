import { validImageRequest } from '../../media/protocol';
import { browser } from 'wxt/browser';
import { runImage } from '../../media/worker-client';
browser.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== browser.runtime.id || sender.tab ||
      (sender.url !== undefined && !sender.url.startsWith(browser.runtime.getURL(''))) || !validImageRequest(message) || message.route !== 'offscreen-image') return;
  void runImage(message).then(respond, () => respond({ error: 'Image processing unavailable' }));
  return true;
});

