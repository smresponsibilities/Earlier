import { browser } from 'wxt/browser';
import { loadOnboarding, saveOnboarding } from './state';

export function registerOnboarding() {
  let watching = false;
  const clear = () => {
    void loadOnboarding().then(record => {
      if (record?.history.length) return saveOnboarding({ ...record, history: [] });
      return undefined;
    }).catch(() => { /* No raw history is logged in the background. */ });
  };
  function watch() {
    if (watching) return;
    browser.history.onVisitRemoved.addListener(clear);
    watching = true;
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
    if (watching) browser.history.onVisitRemoved.removeListener(clear);
    watching = false;
    clear();
  });
  if (browser.history?.onVisitRemoved) watch();
  void browser.permissions.contains({ permissions: ['history'] }).then(allowed => {
    if (allowed) watch();
    else clear();
  }).catch(() => { /* Settings are also checked before any data is shown. */ });
}
