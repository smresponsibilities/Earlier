import { browser } from 'wxt/browser';
import { PolicyEngine, canonicalCaptureHost } from '@earlier/core';
import { decodeJpeg, imageDimensions } from '../../../../packages/media/src/image.ts';
import { dayKey } from '../rewind/model';
import { makeVaultClient } from '../../media/vault-client';
import { CaptureCoordinator, type CaptureSnapshot } from '../../media/capture-coordinator';
import { manualCaptureThrottle } from './throttle';
import { resolveActiveTab, type ActiveTab } from './active-tab';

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
type Frame = { image: Blob; digest: string };
type Fingerprint = ActiveTab & { digest: string };
const same = (a: ActiveTab, b: ActiveTab) => a.tabId === b.tabId && a.windowId === b.windowId && a.url === b.url;

export function mountManualCapture(target: HTMLElement) {
  const section = document.createElement('section');
  section.className = 'manual-save';
  section.setAttribute('aria-label','Manual screenshot');
  const code = document.createElement('p');
  code.className = 'capture-kicker';
  code.textContent = '01 / CAPTURE';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Save current tab';
  const privacy = document.createElement('p');
  privacy.textContent = 'Manual Save takes one screenshot of the visible tab and stores it on this device.';
  const status = document.createElement('p');
  status.setAttribute('role','status');
  const openSaved = document.createElement('a');
  openSaved.className = 'open-saved';
  openSaved.href = '../rewind.html';
  openSaved.target = '_blank';
  openSaved.rel = 'noopener';
  openSaved.textContent = 'Open in Overview →';
  openSaved.hidden = true;
  const preview = document.createElement('canvas');
  preview.width = 304; preview.height = 114; preview.hidden = true;
  preview.setAttribute('aria-label','Screenshot just saved locally');
  section.append(code,button,privacy,status,preview);
  target.append(section);

  let running = false, alive = true, epoch = 0, previewGeneration = 0;
  let targetScope: ActiveTab | null = null, lastSaved: Fingerprint | null = null;
  let pendingTabs: Set<number> | null = null, pendingWindows: Set<number> | null = null;
  const clearPreview = () => {
    previewGeneration++;
    preview.hidden = true;
    openSaved.hidden = true;
    preview.getContext('2d')?.clearRect(0,0,preview.width,preview.height);
  };
  const changed = () => { epoch++; lastSaved = null; clearPreview(); };
  const rememberEvent = (values: Set<number> | null, id: number) => {
    if (!values) return;
    if (values.size >= 64 && !values.has(id)) { changed(); return; }
    values.add(id);
  };
  const tabChanged = (id: number) => {
    if (targetScope?.tabId === id) changed();
    else if (!targetScope && running) rememberEvent(pendingTabs,id);
  };
  const updated = (id: number, info: {url?:string; status?:string; discarded?:boolean}) => {
    if (info.url !== undefined || info.status === 'loading' || info.discarded === true) tabChanged(id);
  };
  const activated = ({windowId}: {windowId:number}) => {
    if (targetScope?.windowId === windowId) changed();
    else if (!targetScope && running) rememberEvent(pendingWindows,windowId);
  };
  const replaced = (_added:number, removed:number) => tabChanged(removed);
  const storageChanged = (changes: Record<string, unknown>, area: string) => {
    if (area === 'local' && Object.hasOwn(changes,KEY)) changed();
  };
  browser.tabs.onUpdated.addListener(updated);
  browser.tabs.onActivated.addListener(activated);
  browser.tabs.onRemoved.addListener(tabChanged);
  browser.tabs.onReplaced?.addListener(replaced);
  browser.windows.onFocusChanged.addListener(changed);
  browser.storage.onChanged.addListener(storageChanged);
  window.addEventListener('blur',changed);
  document.addEventListener('visibilitychange',changed);
  window.addEventListener('pagehide', () => {
    alive = false; changed();
    browser.tabs.onUpdated.removeListener(updated);
    browser.tabs.onActivated.removeListener(activated);
    browser.tabs.onRemoved.removeListener(tabChanged);
    browser.tabs.onReplaced?.removeListener(replaced);
    browser.windows.onFocusChanged.removeListener(changed);
    browser.storage.onChanged.removeListener(storageChanged);
    window.removeEventListener('blur',changed);
    document.removeEventListener('visibilitychange',changed);
  }, {once:true});

  const showPreview = async (image: Blob, gen: number) => {
    const bitmap = await createImageBitmap(image);
    try {
      if (!alive || gen !== previewGeneration || !document.hasFocus()) return;
      const ctx = preview.getContext('2d');
      if (!ctx) return;
      const scale = Math.min(preview.width / bitmap.width,preview.height / bitmap.height);
      const w = bitmap.width * scale, h = bitmap.height * scale;
      ctx.clearRect(0,0,preview.width,preview.height);
      ctx.drawImage(bitmap,(preview.width-w)/2,(preview.height-h)/2,w,h);
      preview.hidden = false;
    } finally { bitmap.close(); }
  };

  button.addEventListener('click', event => {
    if (!event.isTrusted || !navigator.userActivation?.isActive || running || !alive) return;
    running = true;
    button.disabled = true;
    status.textContent = 'Checking the visible tab…';
    targetScope = null;
    pendingTabs = new Set(); pendingWindows = new Set();
    const clickedEpoch = epoch;
    let phase: Phase = 'tab';
    let rateLimited = false, eligibleSnapshot = false;
    let committed: { scope: ActiveTab; frame: Frame } | null = null;
    void (async () => {
      if (!navigator.locks || !browser.storage.session || typeof browser.tabs.captureVisibleTab !== 'function') return 'unsupported';
      const pinned = await resolveActiveTab(true);
      if (!pinned) return 'no-tab';
      if (!alive || epoch !== clickedEpoch || pendingTabs?.has(pinned.tabId) || pendingWindows?.has(pinned.windowId)) return 'invalidated';
      targetScope = pinned;
      pendingTabs = null; pendingWindows = null;
      if (lastSaved && !same(lastSaved,pinned)) { lastSaved = null; clearPreview(); }
      return navigator.locks.request(LOCK,{ifAvailable:true},async lock => {
        if (!lock) return 'busy';
        if (!alive || epoch !== clickedEpoch) return 'invalidated';
        let options: Settings = {};
        const snapshot = async (): Promise<CaptureSnapshot | null> => {
          const priorPhase = phase;
          phase = 'tab';
          if (!alive || epoch !== clickedEpoch) return null;
          const raw = (await browser.storage.local.get(KEY))[KEY];
          options = raw && typeof raw === 'object' ? raw as Settings : {};
          const tab = await resolveActiveTab(true);
          if (!tab || !same(tab,pinned) || !alive || epoch !== clickedEpoch) return null;
          phase = priorPhase;
          eligibleSnapshot = true;
          return {...tab,captureEnabled:true,foregroundGesture:true,focused:true,incognito:false,idleState:'active',
            consentGeneration:clickedEpoch,navigationGeneration:clickedEpoch,focusGeneration:clickedEpoch,now:Date.now()};
        };
        phase = 'storage';
        const client = makeVaultClient();
        phase = 'tab';
        try {
          return await new CaptureCoordinator<Frame>({
            now: () => performance.now(), snapshot,
            policy: () => new PolicyEngine({...(options.excludedDomains ? {block:options.excludedDomains} : {}),
              ...(options.pauseUntil === undefined ? {} : {pauseUntil:options.pauseUntil})}),
            acquire: async (windowId, format) => {
              phase = 'capture';
              const local = browser.storage.session;
              const last = (await local.get(LIMIT))[LIMIT];
              const now = Date.now();
              const throttle = manualCaptureThrottle(last, now);
              if (throttle.record) await local.set({[LIMIT]:now});
              if (!throttle.allowed) {
                rateLimited = true;
                throw new Error('Capture rate limited');
              }
              const latest = await snapshot();
              if (!latest || !new PolicyEngine({block:options.excludedDomains,pauseUntil:options.pauseUntil})
                .shouldCapture(latest)) throw new Error('Tab changed');
              const input = await browser.tabs.captureVisibleTab(windowId,format);
              phase = 'encode';
              return new Uint8Array(await decodeJpeg(input).arrayBuffer());
            },
            prepare: async input => {
              phase = 'encode';
              const owned = new Uint8Array(input);
              let digest: string;
              try {
                digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',owned)),
                  b => b.toString(16).padStart(2,'0')).join('');
                if (lastSaved && same(lastSaved,pinned) && lastSaved.digest === digest) return null;
                const bitmap = await createImageBitmap(new Blob([owned],{type:'image/jpeg'}));
                try {
                  const {width,height} = imageDimensions(bitmap.width,bitmap.height);
                  const canvas = new OffscreenCanvas(width,height);
                  const ctx = canvas.getContext('2d');
                  if (!ctx) throw new Error('No canvas');
                  ctx.drawImage(bitmap,0,0,width,height);
                  const image = await canvas.convertToBlob({type:'image/webp',quality:0.72});
                  if (image.type !== 'image/webp' || !image.size) throw new Error('Unsupported screenshot format');
                  return {image,digest};
                } finally { bitmap.close(); }
              } finally { owned.fill(0); }
            },
            commit: async (frame, authorize) => {
              phase = 'storage';
              const ts = Date.now(), id = crypto.randomUUID();
              const origin = new URL(pinned.url);
              await client.guardedPut({id,segment:id,day:dayKey(ts),ts,manualBurst:true,
                domain:canonicalCaptureHost(origin),url:origin.origin+'/'},await frame.image.arrayBuffer(),authorize);
              committed = {scope:pinned,frame};
              return true;
            },
          }).capture();
        } finally { client.close(); }
      });
    })().then(result => {
      if (result === 'stored') {
        status.textContent = 'Screenshot saved in this browser.';
        status.after(openSaved);
        openSaved.hidden = false;
        if (committed && alive && clickedEpoch === epoch) {
          lastSaved = {...committed.scope,digest:committed.frame.digest};
          void showPreview(committed.frame.image,previewGeneration).catch(() => {});
        }
      } else if (rateLimited || result === 'rate-limited') status.textContent = 'Wait a moment before saving another screenshot.';
      else if (result === 'unsupported') status.textContent = 'This browser does not support the controls required for manual screenshots.';
      else if (result === 'no-tab' || (result === 'blocked' && !eligibleSnapshot)) {
        status.textContent = 'No eligible tab was found. Keep a normal web page focused and reopen Earlier from the toolbar.';
      } else if (result === 'blocked') status.textContent = 'Screenshot was not saved. Reopen on a permitted tab and try again.';
      else if (result === 'invalidated') status.textContent = 'The tab or capture permission changed. Reopen Earlier and try again.';
      else if (result === 'busy') status.textContent = 'Earlier could not start this save. Reopen it and try again.';
      else if (result === 'duplicate') status.textContent = 'Already saved. This view hasn’t changed.';
      else status.textContent = failureMessage[phase];
    }, () => { status.textContent = failureMessage[phase]; }).finally(() => {
      committed = null; pendingTabs = null; pendingWindows = null;
      running = false; button.disabled = false;
    });
  });
}
