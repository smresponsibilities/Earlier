import { browser } from 'wxt/browser';
import { PolicyEngine, canonicalCaptureHost } from '@earlier/core';
import { dayKey } from '../rewind/model';
import { safeTitle } from '../../media/session';
import { makeVaultClient } from '../../media/vault-client';
import { CaptureCoordinator, type CaptureSnapshot } from '../../media/capture-coordinator';
import { encodeBase64, projectManualImageReply } from '../../media/protocol';
import { pageContextScript, parsePageContextResult, type PageContext } from '../../media/page-context';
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
type Settings = { pauseUntil?: number; excludedDomains?: string[]; pageTextIndexing?: boolean };
type Frame = { image: Blob; digest: string; context?: PageContext };

export function mountManualCapture(target: HTMLElement) {
  const section = document.createElement('section');
  section.className = 'manual-save';
  section.setAttribute('aria-label','Manual screenshot');
  const code = document.createElement('p');
  code.className = 'capture-kicker';
  code.textContent = '01 / CAPTURE';
  const button = document.createElement('button');
  button.type = 'button';
  // Explicit classes keep the primary save button and the hidden "Save
  // anyway" action distinct for assistive tech and test selectors alike.
  button.className = 'save-current';
  button.textContent = 'Save current tab';
  const privacy = document.createElement('p');
  privacy.textContent = 'Manual Save takes one screenshot of the visible tab and stores it on this device.';
  const status = document.createElement('p');
  status.setAttribute('role','status');
  const saveAnyway = document.createElement('button');
  saveAnyway.type = 'button';
  saveAnyway.className = 'save-anyway';
  saveAnyway.textContent = 'Save anyway';
  saveAnyway.hidden = true;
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
  section.append(code,button,privacy,status,saveAnyway,preview);
  target.append(section);

  let running = false, alive = true, epoch = 0, previewGeneration = 0;
  let targetScope: ActiveTab | null = null;
  let pendingTabs: Set<number> | null = null, pendingWindows: Set<number> | null = null;
  const clearPreview = () => {
    previewGeneration++;
    preview.hidden = true;
    openSaved.hidden = true;
    saveAnyway.hidden = true;
    preview.getContext('2d')?.clearRect(0,0,preview.width,preview.height);
  };
  const changed = () => { epoch++; clearPreview(); };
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

  async function runCapture(force: boolean) {
    if (running || !alive) return;
    running = true;
    saveAnyway.hidden = true;
    button.disabled = true;
    status.textContent = 'Checking the visible tab…';
    targetScope = null;
    pendingTabs = new Set(); pendingWindows = new Set();
    const clickedEpoch = epoch;
    let phase: Phase = 'tab';
    let rateLimited = false, eligibleSnapshot = false;
    let extractedContext: PageContext | undefined;
    let committed: { scope: ActiveTab; frame: Frame } | null = null;
    void (async () => {
      if (!navigator.locks || !browser.storage.session || typeof browser.tabs.captureVisibleTab !== 'function') return 'unsupported';
      const pinned = await resolveActiveTab(true);
      if (!pinned) return 'no-tab';
      if (!alive || epoch !== clickedEpoch || pendingTabs?.has(pinned.tabId) || pendingWindows?.has(pinned.windowId)) return 'invalidated';
      targetScope = pinned;
      pendingTabs = null; pendingWindows = null;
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
          if (!tab || tab.tabId !== pinned.tabId || tab.windowId !== pinned.windowId || tab.url !== pinned.url ||
              !alive || epoch !== clickedEpoch) return null;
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
              // Opt-in page context (T-33): the extractor only runs after the
              // policy accepted this tab, and activeTab covers the injection.
              let context: PageContext | undefined;
              if (options.pageTextIndexing === true) {
                try {
                  const [injection] = await browser.scripting.executeScript({
                    target: { tabId: pinned.tabId },
                    func: pageContextScript,
                  }).catch(() => []);
                  context = parsePageContextResult(injection?.result);
                } catch { context = undefined; }
              }
              extractedContext = context;
              const input = await browser.tabs.captureVisibleTab(windowId,format);
              phase = 'encode';
              const marker = 'data:image/jpeg;base64,';
              if (typeof input !== 'string' || !input.startsWith(marker)) throw new Error('Unexpected capture encoding');
              return Uint8Array.from(atob(input.slice(marker.length)), c => c.charCodeAt(0));
            },
            prepare: async jpeg => {
              phase = 'encode';
              // No popup-side encoder or digest: the shared background pipeline
              // dedups by dHash keyed to this navigation identity in session
              // storage and returns the encoded WebP.
              const reply = await browser.runtime.sendMessage({
                route: 'manual-image',
                jpeg: 'data:image/jpeg;base64,' + encodeBase64(jpeg),
                navigation: {tabId: pinned.tabId, openerTabId: null,
                  navigationId: 'w' + String(pinned.windowId), url: pinned.url},
                dedup: !force,
              });
              const projected = projectManualImageReply(reply);
              if (projected.metadata.duplicate) return null;
              if (!projected.buffer) throw new Error('Unsupported screenshot format');
              return {image: new Blob([projected.buffer],{type:'image/webp'}), digest: projected.metadata.hash, context: extractedContext};
            },
            commit: async (frame, authorize) => {
              phase = 'storage';
              const ts = Date.now(), id = crypto.randomUUID();
              const origin = new URL(pinned.url);
              const [tab, zoom] = await Promise.all([
                browser.tabs.get(pinned.tabId).catch(() => undefined),
                browser.tabs.getZoom(pinned.tabId).catch(() => undefined),
              ]);
              const title = safeTitle(tab?.title, pinned.url);
              await client.guardedPut({id,segment:id,day:dayKey(ts),ts,manualBurst:true,
                domain:canonicalCaptureHost(origin),url:origin.origin+'/',
                dpr: window.devicePixelRatio,
                zoomFactor: typeof zoom === 'number' && Number.isFinite(zoom) && zoom > 0 ? zoom : 1,
                ...(title ? {title} : {}),
                ...(frame.context?.headings?.length ? {headings: frame.context.headings} : {}),
                ...(frame.context?.text ? {visibleText: frame.context.text} : {}),
                ...(frame.context ? {scrollRatio: frame.context.scrollRatio} : {})},await frame.image.arrayBuffer(),authorize);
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
          void showPreview(committed.frame.image,previewGeneration).catch(() => {});
        }
      } else if (rateLimited || result === 'rate-limited') status.textContent = 'Wait a moment before saving another screenshot.';
      else if (result === 'unsupported') status.textContent = 'This browser does not support the controls required for manual screenshots.';
      else if (result === 'no-tab' || (result === 'blocked' && !eligibleSnapshot)) {
        status.textContent = 'No eligible tab was found. Keep a normal web page focused and reopen Earlier from the toolbar.';
      } else if (result === 'blocked') status.textContent = 'Screenshot was not saved. Reopen on a permitted tab and try again.';
      else if (result === 'invalidated') status.textContent = 'The tab or capture permission changed. Reopen Earlier and try again.';
      else if (result === 'busy') status.textContent = 'Earlier could not start this save. Reopen it and try again.';
      else if (result === 'duplicate') {
        status.textContent = 'Already saved. This view hasn’t changed.';
        // An explicit second action may store the duplicate frame on purpose.
        saveAnyway.hidden = false;
      }
      else status.textContent = failureMessage[phase];
    }, () => { status.textContent = failureMessage[phase]; }).finally(() => {
      committed = null; pendingTabs = null; pendingWindows = null;
      running = false; button.disabled = false;
    });
  }
  button.addEventListener('click', event => {
    if (!event.isTrusted || !navigator.userActivation?.isActive) return;
    void runCapture(false);
  });
  saveAnyway.addEventListener('click', event => {
    if (!event.isTrusted || !navigator.userActivation?.isActive) return;
    void runCapture(true);
  });
}
