import { defineBackground } from 'wxt/utils/define-background';
import { browser } from 'wxt/browser';
import { registerOnboarding } from './welcome/install';
import { singleFlightOffscreen } from '../media/chromium-offscreen';
import { projectImageMetadata, toImageReplyWire, validManualImageRequest, validSyntheticRequest, type ImageReplyWire, decodeBase64 } from '../media/protocol';
import { readImageSession } from '../media/session';
import { isPackageSender } from '../media/sender';
import { ImageWorkerUnavailable, runImageWithBuffer } from '../media/worker-client';
import { registerForegroundCapture } from '../media/foreground-background';
import { AUTO_CAPTURE_KEY, createAutoCaptureState } from '../media/auto-capture';
import { createTier2Sampler } from '../media/tier2-capture';
import { makeVaultClient } from '../media/vault-client';
import { PAGE_CONTEXT_COOLDOWN_MS, pageContextScript } from '../media/page-context';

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
  // Tier 2 consent lives in its own storage key and every grant behind it is
  // optional. A removed host permission or alarms/idle grant fails closed:
  // capture disables immediately, alarms clear and the badge resets.
  const autoCapture = createAutoCaptureState({
    get: key => browser.storage.local.get(key).then(map => map[key]),
    set: (key, value) => browser.storage.local.set({ [key]: value }).then(() => undefined),
    contains: origins => browser.permissions.contains({ origins: [...origins] }),
    clearAlarms: async () => { await browser.alarms?.clearAll().catch(() => undefined); },
  });
  const tier2 = createTier2Sampler({
    now: () => Date.now(),
    autoCapture,
    privacy: async () => {
      const current: unknown = (await browser.storage.local.get('earlier-privacy-v1'))['earlier-privacy-v1'];
      return current && typeof current === 'object' ? current as { pauseUntil?: number; excludedDomains?: string[] } : {};
    },
    window: async () => {
      const win = await browser.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => undefined);
      if (!win?.id) return null;
      return { windowId: win.id, focused: win.focused === true };
    },
    activeTab: async windowId => {
      const tabs = await browser.tabs.query({ active: true, windowId });
      const tab = tabs.length === 1 ? tabs[0] : undefined;
      if (!tab?.id || !tab.url || tab.status !== 'complete') return null;
      return { id: tab.id, url: tab.url, incognito: tab.incognito !== false,
        ...(tab.title ? { title: tab.title } : {}),
        ...(tab.openerTabId !== undefined ? { openerTabId: tab.openerTabId } : {}) };
    },
    zoom: async tabId => browser.tabs.getZoom(tabId).catch(() => undefined),
    idle: async () => await (browser.idle?.queryState(15).catch(() => 'active' as const)) ?? 'active',
    captureVisibleTab: windowId => browser.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 85 }).catch(() => null),
    process: async (navigation, jpeg, previousHash) => {
      if (import.meta.env.FIREFOX) {
        try { return toImageReplyWire(await runImageWithBuffer({ route: 'synthetic-image', jpeg, previousHash })); }
        catch (error) {
          if (!(error instanceof ImageWorkerUnavailable)) throw error;
          const { firefoxEventPageImageFallback } = await import('../media/firefox-fallback');
          return toImageReplyWire(await firefoxEventPageImageFallback({ route: 'synthetic-image', jpeg, previousHash }));
        }
      }
      if (!createDocument) throw new Error('Offscreen unavailable');
      await createDocument();
      return await browser.runtime.sendMessage({ route: 'offscreen-image', jpeg, previousHash }) as ImageReplyWire;
    },
    put: async (frame, webp) => {
      if (import.meta.env.FIREFOX) {
        const client = makeVaultClient();
        // Scheduled transitions own a fresh segmentId (T-32): ensureSegment
        // creates it atomically with the first frame instead of throwing
        // 'Unknown segment' and silently dropping every auto-capture.
        try { await client.request({ kind: 'put', frame, buffer: decodeBase64(webp),
          ensureSegment: { id: frame.segment, day: frame.day, start: frame.ts } }); }
        finally { client.close(); }
        return;
      }
      if (!createDocument) throw new Error('Offscreen unavailable');
      await createDocument();
      // The offscreen relay answers { error } when the vault write failed.
      // Propagating it is what keeps the sampler from recording a dHash,
      // showing REC and returning 'stored' for a write that never happened.
      const reply: unknown = await browser.runtime.sendMessage({ route: 'tier2-put', frame, webp });
      if (reply && typeof reply === 'object' && typeof (reply as { error?: unknown }).error === 'string' &&
          (reply as { error: string }).error) throw new Error((reply as { error: string }).error);
    },
    sessionGet: key => browser.storage.session.get(key).then(map => map[key]),
    sessionSet: (key, value) => browser.storage.session.set({ [key]: value }).then(() => undefined),
    badge: text => browser.action.setBadgeText({ text: text === '' ? '' : text }).then(() => undefined),
    extract: async tabId => {
      const current: unknown = (await browser.storage.local.get('earlier-privacy-v1'))['earlier-privacy-v1'];
      if (!(current as { pageTextIndexing?: boolean } | undefined)?.pageTextIndexing) return undefined;
      // Minimum four seconds between injections into the same tab.
      const last = extractionCooldown.get(tabId);
      if (last !== undefined && Date.now() - last < PAGE_CONTEXT_COOLDOWN_MS) return undefined;
      extractionCooldown.set(tabId, Date.now());
      const [injection] = await browser.scripting.executeScript({ target: { tabId }, func: pageContextScript }).catch(() => []);
      return injection?.result;
    },
  });
  let tier2Alarm: string | undefined;
  const extractionCooldown = new Map<number, number>();
  // Background vault maintenance (T-35): repair and orphan cleanup every six
  // hours without opening Overview. The vault worker self-throttles to the
  // same interval; the session key keeps service-worker wakes from repeating
  // full prune passes.
  const MAINTENANCE_ALARM = 'earlier-maintenance';
  const MAINTENANCE_DEFER_ALARM = 'earlier-maintenance-defer';
  const MAINTENANCE_INTERVAL_MS = 6 * 60 * 60 * 1000;
  const lastMaintenanceKey = 'earlier-maintenance-last';
  const readLocal = async (key: string): Promise<Record<string, unknown> | undefined> =>
    (await browser.storage.local.get(key))[key] as Record<string, unknown> | undefined;
  const runVaultMaintenance = async () => {
    const [privacy, edits] = await Promise.all([readLocal('earlier-privacy-v1'), readLocal('overview-edits-v1')]);
    const retention = privacy?.retentionDays;
    const retentionDays = edits?.autoPrune === true && (retention === 7 || retention === 14 || retention === 30) ? retention : undefined;
    if (import.meta.env.FIREFOX) {
      const client = makeVaultClient();
      try { await client.request(retentionDays ? { kind: 'maintenance', retentionDays } : { kind: 'maintenance' }); }
      finally { client.close(); }
    } else {
      if (!createDocument) throw new Error('Offscreen unavailable');
      await createDocument();
      const reply: unknown = await browser.runtime.sendMessage(retentionDays ? { route: 'vault-maintenance', retentionDays } : { route: 'vault-maintenance' });
      if (reply && typeof reply === 'object' && typeof (reply as { error?: unknown }).error === 'string' &&
          (reply as { error: string }).error) throw new Error((reply as { error: string }).error);
    }
    await browser.storage.session.set({ [lastMaintenanceKey]: Date.now() }).catch(() => {});
  };
  const maintenanceDue = async () => {
    const last = (await browser.storage.session.get(lastMaintenanceKey))[lastMaintenanceKey] as number | undefined;
    return last === undefined || !Number.isFinite(last) || Date.now() - last >= MAINTENANCE_INTERVAL_MS;
  };
  const runMaintenanceIfDue = async () => { if (await maintenanceDue()) await runVaultMaintenance(); };
  // Tier 1 installs may never grant the optional alarms/idle permissions, so
  // background scheduling is impossible by design. Maintenance then runs only
  // when a package page (Overview open) explicitly asks for it — never as a
  // silent permanent no-op (T-36B).
  const canScheduleMaintenance = Boolean(browser.alarms && browser.idle);
  const runMaintenanceWhenIdle = async () => {
    try {
      if (!canScheduleMaintenance) return;
      const state = await browser.idle?.queryState(900).catch(() => 'active') ?? 'active';
      if (state === 'active') {
        // Defer to the next short alarm so pruning never competes with capture.
        await browser.alarms?.create(MAINTENANCE_DEFER_ALARM, { delayInMinutes: 30 }).catch(() => {});
        return;
      }
      await runMaintenanceIfDue();
    } catch { /* Maintenance is best-effort. */ }
  };
  browser.alarms?.onAlarm.addListener(alarm => {
    if (alarm.name === MAINTENANCE_ALARM || alarm.name === MAINTENANCE_DEFER_ALARM) void runMaintenanceWhenIdle();
  });
  void (async () => {
    const existing = await browser.alarms?.get(MAINTENANCE_ALARM).catch(() => undefined);
    if (!existing) await browser.alarms?.create(MAINTENANCE_ALARM, { periodInMinutes: 360, delayInMinutes: 360 }).catch(() => {});
    // Startup runs defer to idle: maintenance must never open the vault as a
    // side effect of a fresh browser session before the user acts.
    await runMaintenanceWhenIdle();
  })().catch(() => {});
  const stopTier2Alarm = async () => {
    if (tier2Alarm) { await browser.alarms?.clear(tier2Alarm).catch(() => {}); tier2Alarm = undefined; }
  };
  const scheduleTier2 = async () => {
    const state = await autoCapture.enforce().catch(() => undefined);
    if (!state?.enabled) { await stopTier2Alarm(); await tier2.refreshBadge().catch(() => {}); return; }
    // Chromium floors repeating alarms at 30 seconds; activation, settled
    // navigation and focus triggers cover the finer 5/10s cadences.
    const period = Math.max(0.5, state.cadenceSeconds / 60);
    await stopTier2Alarm();
    tier2Alarm = 'earlier-auto-capture-sample';
    await browser.alarms?.create(tier2Alarm, { periodInMinutes: period, when: Date.now() + state.cadenceSeconds * 1000 }).catch(() => {});
    await tier2.refreshBadge().catch(() => {});
  };
  const sampleTier2 = (trigger: 'alarm' | 'activated' | 'settled' | 'focus' | 'idle') => {
    void tier2.sample(trigger).catch(() => {});
  };
  browser.alarms?.onAlarm.addListener(alarm => { if (alarm.name === 'earlier-auto-capture-sample') sampleTier2('alarm'); });
  browser.tabs.onActivated.addListener(() => sampleTier2('activated'));
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  browser.tabs.onUpdated.addListener((id, info) => {
    if (info.status !== 'complete') return;
    clearTimeout(settleTimer);
    // A 900 ms settle delay lets paint and focus stabilize before sampling.
    settleTimer = setTimeout(() => sampleTier2('settled'), 900);
  });
  browser.windows.onFocusChanged.addListener(() => sampleTier2('focus'));
  browser.idle?.onStateChanged.addListener(() => sampleTier2('idle'));
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (Object.hasOwn(changes, AUTO_CAPTURE_KEY) || Object.hasOwn(changes, 'earlier-privacy-v1')) void scheduleTier2();
  });
  void scheduleTier2();
  void autoCapture.enforce()
    .then(state => { if (!state.enabled) void browser.action.setBadgeText({ text: '' }).catch(() => {}); })
    .catch(() => {});
  browser.permissions.onRemoved.addListener(details => {
    void autoCapture.revoke({ permissions: details.permissions, origins: details.origins })
      .then(state => { if (state) void browser.action.setBadgeText({ text: '' }).catch(() => {}); })
      .catch(() => {});
  });
  browser.runtime.onMessage.addListener((message, sender, respond) => {
    const packagePage = isPackageSender(sender, browser.runtime.id, browser.runtime.getURL(''), 'page');
    // Overview-open trigger (T-36B): under Tier 1 the optional alarms/idle
    // permissions may be absent, so vault maintenance is pulled from here.
    if (packagePage && (message as { route?: unknown } | null | undefined)?.route === 'vault-maintenance-if-due') {
      void runMaintenanceIfDue().then(() => respond({ ok: true }), () => respond({ error: 'Vault maintenance failed' }));
      return true;
    }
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
      let wire: ImageReplyWire;
      if (import.meta.env.FIREFOX) {
        try { wire = toImageReplyWire(await runImageWithBuffer(request)); }
        catch (error) {
          if (!(error instanceof ImageWorkerUnavailable)) throw error;
          const { firefoxEventPageImageFallback } = await import('../media/firefox-fallback');
          wire = toImageReplyWire(await firefoxEventPageImageFallback(request));
        }
      }
      else {
        if (!createDocument) throw new Error('Offscreen unavailable');
        await createDocument();
        wire = await browser.runtime.sendMessage({ ...request, route: 'offscreen-image' }) as ImageReplyWire;
      }
      const metadata = projectImageMetadata(wire.metadata);
      if (!metadata.duplicate) await session.save(metadata.hash);
      if (!manual) return metadata;
      if (metadata.duplicate) return { metadata };
      // The WebP crosses to the popup as base64 (runtime.sendMessage
      // JSON-serializes ArrayBuffer into {} on Chromium); the popup decodes it.
      if (typeof wire.webp !== 'string' || !wire.webp) throw new Error('Image processing unavailable');
      return { metadata, webp: wire.webp };
    })().then(respond, () => respond({ error: 'Image processing unavailable' })).finally(() => { working = false; completed=undefined; });
    return true;
  });
});
