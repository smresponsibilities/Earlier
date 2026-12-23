<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  // Direct module imports keep the chaptering/search graph out of the popup bundle.
  import { PolicyEngine, canonicalCaptureHost, parseCaptureUrl } from '../../../../packages/core/src/policy';
  import { browser } from 'wxt/browser';
  import { t } from '../../../../packages/ui/src/i18n';
  import '../../../../packages/ui/src/tokens.css';
  import './popup.css';
  import BrandMark from '../../../../packages/ui/src/BrandMark.svelte';
  import { AUTO_CAPTURE_KEY } from '../../media/auto-capture';
  import { resolveActiveTab, type ActiveTab } from './active-tab';
  import { exclusionHost } from './exclusion';
  import ManualCapture from './ManualCapture.svelte';
  import ForegroundSession from './ForegroundSession.svelte';

  const KEY = 'earlier-privacy-v1';
  type Settings = { pauseUntil?: number; excludedDomains?: string[]; pageTextIndexing?: boolean; segmentSummaries?: boolean; storePaths?: boolean };

  let status = $state(t('popup_checking_settings'));
  let domainLabel = $state(t('popup_checking_tab'));
  let mode = $state('unavailable');
  let paused = $state(false);
  let busy = $state(false);
  let indexing = $state(false);
  let summaries = $state(false);
  let storePaths = $state(false);
  // Live Tier 2 status line (T-37B): REC / PAUSED / BLOCKED / OFF plus cadence.
  let tier2Line = $state('');
  let tier2State = $state('off');
  let drawer: HTMLDetailsElement | undefined = $state();
  let sessionTab: ActiveTab | null = $state(null);
  let sessionEligible = $state(false);
  let refreshGeneration = 0;

  async function settings(): Promise<Settings> {
    const raw = (await browser.storage.local.get(KEY))[KEY];
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Settings : {};
  }
  async function update(patch: (prior: Settings) => Settings) {
    if (!navigator.locks) throw new Error('Settings lock unavailable');
    await navigator.locks.request('earlier-popup-settings', async () => {
      const prior = await settings();
      await browser.storage.local.set({[KEY]: {...prior, ...patch(prior)}});
    });
  }
  async function refresh() {
    const generation = ++refreshGeneration;
    const targetTab = () => resolveActiveTab().catch(() => null);
    let tab = await targetTab();
    // Popup focus and the toolbar's temporary tab grant can arrive after mount.
    // Retry status reads only; no capture, permission, or policy behavior changes.
    for (let i = 0; !tab && i < 6 && generation === refreshGeneration; i++) {
      await new Promise(resolve => window.setTimeout(resolve, 100));
      if (generation !== refreshGeneration) return;
      tab = await targetTab();
    }
    const prior = await settings();
    if (generation !== refreshGeneration) return;
    const url = tab && parseCaptureUrl(tab.url);
    const now = Date.now();
    const pausedNow = typeof prior.pauseUntil === 'number' && Number.isFinite(prior.pauseUntil) && prior.pauseUntil > now;
    const policy = new PolicyEngine({block: prior.excludedDomains, pauseUntil: prior.pauseUntil});
    const result = url && tab ? policy.decide({...tab, captureEnabled: true, foregroundGesture: true,
      focused: true, incognito: false, idleState: 'active', navigationGeneration: 0, consentGeneration: 0, now}) : null;
    domainLabel = url ? canonicalCaptureHost(url) : t('popup_switch_to_web');
    mode = pausedNow ? 'paused' : result === 'user-block' ? 'excluded'
      : result === 'allowed' ? 'ready' : result ? 'restricted' : 'unavailable';
    sessionTab = tab ?? null;
    sessionEligible = !pausedNow && result === 'allowed';
    paused = pausedNow;
    status = pausedNow ? t('popup_paused_until', new Date(prior.pauseUntil!).toLocaleTimeString())
      : result === 'user-block' ? t('popup_status_excluded')
      : result === 'allowed' ? t('popup_status_ready')
      : result ? t('popup_status_restricted') : t('popup_status_unavailable');
    indexing = prior.pageTextIndexing === true;
    summaries = prior.segmentSummaries === true;
    storePaths = prior.storePaths === true;
    // Tier 2 live status (T-37B): enabled state + cadence from the auto-capture
    // key, reconciled with the pause/exclusion state already computed above.
    const auto = (await browser.storage.local.get(AUTO_CAPTURE_KEY))[AUTO_CAPTURE_KEY] as
      { enabled?: boolean; cadenceSeconds?: number } | undefined;
    const autoEnabled = auto?.enabled === true;
    const cadence = auto?.cadenceSeconds === 5 || auto?.cadenceSeconds === 30 ? auto.cadenceSeconds : 10;
    if (!autoEnabled) { tier2State = 'off'; tier2Line = t('popup_tier2_off'); }
    else if (pausedNow) { tier2State = 'paused'; tier2Line = t('popup_tier2_paused'); }
    else if (mode === 'ready') { tier2State = 'rec'; tier2Line = t('popup_tier2_rec', cadence); }
    else { tier2State = 'blocked'; tier2Line = t('popup_tier2_blocked'); }
  }
  async function runAction(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
    try { await action(); await refresh(); }
    catch { status = t('popup_error_settings'); }
    finally { busy = false; }
  }
  function pauseToday() {
    const next = new Date();
    next.setHours(24, 0, 0, 0);
    return update(() => ({pauseUntil: next.getTime()}));
  }
  function excludeSite() {
    return (async () => {
      const tab = await resolveActiveTab();
      if (!tab) throw new Error('No eligible site');
      const host = exclusionHost(tab.url);
      await update(prior => ({excludedDomains: [...new Set([...(Array.isArray(prior.excludedDomains) ? prior.excludedDomains : []), host])]}));
    })();
  }
  function onToggle(event: Event, field: 'pageTextIndexing' | 'segmentSummaries' | 'storePaths') {
    if (!event.isTrusted) { event.preventDefault(); return; }
    const next = (event.currentTarget as HTMLInputElement).checked;
    void runAction(() => update(() => ({[field]: next})));
  }
  async function forget15() {
    if (!drawer) return;
    drawer.open = true;
    await openRecovery();
    await tick();
    drawer?.querySelector<HTMLButtonElement>('[data-quick-forget]')?.focus();
  }
  // The recovery shelf sits behind a collapsed drawer, so its component (and
  // the vault reader it owns) loads on first expand instead of at first paint.
  let RecoveryComponent: (typeof import('./Recovery.svelte'))['default'] | undefined = $state(undefined);
  let recoveryLoad: Promise<void> | undefined;
  async function openRecovery() {
    if (RecoveryComponent || !drawer?.open) return;
    recoveryLoad ??= import('./Recovery.svelte').then(module => { RecoveryComponent = module.default; });
    await recoveryLoad;
  }
  void refresh().catch(() => { mode = 'unavailable'; status = t('popup_error_read'); });
  const refreshVisible = () => {
    if (document.visibilityState === 'visible') void refresh().catch(() => {});
  };
  $effect(() => {
    window.addEventListener('focus', refreshVisible);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      window.removeEventListener('focus', refreshVisible);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  });
  onDestroy(() => { refreshGeneration++; });
</script>

<main class="earlier-popup" aria-labelledby="popup-heading">
  <header class="popup-header">
    <span class="popup-mark"><BrandMark size={32} /></span>
    <div>
      <p class="popup-eyebrow">{t('popup_eyebrow')}</p>
      <h1 id="popup-heading">{t('popup_title')}</h1>
    </div>
    <a class="popup-overview" href="../rewind.html" target="_blank" rel="noopener" aria-label={t('popup_open_overview_aria')}>{t('popup_open_overview')} <span aria-hidden="true">↗</span></a>
  </header>
  <div class="popup-context">
    <p id="popup-domain" class="popup-domain">{domainLabel}</p>
    <p id="popup-status" class="popup-status" role="status" data-mode={mode}>{status}</p>
    <p id="popup-tier2" class="popup-tier2" role="status" data-tier2={tier2State}>{tier2Line}</p>
  </div>
  <div id="popup-manual-capture"><ManualCapture /></div>
  <ForegroundSession tab={sessionTab} eligible={sessionEligible} />
  <div id="popup-controls" class="popup-controls" aria-label={t('popup_controls_aria')}>
    <button type="button" hidden={paused} disabled={busy} onclick={() => void runAction(() => update(() => ({pauseUntil: Date.now() + 900_000})))}>{t('popup_pause_15')}</button>
    <button type="button" hidden={paused} disabled={busy} onclick={() => void runAction(() => update(() => ({pauseUntil: Date.now() + 3_600_000})))}>{t('popup_pause_60')}</button>
    <button type="button" hidden={paused} disabled={busy} onclick={() => void runAction(pauseToday)}>{t('popup_pause_today')}</button>
    <button type="button" hidden={!paused} disabled={busy} onclick={() => void runAction(() => update(() => ({pauseUntil: 0})))}>{t('popup_resume')}</button>
    <button type="button" disabled={busy} onclick={() => void runAction(excludeSite)}>{t('popup_exclude_site')}</button>
    <label class="popup-indexing">
      <input type="checkbox" checked={indexing} onchange={event => onToggle(event, 'pageTextIndexing')}>
      {t('popup_indexing_label')}
    </label>
    <label class="popup-indexing">
      <input type="checkbox" checked={summaries} onchange={event => onToggle(event, 'segmentSummaries')}>
      {t('popup_summaries_label')}
    </label>
    <label class="popup-indexing">
      <input type="checkbox" checked={storePaths} onchange={event => onToggle(event, 'storePaths')}>
      {t('popup_paths_label')}
    </label>
    <button type="button" disabled={busy} onclick={forget15}>{t('popup_forget_15')}</button>
  </div>
  <details class="popup-details" id="popup-recovery-drawer" bind:this={drawer} ontoggle={() => void openRecovery()}>
    <summary>{t('popup_recovery_summary')}</summary>
    <div id="popup-recovery" class="popup-recovery">
      {#if RecoveryComponent}<RecoveryComponent />{/if}
    </div>
  </details>
</main>