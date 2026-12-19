import { browser } from 'wxt/browser';
import { PolicyEngine } from '@earlier/core';
import { makeVaultClient } from '../../media/vault-client';
import { CaptureCoordinator, type CaptureSnapshot } from '../../media/capture-coordinator';

const KEY = 'earlier-privacy-v1';
const LIMIT = 'earlier-manual-capture-last';
const LOCK = 'earlier-manual-capture';
type Phase = 'tab' | 'capture' | 'encode' | 'storage';
const failureMessage: Record<Phase,string> = {
  tab: 'Could not check whether this tab can be saved. Reopen Earlier on the tab and try again.',
  capture: 'The browser did not return a screenshot. Reopen Earlier from the toolbar and try again.',
  encode: 'Earlier could not prepare the screenshot. Nothing was saved.',
  storage: 'Earlier could not save the screenshot to local storage.',
};
type Settings = { pauseUntil?: number; excludedDomains?: string[] };

export function mountManualCapture(target: HTMLElement) {
  const section = document.createElement('section');
  section.className = 'manual-save';
  const heading = document.createElement('h2');
  heading.textContent = 'Save a screenshot locally';
  const privacy = document.createElement('p');
  privacy.textContent = 'Saves the visible page to this browser, including any visible personal content. Nothing is captured automatically. Do not save sensitive pages.';
  const label = document.createElement('label');
  const checked = document.createElement('input');
  checked.type = 'checkbox';
  label.append(checked, ' Allow one screenshot of this tab');
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Save current tab';
  button.disabled = true;
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  section.append(heading, privacy, label, button, status);
  target.append(section);

  let running = false, alive = true, epoch = 0;
  const changed = () => { epoch++; };
  const storageChanged = (changes: Record<string, unknown>, area: string) => {
    if (area === 'local' && Object.hasOwn(changes, KEY)) changed();
  };
  browser.tabs.onUpdated.addListener(changed);
  browser.tabs.onActivated.addListener(changed);
  browser.tabs.onRemoved.addListener(changed);
  browser.windows.onFocusChanged.addListener(changed);
  browser.storage.onChanged.addListener(storageChanged);
  window.addEventListener('blur', changed);
  document.addEventListener('visibilitychange', changed);
  window.addEventListener('pagehide', () => {
    alive = false; changed();
    window.removeEventListener('blur', changed);
    document.removeEventListener('visibilitychange', changed);
    browser.tabs.onUpdated.removeListener(changed);
    browser.tabs.onActivated.removeListener(changed);
    browser.tabs.onRemoved.removeListener(changed);
    browser.windows.onFocusChanged.removeListener(changed);
    browser.storage.onChanged.removeListener(storageChanged);
  }, { once: true });

  const popupFocused = () => document.visibilityState === 'visible' && document.hasFocus();
  const focused = async () => {
    const win = await browser.windows.getCurrent();
    if (win.type !== 'normal' || win.incognito !== false || win.id === undefined || win.state === 'minimized') return null;
    const actionPopup = browser.extension?.getViews?.({type:'popup'}).some(view => view === window) === true;
    if (actionPopup && !popupFocused()) return null;
    if (!win.focused) {
      // A browser-owned action popup can own focus instead of its underlying normal window.
      // Never apply this exception to a tab that merely navigated to the popup's URL.
      if (!actionPopup || !win.state) return null;
      const last = await browser.windows.getLastFocused({windowTypes:['normal']});
      if (last.id !== win.id || last.type !== 'normal' || last.incognito !== false ||
          !last.state || last.state === 'minimized' || !popupFocused()) return null;
    }
    const [tab] = await browser.tabs.query({active:true,windowId:win.id});
    if (actionPopup && !popupFocused()) return null;
    if (!tab?.url || tab.status !== 'complete' || tab.incognito !== false || tab.id === undefined || tab.windowId !== win.id) return null;
    const url = new URL(tab.url);
    if (url.search || url.hash) return null;
    return {url:tab.url, tabId:tab.id, windowId:win.id};
  };
  const initial = focused().catch(() => null);
  checked.addEventListener('change', () => { changed(); button.disabled = !checked.checked || running; });

  button.addEventListener('click', event => {
    if (!event.isTrusted || !checked.checked || running || !alive) return;
    if (!navigator.userActivation) {
      status.textContent = 'This browser does not support the controls required for manual screenshots.';
      return;
    }
    if (!navigator.userActivation.isActive) return;
    running = true;
    checked.disabled = true;
    button.disabled = true;
    const clickedEpoch = epoch;
    let phase: Phase = 'tab';
    let rateLimited = false;
    let eligibleSnapshot = false;
    void (async () => {
      if (!navigator.locks || !browser.storage.session || typeof browser.tabs.captureVisibleTab !== 'function') return 'unsupported';
      return navigator.locks.request(LOCK, { ifAvailable:true }, async lock => {
        if (!lock || !alive || epoch !== clickedEpoch) return 'busy';
        const pinned = await initial;
        if (!pinned) return 'no-tab';
        let options: Settings = {};
        const snapshot = async (): Promise<CaptureSnapshot | null> => {
          const priorPhase = phase;
          phase = 'tab';
          if (!alive || !checked.checked || epoch !== clickedEpoch) return null;
          const raw = (await browser.storage.local.get(KEY))[KEY];
          options = raw && typeof raw === 'object' ? raw as Settings : {};
          const tab = await focused();
          if (!tab || !alive || epoch !== clickedEpoch || tab.tabId !== pinned.tabId ||
              tab.windowId !== pinned.windowId || tab.url !== pinned.url) return null;
          phase = priorPhase;
          eligibleSnapshot = true;
          return {...tab,captureEnabled:true,foregroundGesture:true,focused:true,incognito:false,idleState:'active',
            consentGeneration:clickedEpoch,navigationGeneration:clickedEpoch,focusGeneration:clickedEpoch,now:Date.now()};
        };
        phase = 'storage';
        const client = makeVaultClient();
        phase = 'tab';
        try {
          const coordinator = new CaptureCoordinator({
            now: () => performance.now(),
            snapshot,
            policy: () => new PolicyEngine({...(options.excludedDomains ? {block:options.excludedDomains} : {}),
              ...(options.pauseUntil === undefined ? {} : {pauseUntil:options.pauseUntil})}),
            acquire: async (windowId, format) => {
              phase = 'capture';
              const local = browser.storage.session;
              const now = Date.now();
              const last = (await local.get(LIMIT))[LIMIT];
              if (typeof last === 'number' && now - last < 1500) {
                rateLimited = true;
                throw new Error('Capture rate limited');
              }
              await local.set({[LIMIT]:now});
              if (!await snapshot()) throw new Error('Tab changed');
              const data = await browser.tabs.captureVisibleTab(windowId,format);
              phase = 'encode';
              const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(data);
              if (!match?.[1] || match[1].length > 24 * 1024 * 1024) throw new Error('Invalid image response');
              return Uint8Array.from(atob(match[1]), ch => ch.charCodeAt(0));
            },
            prepare: async (input) => {
              phase = 'encode';
              const bitmap = await createImageBitmap(new Blob([new Uint8Array(input)],{type:'image/jpeg'}));
              try {
                const scale = Math.min(1,1280/Math.max(bitmap.width,bitmap.height));
                const canvas = new OffscreenCanvas(Math.max(1,Math.round(bitmap.width*scale)),Math.max(1,Math.round(bitmap.height*scale)));
                const ctx = canvas.getContext('2d');
                if (!ctx) return null;
                ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
                const webp = await canvas.convertToBlob({type:'image/webp',quality:0.72});
                return webp.type === 'image/webp' ? webp : null;
              } finally { bitmap.close(); }
            },
            commit: async (webp, authorize) => {
              phase = 'storage';
              const ts = Date.now();
              const id = crypto.randomUUID();
              const origin = new URL(pinned.url);
              await client.guardedPut({id, segment:id, day:new Date(ts).toISOString().slice(0,10),
                ts,domain:origin.hostname,url:origin.origin+'/'},await webp.arrayBuffer(),authorize);
              return true;
            },
          });
          return await coordinator.capture();
        } finally { client.close(); }
      });
    })().then(result => {
      if (result === 'stored') status.textContent = 'Screenshot saved in this browser.';
      else if (rateLimited || result === 'rate-limited') status.textContent = 'Wait a moment before saving another screenshot.';
      else if (result === 'unsupported') status.textContent = 'This browser does not support the controls required for manual screenshots.';
      else if (result === 'no-tab' || (result === 'blocked' && !eligibleSnapshot)) {
        status.textContent = 'No eligible tab was found. Keep a normal web page focused and reopen Earlier from the toolbar.';
      } else if (result === 'blocked') status.textContent = 'Screenshot was not saved. Reopen on a permitted tab and try again.';
      else if (result === 'invalidated') status.textContent = 'The tab or capture permission changed. Reopen Earlier and try again.';
      else if (result === 'busy') status.textContent = 'Earlier could not start this save. Reopen it and try again.';
      else if (result === 'duplicate') status.textContent = failureMessage.encode;
      else status.textContent = failureMessage[phase];
    }, () => { status.textContent = failureMessage[phase]; }).finally(() => {
      checked.checked = false;
      checked.disabled = false;
      running = false;
      button.disabled = true;
    });
  });
}
