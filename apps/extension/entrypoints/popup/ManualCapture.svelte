<script lang="ts">
  import { onDestroy } from 'svelte';
  import { browser } from 'wxt/browser';
  // Direct module imports keep the chaptering/search graph out of the popup bundle.
  import { PolicyEngine, canonicalCaptureHost } from '../../../../packages/core/src/policy';
  import { t } from '../../../../packages/ui/src/i18n';
  import { dayKey } from '../../media/day-key';
  import { manualCaptureThrottle } from './throttle';
  import { resolveActiveTab, type ActiveTab } from './active-tab';
  // Capture-path-only modules load with the first Save action (user gesture):
  // the vault client, the shared coordinator/protocol pipeline and the opt-in
  // page-context script are not needed to render the popup.
  import type { CaptureSnapshot } from '../../media/capture-coordinator';
  import type { PageContext } from '../../media/page-context';

  const KEY = 'earlier-privacy-v1';
  const LIMIT = 'earlier-manual-capture-last';
  const LOCK = 'earlier-manual-capture';
  type Phase = 'tab' | 'capture' | 'encode' | 'storage';
  type Settings = { pauseUntil?: number; excludedDomains?: string[]; pageTextIndexing?: boolean; segmentSummaries?: boolean };
  type Frame = { image: Blob; digest: string; context?: PageContext };
  const failureMessage = (): Record<Phase, string> => ({
    tab: t('popup_fail_tab'),
    capture: t('popup_fail_capture'),
    encode: t('popup_fail_encode'),
    storage: t('popup_fail_storage'),
  });

  let running = $state(false);
  let status = $state('');
  let saveAnywayVisible = $state(false);
  let openSavedVisible = $state(false);
  let previewVisible = $state(false);
  let canvas: HTMLCanvasElement | undefined = $state();

  let alive = true, epoch = 0, previewGeneration = 0;
  let targetScope: ActiveTab | null = null;
  let pendingTabs: Set<number> | null = null, pendingWindows: Set<number> | null = null;
  let committed: { scope: ActiveTab; frame: Frame } | null = null;
  const clearPreview = () => {
    previewGeneration++;
    previewVisible = false;
    openSavedVisible = false;
    saveAnywayVisible = false;
    canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
  };
  const changed = () => { epoch++; clearPreview(); };
  const rememberEvent = (values: Set<number> | null, id: number) => {
    if (!values) return;
    if (values.size >= 64 && !values.has(id)) { changed(); return; }
    values.add(id);
  };
  const tabChanged = (id: number) => {
    if (targetScope?.tabId === id) changed();
    else if (!targetScope && running) rememberEvent(pendingTabs, id);
  };
  const updated = (id: number, info: {url?:string; status?:string; discarded?:boolean}) => {
    if (info.url !== undefined || info.status === 'loading' || info.discarded === true) tabChanged(id);
  };
  const activated = ({windowId}: {windowId:number}) => {
    if (targetScope?.windowId === windowId) changed();
    else if (!targetScope && running) rememberEvent(pendingWindows, windowId);
  };
  const replaced = (_added:number, removed:number) => tabChanged(removed);
  const storageChanged = (changes: Record<string, unknown>, area: string) => {
    if (area === 'local' && Object.hasOwn(changes, KEY)) changed();
  };

  $effect(() => {
    browser.tabs.onUpdated.addListener(updated);
    browser.tabs.onActivated.addListener(activated);
    browser.tabs.onRemoved.addListener(tabChanged);
    browser.tabs.onReplaced?.addListener(replaced);
    browser.windows.onFocusChanged.addListener(changed);
    browser.storage.onChanged.addListener(storageChanged);
    window.addEventListener('blur', changed);
    document.addEventListener('visibilitychange', changed);
    const pagehide = () => { alive = false; changed(); };
    window.addEventListener('pagehide', pagehide, { once: true });
    return () => {
      browser.tabs.onUpdated.removeListener(updated);
      browser.tabs.onActivated.removeListener(activated);
      browser.tabs.onRemoved.removeListener(tabChanged);
      browser.tabs.onReplaced?.removeListener(replaced);
      browser.windows.onFocusChanged.removeListener(changed);
      browser.storage.onChanged.removeListener(storageChanged);
      window.removeEventListener('blur', changed);
      document.removeEventListener('visibilitychange', changed);
      window.removeEventListener('pagehide', pagehide);
    };
  });
  onDestroy(() => { alive = false; changed(); });

  const showPreview = async (image: Blob, gen: number) => {
    const bitmap = await createImageBitmap(image);
    try {
      if (!alive || gen !== previewGeneration || !document.hasFocus() || !canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const scale = Math.min(canvas.width / bitmap.width, canvas.height / bitmap.height);
      const w = bitmap.width * scale, h = bitmap.height * scale;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
      previewVisible = true;
    } finally { bitmap.close(); }
  };
  async function runCapture(force: boolean) {
    if (running || !alive) return;
    running = true;
    saveAnywayVisible = false;
    status = t('popup_checking_visible');
    targetScope = null;
    pendingTabs = new Set(); pendingWindows = new Set();
    const clickedEpoch = epoch;
    let phase: Phase = 'tab';
    let rateLimited = false, eligibleSnapshot = false;
    let extractedContext: PageContext | undefined;
    void (async () => {
      if (!navigator.locks || !browser.storage.session || typeof browser.tabs.captureVisibleTab !== 'function') return 'unsupported';
      const [{ CaptureCoordinator }, { encodeBase64, projectManualImageReply }, { makeVaultClient }, { safeTitle }] = await Promise.all([
        import('../../media/capture-coordinator'),
        import('../../media/protocol'),
        import('../../media/vault-client'),
        import('../../media/session'),
      ]);
      const pinned = await resolveActiveTab(true);
      if (!pinned) return 'no-tab';
      if (!alive || epoch !== clickedEpoch || pendingTabs?.has(pinned.tabId) || pendingWindows?.has(pinned.windowId)) return 'invalidated';
      targetScope = pinned;
      pendingTabs = null; pendingWindows = null;
      return navigator.locks.request(LOCK, { ifAvailable: true }, async lock => {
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
          return {...tab, captureEnabled: true, foregroundGesture: true, focused: true, incognito: false, idleState: 'active',
            consentGeneration: clickedEpoch, navigationGeneration: clickedEpoch, focusGeneration: clickedEpoch, now: Date.now()};
        };
        phase = 'storage';
        const client = makeVaultClient();
        phase = 'tab';
        try {
          return await new CaptureCoordinator<Frame>({
            now: () => performance.now(), snapshot,
            policy: () => new PolicyEngine({...(options.excludedDomains ? {block: options.excludedDomains} : {}),
              ...(options.pauseUntil === undefined ? {} : {pauseUntil: options.pauseUntil})}),
            acquire: async (windowId, format) => {
              phase = 'capture';
              const local = browser.storage.session;
              const last = (await local.get(LIMIT))[LIMIT];
              const now = Date.now();
              const throttle = manualCaptureThrottle(last, now);
              if (throttle.record) await local.set({[LIMIT]: now});
              if (!throttle.allowed) {
                rateLimited = true;
                throw new Error('Capture rate limited');
              }
              const latest = await snapshot();
              if (!latest || !new PolicyEngine({block: options.excludedDomains, pauseUntil: options.pauseUntil})
                .shouldCapture(latest)) throw new Error('Tab changed');
              // Opt-in page context (T-33): the extractor only runs after the
              // policy accepted this tab, and activeTab covers the injection.
              let context: PageContext | undefined;
              if (options.pageTextIndexing === true) {
                try {
                  const { pageContextScript, parsePageContextResult } = await import('../../media/page-context');
                  const [injection] = await browser.scripting.executeScript({
                    target: { tabId: pinned.tabId },
                    func: pageContextScript,
                  }).catch(() => []);
                  context = parsePageContextResult(injection?.result);
                } catch { context = undefined; }
              }
              extractedContext = context;
              const input = await browser.tabs.captureVisibleTab(windowId, format);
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
              return {image: new Blob([projected.buffer], {type: 'image/webp'}), digest: projected.metadata.hash, context: extractedContext};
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
              await client.guardedPut({id, segment: id, day: dayKey(ts), ts, manualBurst: true,
                domain: canonicalCaptureHost(origin), url: origin.origin + '/',
                dpr: window.devicePixelRatio,
                zoomFactor: typeof zoom === 'number' && Number.isFinite(zoom) && zoom > 0 ? zoom : 1,
                ...(title ? {title} : {}),
                ...(frame.context?.headings?.length ? {headings: frame.context.headings} : {}),
                ...(frame.context?.text ? {visibleText: frame.context.text} : {}),
                ...(frame.context ? {scrollRatio: frame.context.scrollRatio} : {})}, await frame.image.arrayBuffer(), authorize);
              committed = {scope: pinned, frame};
              return true;
            },
          }).capture();
        } finally { client.close(); }
      });
    })().then(result => {
      if (result === 'stored') {
        status = t('popup_saved');
        openSavedVisible = true;
        if (committed && alive && clickedEpoch === epoch) {
          const pending = committed;
          void showPreview(pending.frame.image, previewGeneration).catch(() => {});
        }
      }
      else if (rateLimited || result === 'rate-limited') status = t('popup_rate_limited');
      else if (result === 'unsupported') status = t('popup_unsupported');
      else if (result === 'no-tab' || (result === 'blocked' && !eligibleSnapshot)) status = t('popup_no_tab');
      else if (result === 'blocked') status = t('popup_blocked');
      else if (result === 'invalidated') status = t('popup_invalidated');
      else if (result === 'busy') status = t('popup_busy');
      else if (result === 'duplicate') {
        status = t('popup_duplicate');
        // An explicit second action may store the duplicate frame on purpose.
        saveAnywayVisible = true;
      }
      else status = failureMessage()[phase];
    }, () => { status = failureMessage()[phase]; }).finally(() => {
      committed = null; pendingTabs = null; pendingWindows = null;
      running = false;
    });
  }
</script>

<section class="manual-save" aria-label={t('popup_manual_aria')}>
  <p class="capture-kicker">{t('popup_capture_kicker')}</p>
  <button type="button" class="save-current" disabled={running}
    onclick={event => { if (!event.isTrusted || !navigator.userActivation?.isActive) return; void runCapture(false); }}>
    {t('popup_save_current')}</button>
  <p>{t('popup_manual_desc')}</p>
  <p role="status">{status}</p>
  <a class="open-saved" href="../rewind.html" target="_blank" rel="noopener" hidden={!openSavedVisible}>{t('popup_open_saved')}</a>
  <button type="button" class="save-anyway" hidden={!saveAnywayVisible} disabled={running}
    onclick={event => { if (!event.isTrusted || !navigator.userActivation?.isActive) return; void runCapture(true); }}>
    {t('popup_save_anyway')}</button>
  <canvas bind:this={canvas} width="304" height="114" hidden={!previewVisible} aria-label={t('popup_preview_aria')}></canvas>
</section>