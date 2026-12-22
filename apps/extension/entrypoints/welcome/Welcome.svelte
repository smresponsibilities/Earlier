<script lang="ts">
  import { isHistoryCleared, isPackageSender } from '../../media/sender';
  import { onMount, tick } from 'svelte';
  import { browser } from 'wxt/browser';
  import { dayMs, groupDays, historyLimit, prepareHistory, validExclusion } from './history';
  import type { HistoryRow, Retention } from './history';
  import { clearImportedHistory, historyEpoch, loadOnboarding, saveOnboarding } from './state';
  import type { OnboardingRecord } from './state';
  import { createAutoCaptureState, validAllowlistRule, type AutoCaptureCadence } from '../../media/auto-capture';
  import { makeVaultClient } from '../../media/vault-client';
  import BrandMark from '../../../../packages/ui/src/BrandMark.svelte';
  import { t } from '../../../../packages/ui/src/i18n';
  import '../../../../packages/ui/src/tokens.css';
  import strip from './sample-strip.svg?no-inline';

  const chapters = [t('welcome_chapter_1'), t('welcome_chapter_2'), t('welcome_chapter_3'), t('welcome_chapter_4')];
  let pointerJob = 0;
  function scrub(event: PointerEvent) {
    if (event.pointerType !== 'mouse' || matchMedia('(prefers-reduced-motion: reduce)').matches ||
      document.activeElement?.id === 'sample-frame') return;
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const next = Math.min(11, Math.max(0, Math.floor(12 * (event.clientX - rect.left) / rect.width)));
    cancelAnimationFrame(pointerJob);
    pointerJob = requestAnimationFrame(() => { if (step === 1) frame = next; });
  }
  let step = $state(1);
  let frame = $state(0);
  let retention = $state<Retention>(14);
  let exclusion = $state('');
  let excluded = $state<string[]>([]);
  let rows = $state<HistoryRow[]>([]);
  let record = $state<OnboardingRecord>();
  let status = $state('');
  let busy = $state(true);
  let heading = $state<HTMLHeadingElement>();
  let generation = 0;
  let previewEpoch: number | undefined;
  let grantedForImport = $state(false);
  const preview = $derived(prepareHistory(rows, Date.now(), excluded));

  async function go(next: number) {
    step = next;
    await tick();
    heading?.focus();
  }

  async function forget() {
    generation += 1;
    grantedForImport = false;
    rows = [];
    previewEpoch = undefined;
    if (record?.history.length) record = { ...record, history: [] };
    await clearImportedHistory().catch(() => { status = t('welcome_err_clear'); });
    void browser.runtime.sendMessage({route:'history-import-cleared'}).catch(() => undefined);
  }
  onMount(() => {
    let mounted = true;
    const invalidate = () => {
      generation += 1;
      previewEpoch = undefined;
      rows = [];
      grantedForImport = false;
      if (record?.history.length) record = { ...record, history: [] };
    };
    const revoked = (permissions: { permissions?: string[] }) => {
      if (permissions.permissions?.includes('history')) invalidate();
    };
    const removed = (message: unknown, sender: {id?: string}) => {
      if (isPackageSender(sender, browser.runtime.id, browser.runtime.getURL(''), 'package') && isHistoryCleared(message)) invalidate();
    };
    browser.permissions.onRemoved.addListener(revoked);
    browser.runtime.onMessage.addListener(removed);
    void (async () => {
      try {
        const token = generation;
        const auto = await autoCapture.load();
        if (mounted && token === generation) {
          autoEnabled = auto.enabled;
          autoCadence = auto.cadenceSeconds;
          autoAllowlistOnly = auto.allowlistOnly;
          autoAllow = [...auto.allow];
        }
        const allowed = await browser.permissions.contains({ permissions: ['history'] });
        const current = await loadOnboarding();
        if (!mounted || token !== generation || !current) return;
        record = { ...current, history: allowed ? current.history.filter(item => item.ts >= Date.now() - current.retentionDays * dayMs) : [] };
      } catch { status = t('welcome_err_load'); }
      finally { busy = false; }
    })();
    return () => {
      mounted = false;
      cancelAnimationFrame(pointerJob);
      generation += 1;
      browser.permissions.onRemoved.removeListener(revoked);
      browser.runtime.onMessage.removeListener(removed);
    };
  });

  async function importPreview() {
    if (busy) return;
    const token = ++generation;
    busy = true;
    rows = [];
    grantedForImport = false;
    status = t('welcome_checking');
    try {
      // Must run directly on the user gesture, not after another await.
      const allowed = await browser.permissions.request({ permissions: ['history'] });
      if (token !== generation) return;
      if (!allowed) { status = t('welcome_denied'); return; }
      const epoch = await historyEpoch();
      const now = Date.now();
      const found = await browser.history.search({ text: '', startTime: now - 7 * dayMs, endTime: now, maxResults: historyLimit });
      const stillAllowed = await browser.permissions.contains({ permissions: ['history'] });
      if (token !== generation || !stillAllowed || epoch !== await historyEpoch()) return;
      previewEpoch = epoch;
      rows = found;
      grantedForImport = true;
      status = t('welcome_preview_ready');
    } catch { status = t('welcome_err_preview'); }
    finally { busy = false; }
  }

  function addExclusion(event: SubmitEvent) {
    event.preventDefault();
    try {
      const rule = validExclusion(exclusion);
      if (!excluded.includes(rule)) excluded = [...excluded, rule];
      exclusion = '';
      status = '';
    } catch { status = t('welcome_err_domain'); }
  }

  // Tier 2 consent and guardrails. Everything behind this panel is optional:
  // host origins, alarms and idle are requested here, on a trusted click.
  const autoCapture = createAutoCaptureState({
    get: key => browser.storage.local.get(key).then(map => map[key]),
    set: (key, value) => browser.storage.local.set({ [key]: value }).then(() => undefined),
    request: grant => browser.permissions.request({ origins: [...grant.origins], permissions: [...grant.permissions] as ('alarms' | 'idle')[] }).then(result => result === true),
    contains: origins => browser.permissions.contains({ origins: [...origins] }),
    clearAlarms: async () => { await browser.alarms?.clearAll().catch(() => undefined); },
  });
  let autoEnabled = $state(false);
  let autoCadence = $state<AutoCaptureCadence>(10);
  let autoAllowlistOnly = $state(false);
  let autoAllow = $state<string[]>([]);
  let autoAllowInput = $state('');
  let autoStatus = $state('');
  let autoBusy = $state(false);

  function addAllowRule(event: SubmitEvent) {
    event.preventDefault();
    try {
      const rule = validAllowlistRule(autoAllowInput);
      if (!autoAllow.includes(rule)) autoAllow = [...autoAllow, rule];
      autoAllowInput = '';
      autoStatus = '';
    } catch { autoStatus = t('welcome_err_work_domain'); }
  }

  async function enableAutoCapture() {
    if (autoBusy) return;
    autoBusy = true;
    autoStatus = t('welcome_opening_prompt');
    try {
      const { state, granted } = await autoCapture.enable({ cadenceSeconds: autoCadence, allowlistOnly: autoAllowlistOnly, allow: autoAllow });
      autoEnabled = state.enabled;
      autoStatus = granted ? t('welcome_tier2_on')
        : t('welcome_tier2_declined');
    } catch { autoStatus = t('welcome_err_request'); }
    finally { autoBusy = false; }
  }

  async function disableAutoCapture() {
    if (autoBusy) return;
    autoBusy = true;
    try {
      await autoCapture.disable();
      autoEnabled = false;
      autoStatus = t('welcome_tier2_off');
    } catch { autoStatus = t('welcome_err_disable'); }
    finally { autoBusy = false; }
  }

  async function pauseAutoCapture(ms: number) {
    autoBusy = true;
    try {
      await navigator.locks.request('earlier-popup-settings', async () => {
        const current: unknown = (await browser.storage.local.get('earlier-privacy-v1'))['earlier-privacy-v1'];
        const stored = current && typeof current === 'object' ? current as Record<string, unknown> : {};
        await browser.storage.local.set({ 'earlier-privacy-v1': { ...stored, pauseUntil: ms === 0 ? 0 : Date.now() + ms } });
      });
      autoStatus = ms === 0 ? t('welcome_resumed') : t('welcome_paused');
    } catch { autoStatus = t('welcome_err_pause'); }
    finally { autoBusy = false; }
  }

  async function wipeLocalCaptures() {
    if (autoBusy) return;
    if (!window.confirm(t('welcome_wipe_confirm'))) return;
    autoBusy = true;
    try {
      const vault = makeVaultClient();
      try {
        const localDay = (ts: number) => { const d = new Date(ts); return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-'); };
        for (let offset = 0; offset <= 92; offset++)
          await vault.request({ kind: 'forget', day: localDay(Date.now() - offset * 86400000), after: 0, before: Number.MAX_SAFE_INTEGER });
      } finally { vault.close(); }
      autoStatus = t('welcome_wiped');
    } catch { autoStatus = t('welcome_err_wipe'); }
    finally { autoBusy = false; }
  }

  async function start() {
    if (busy) return;
    busy = true;
    const token = generation;
    try {
      const useHistory = grantedForImport && await browser.permissions.contains({ permissions: ['history'] });
      const next: OnboardingRecord = {
        onboardingCompleted: true, captureEnabled: false, retentionDays: retention,
        excludedDomains: [...excluded], history: useHistory ? prepareHistory(rows, Date.now(), excluded) : [],
      };
      // T-07 manual capture reads this exact preference key. No history is placed in extension settings.
      if (browser.storage?.local) {
        const key = 'earlier-privacy-v1';
        if (!navigator.locks) throw new Error('Settings lock unavailable');
        await navigator.locks.request('earlier-popup-settings', async () => {
          const current: unknown = (await browser.storage.local.get(key))[key];
          if (token !== generation) return;
          const stored = current && typeof current === 'object' ? current : {};
          const previous = 'excludedDomains' in stored && Array.isArray(stored.excludedDomains)
            ? stored.excludedDomains.filter((value): value is string => typeof value === 'string') : [];
          next.excludedDomains = [...new Set([...previous, ...next.excludedDomains])];
          if (useHistory) next.history = prepareHistory(rows, Date.now(), next.excludedDomains);
          await browser.storage.local.set({
            [key]: {
              ...stored,
              onboardingCompleted: next.onboardingCompleted, captureEnabled: false,
              retentionDays: next.retentionDays, excludedDomains: next.excludedDomains,
            },
          });
        });
      }
      await saveOnboarding(next, () => token === generation, previewEpoch);
      if (token !== generation) return;
      rows = [];
      record = next;
      status = '';
      await go(5);
    } catch { status = t('welcome_err_save'); }
    finally { busy = false; }
  }
</script>

<main>
  {#snippet tier2Controls()}
    <p>{t('welcome_tier2_desc_a')}
      <select bind:value={autoCadence} aria-label={t('welcome_cadence_aria')}>
        <option value={5}>{t('welcome_cadence_5')}</option><option value={10}>{t('welcome_cadence_10')}</option><option value={30}>{t('welcome_cadence_30')}</option>
      </select>
      {t('welcome_tier2_desc_b')}</p>
    <label><input type="checkbox" bind:checked={autoAllowlistOnly}> {t('welcome_allowlist_only')}</label>
    <form onsubmit={addAllowRule}><label for="auto-allow">{t('welcome_allow_site')}</label>
      <input id="auto-allow" bind:value={autoAllowInput} placeholder={t('welcome_placeholder_work')}><button>{t('welcome_add_site')}</button></form>
    {#each autoAllow as rule (rule)}
      <button onclick={() => { autoAllow = autoAllow.filter(value => value !== rule); }}>{t('welcome_remove', rule)}</button>
    {/each}
    <p role="status">{autoStatus}</p>
    {#if autoEnabled}
      <p>{t('welcome_pause_intro')}</p>
      <div class="retain" role="group" aria-label={t('welcome_pause_aria')}>
        <button disabled={autoBusy} onclick={() => { void pauseAutoCapture(15 * 60000); }}>{t('welcome_pause_15')}</button>
        <button disabled={autoBusy} onclick={() => { void pauseAutoCapture(60 * 60000); }}>{t('welcome_pause_60')}</button>
        <button disabled={autoBusy} onclick={() => { void pauseAutoCapture(new Date().setHours(24, 0, 0, 0) - Date.now()); }}>{t('welcome_pause_today')}</button>
        <button disabled={autoBusy} onclick={() => { void pauseAutoCapture(0); }}>{t('welcome_resume')}</button>
      </div>
      <p>{t('welcome_revoke_note')}</p>
      <button disabled={autoBusy} onclick={() => { void disableAutoCapture(); }}>{t('welcome_disable')}</button>
    {:else}
      <button class="primary" disabled={autoBusy} onclick={() => { void enableAutoCapture(); }}>{t('welcome_enable')}</button>
      <p>{t('welcome_enable_note')}</p>
    {/if}
    <p><button disabled={autoBusy} onclick={() => { void wipeLocalCaptures(); }}>{t('welcome_wipe')}</button>
      {t('welcome_wipe_note')}</p>
  {/snippet}
  <header><BrandMark /><span>Earlier</span><span class="eyebrow">{t('welcome_eyebrow')}</span></header>
  {#if record}
    <h1 bind:this={heading} tabindex="-1">{t('welcome_your_timeline')}</h1>
    <p><a href="./rewind.html">{t('welcome_open_overview')}</a></p>
    <p>{t('welcome_record_note')}</p>
    {#each groupDays(record.history) as [day, total] (day)}
      <p>{day} · {total} {total === 1 ? t('welcome_page_one') : t('welcome_page_other')}</p>
    {:else}
      <p>{t('welcome_no_history')}</p>
    {/each}
    {#if record.history.length}
      <button onclick={() => void forget()}>{t('welcome_delete_history')}</button>
    {/if}
    <details class="auto-capture">
      <summary><b>{t('welcome_tier2_title')}</b></summary>
      {@render tier2Controls()}
    </details>
  {:else if busy && step === 1}
    <h1 bind:this={heading} tabindex="-1">{t('welcome_opening')}</h1>
  {:else}
    <nav class="progress" aria-label={t('welcome_nav_aria')}>
      {#each [t('welcome_step_1'), t('welcome_step_2'), t('welcome_step_3'), t('welcome_step_4')] as label, i (label)}
        <button aria-current={step === i + 1 ? 'step' : undefined} disabled={i + 1 > step || busy}
          onclick={() => void go(i + 1)}><span>0{i + 1}</span>{label}</button>
      {/each}
    </nav>
    <p class="step">{t('welcome_step_of', step)}</p>
    {#if step === 1}
      <h1 bind:this={heading} tabindex="-1">{t('welcome_h1_preview')}</h1>
      <p>{t('welcome_preview_desc')}</p>
      <div class="sample" onpointermove={scrub} role="img" aria-label={t('welcome_sample_aria', frame + 1)}
        style:background-position-x={`${frame * 100 / 11}%`} style:background-image={`url(${strip})`}></div>
      <div class="ribbon" role="group" aria-label={t('welcome_ribbon_aria')} onpointermove={scrub}>
        {#each chapters as chapter, i (chapter)}
          <button type="button" class:current={Math.floor(frame/3) === i} onclick={() => {frame = i*3;}}>{chapter}</button>
        {/each}
        <i class="playhead" style:left={`${(frame+.5)*100/12}%`}></i>
      </div>
      <label for="sample-frame">{t('welcome_sample_frame', frame + 1)}</label>
      <input id="sample-frame" type="range" min="0" max="11" step="1" bind:value={frame}>
      <button class="primary" onclick={() => { void go(2); }}>{t('welcome_next')}</button>
    {:else if step === 2}
      <h1 bind:this={heading} tabindex="-1">{t('welcome_h1_history')}</h1>
      <p>{t('welcome_history_desc')}</p>
      <div class="cards"><section><b>{t('welcome_on_device')}</b><p>{t('welcome_device_desc')}</p></section><section><b>{t('welcome_never')}</b><p>{t('welcome_never_desc')}</p></section></div>
      <button disabled={busy} onclick={importPreview}>{t('welcome_allow_history')}</button>
      {#if grantedForImport}
        <section class="card day-preview" aria-label={t('welcome_preview_aria')}>
          {#each groupDays(preview) as [day, total] (day)}
            <div>{day}<meter min="0" max={Math.max(1,...groupDays(preview).map(([,n]) => n))} value={total} aria-label={day}></meter><b>{total}</b></div>
          {:else}<p>{t('welcome_no_recent')}</p>{/each}
        </section>
      {/if}
      <button disabled={busy} onclick={() => { void go(3); }}>{grantedForImport ? t('welcome_use_import') : t('welcome_skip_import')}</button>
      {#if grantedForImport}<button disabled={busy} onclick={() => { rows = []; grantedForImport = false; generation += 1; status = ''; void go(3); }}>{t('welcome_continue_without')}</button>{/if}
      <button disabled={busy} onclick={() => { void go(1); }}>{t('welcome_back')}</button>
    {:else if step === 3}
      <h1 bind:this={heading} tabindex="-1">{t('welcome_h1_privacy')}</h1>
      <div class="cards three">
        <section><span class="shield">◈</span><b>{t('welcome_local_only')}</b><p>{t('welcome_local_desc')}</p></section>
        <section><span class="shield">⊘</span><b>{t('welcome_protected')}</b><p><span class="chip">{t('welcome_chip_incognito')}</span> <span class="chip">{t('welcome_chip_routes')}</span></p></section>
        <section><span class="shield">◷</span><b>{t('welcome_control')}</b><p>{t('welcome_control_desc')}</p></section>
      </div>
      <form onsubmit={addExclusion}><label for="exclusion">{t('welcome_exclude_label')}</label>
        <input id="exclusion" bind:value={exclusion} placeholder={t('welcome_placeholder_domain')}><button>{t('welcome_add')}</button></form>
      {#each excluded as site (site)}
        <button onclick={() => { excluded = excluded.filter(value => value !== site); }}>{t('welcome_remove', site)}</button>
      {/each}
      <p id="retain-heading"><b>{t('welcome_retention_title')}</b></p>
      <p>{t('welcome_retention_desc')}</p>
      <div class="retain" role="group" aria-labelledby="retain-heading">
        {#each [7,14,30] as days (days)}
          <button aria-pressed={retention === days} onclick={() => {retention = days as Retention;}}>{t('welcome_days', days)}</button>
        {/each}
      </div>
      <details class="auto-capture">
        <summary><b>{t('welcome_tier2_title')}</b></summary>
        {@render tier2Controls()}
      </details>
      <button class="primary" onclick={() => { void go(4); }}>{t('welcome_next')}</button>
      <button onclick={() => { void go(2); }}>{t('welcome_back')}</button>
    {:else}
      <h1 bind:this={heading} tabindex="-1">{t('welcome_h1_launch')}</h1>
      <p>{import.meta.env.BROWSER === 'firefox' ? t('welcome_pin_firefox') : t('welcome_pin_chromium')}</p>
      <div class="toolbar-art" aria-hidden="true"><span>01 &nbsp; Extensions</span><svg viewBox="0 0 100 34" width="100" height="34" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M8 7h9c-2-5 6-5 5 0h8v7c5-1 5 6 0 5v7H8zM53 17h14m-5-4 5 4-5 4M86 9h9l-2 7 4 4H84l4-4zM90 20v7"/></svg><BrandMark /></div>
      <p>{t('welcome_start_note')}</p>
      <button class="primary" disabled={busy} onclick={start}>{t('welcome_start')}</button>
      <button disabled={busy} onclick={() => { void go(3); }}>{t('welcome_back')}</button>
    {/if}
  {/if}
  <p role="status">{status}</p>
</main>

<style>
  :global(body) { margin:0; font:15px/1.55 system-ui,sans-serif; color:var(--ink); background:var(--bg); }
  main { box-sizing:border-box; width:min(54rem,calc(100% - 2rem)); margin:clamp(1rem,5vh,4rem) auto; padding:clamp(1rem,4vw,3rem); border:1px solid var(--border); background:var(--surface); border-radius:16px; box-shadow:0 12px 38px #1414130d; }
  header { display:flex; align-items:center; gap:.55rem; font-weight:750; border-bottom:1px solid var(--border); padding-bottom:1rem; }
  header :global(svg) { width:25px; height:25px; }
  .eyebrow { margin-left:auto; }
  .eyebrow,.step { letter-spacing:.12em; font-size:.69rem; color:var(--ink-muted); font-weight:700; }
  h1 { max-width:22ch; font:650 clamp(2rem,5vw,3.4rem)/1.02 Georgia,serif; letter-spacing:-.045em; margin:.35em 0; }
  p { max-width:62ch; } a { color:var(--ink); }
  .progress,.ribbon { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:.35rem; position:relative; margin:1rem 0; }
  button,input { font:inherit; color:inherit; }
  button { background:var(--surface); border:1px solid var(--border); border-radius:8px; padding:.45rem .75rem; margin:.25rem .32rem .25rem 0; cursor:pointer; }
  input:not([type='range']) { background:var(--surface); border:1px solid var(--border); border-radius:8px; padding:.45rem .6rem; }
  button:disabled { opacity:.5; cursor:default; }
  .progress button,.ribbon button { border:0; border-top:3px solid var(--border-strong); border-radius:0; text-align:left; padding:.35rem .16rem; margin:0; font-size:.74rem; }
  .progress button span { display:block; opacity:.64; font-variant-numeric:tabular-nums; }
  .progress button[aria-current],.ribbon button.current { border-color:var(--accent); font-weight:750; }
  .ribbon { margin:.38rem 0 .75rem; }
  .ribbon button { background:var(--surface-subtle); border-radius:4px; padding:.35rem .48rem; }
  .ribbon button:nth-child(2) { border-top-color:#658da0; }
  .ribbon button:nth-child(3) { border-top-color:#998a5a; }
  .ribbon button:nth-child(4) { border-top-color:#688e7b; }
  .playhead { background:var(--accent); position:absolute; width:2px; height:11px; top:-5px; pointer-events:none; }
  .primary { background:var(--primary-bg); color:var(--primary-fg); font-weight:750; padding-inline:1rem; }
  label,input[type='range'] { display:block; margin:.4rem 0; }
  input[type='range'] { width:100%; accent-color:var(--accent); }
  .sample { background-size:1200% 100%; background-repeat:no-repeat; aspect-ratio:1.75; border:6px solid #141413; border-radius:12px; background-color:#141413; }
  .cards { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:.7rem; margin:1rem 0; }
  .cards.three { grid-template-columns:repeat(3,minmax(0,1fr)); }
  .cards section,.card,.toolbar-art { border:1px solid var(--border); border-radius:12px; padding:1rem; background:var(--surface-subtle); }
  .cards p { color:var(--ink-muted); margin:.35rem 0 0; font-size:.87rem; }
  .shield { display:block; color:var(--ink); font-size:1.6rem; }
  .chip { display:inline-block; padding:.06em .38em; border:1px solid var(--border); border-radius:40px; }
  .retain button[aria-pressed='true'] { border-color:var(--accent); box-shadow:inset 0 -2px var(--accent); font-weight:700; }
  .day-preview>div { display:grid; grid-template-columns:10ch 1fr 3ch; gap:.7rem; align-items:center; margin:.4rem 0; font-variant-numeric:tabular-nums; }
  .day-preview meter { width:100%; accent-color:var(--accent); }
  .toolbar-art { display:flex; flex-wrap:wrap; gap:1rem; align-items:center; width:max-content; max-width:100%; }
  .toolbar-art :global(svg:last-child) { width:33px; height:33px; }
  @media(max-width:520px) {.cards.three {grid-template-columns:1fr;} .eyebrow { font-size:.57rem; }}
</style>
