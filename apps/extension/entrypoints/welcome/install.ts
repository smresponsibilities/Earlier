import { browser } from 'wxt/browser';
import { clearImportedHistory } from './state';

export function registerOnboarding() {
  let removeListener: (() => void) | undefined;
  const clear = () => {
    void clearImportedHistory().then(() => browser.runtime.sendMessage({route:'history-import-cleared'}))
      .catch(() => { /* No collection details are written to logs. */ });
  };
  function watch() {
    if (removeListener) return;
    const event = browser.history?.onVisitRemoved;
    if (!event) return;
    event.addListener(clear);
    removeListener = () => event.removeListener(clear);
  }
  browser.runtime.onInstalled.addListener(details => {
    if (details.reason === 'install') {
      void browser.tabs.create({ url: browser.runtime.getURL('/welcome.html') }).catch(() => { /* Welcome is still available directly. */ });
    }
  });
  browser.permissions.onAdded.addListener(permissions => {
    if (permissions.permissions?.includes('history')) watch();
  });
  browser.permissions.onRemoved.addListener(permissions => {
    if (!permissions.permissions?.includes('history')) return;
    try { removeListener?.(); } finally { removeListener = undefined; clear(); }
  });
  if (browser.history?.onVisitRemoved) watch();
  void browser.permissions.contains({ permissions: ['history'] }).then(allowed => {
    if (allowed) watch();
    else clear();
  }).catch(() => { /* Settings are also checked before any data is shown. */ });
}
