<script lang="ts">
  import { isHistoryCleared, isPackageSender } from '../../media/sender';
  import { onMount, tick } from 'svelte';
  import { browser } from 'wxt/browser';
  import { dayMs, groupDays, historyLimit, prepareHistory, validExclusion } from './history';
  import type { HistoryRow, Retention } from './history';
  import { clearImportedHistory, historyEpoch, loadOnboarding, saveOnboarding } from './state';
  import type { OnboardingRecord } from './state';
  import strip from './sample-strip.svg?no-inline';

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
    await clearImportedHistory();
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
        const allowed = await browser.permissions.contains({ permissions: ['history'] });
        const current = await loadOnboarding();
        if (!mounted || token !== generation || !current) return;
        record = { ...current, history: allowed ? current.history.filter(item => item.ts >= Date.now() - current.retentionDays * dayMs) : [] };
      } catch { status = 'Saved setup could not be loaded.'; }
      finally { busy = false; }
    })();
    return () => {
      mounted = false;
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
    status = 'Checking permission…';
    try {
      // Must run directly on the user gesture, not after another await.
      const allowed = await browser.permissions.request({ permissions: ['history'] });
      if (token !== generation) return;
      if (!allowed) { status = 'History access was declined. You can continue without it.'; return; }
      const epoch = await historyEpoch();
      const now = Date.now();
      const found = await browser.history.search({ text: '', startTime: now - 7 * dayMs, endTime: now, maxResults: historyLimit });
      const stillAllowed = await browser.permissions.contains({ permissions: ['history'] });
      if (token !== generation || !stillAllowed || epoch !== await historyEpoch()) return;
      previewEpoch = epoch;
      rows = found;
      grantedForImport = true;
      status = 'Preview ready. Nothing has been saved.';
    } catch { status = 'History preview is unavailable. You can continue without it.'; }
    finally { busy = false; }
  }

  function addExclusion(event: SubmitEvent) {
    event.preventDefault();
    try {
      const rule = validExclusion(exclusion);
      if (!excluded.includes(rule)) excluded = [...excluded, rule];
      exclusion = '';
      status = '';
    } catch { status = 'Enter a domain such as example.org or *.example.org.'; }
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
    } catch { status = 'Setup was not saved. Try again.'; }
    finally { busy = false; }
  }
</script>

<main>
  <p class="eyebrow">EARLIER / GETTING STARTED</p>
  {#if record}
    <h1 bind:this={heading} tabindex="-1">Your timeline</h1>
    <p><a href="./rewind.html">Open full overview</a></p>
    <p>Screenshots are off. Only the history metadata you chose to import appears here.</p>
    {#each groupDays(record.history) as [day, total] (day)}
      <p>{day} · {total} {total === 1 ? 'page' : 'pages'}</p>
    {:else}
      <p>No imported history.</p>
    {/each}
    {#if record.history.length}
      <button onclick={() => void forget().catch(() => { status = 'Could not clear saved history. Try again.'; })}>Delete imported history</button>
    {/if}
  {:else if busy && step === 1}
    <h1 bind:this={heading} tabindex="-1">Opening Earlier…</h1>
  {:else}
    <p class="step">Step {step} of 4</p>
    {#if step === 1}
      <h1 bind:this={heading} tabindex="-1">Find the moment you remember.</h1>
      <p>Try the sample timeline. These twelve frames are illustrations, not your browser history.</p>
      <div class="sample" role="img" aria-label="Illustrated sample timeline frame {frame + 1} of 12"
        style:background-position-x={`${frame * 100 / 11}%`} style:background-image={`url(${strip})`}></div>
      <label for="sample-frame">Sample frame {frame + 1} of 12</label>
      <input id="sample-frame" type="range" min="0" max="11" step="1" bind:value={frame}>
      <button onclick={() => { void go(2); }}>Next</button>
    {:else if step === 2}
      <h1 bind:this={heading} tabindex="-1">Bring in recent pages (optional).</h1>
      <p>Preview the last seven days. Earlier keeps eligible site origins and times on this device, not page contents or screenshots.</p>
      <button disabled={busy} onclick={importPreview}>Allow history and preview</button>
      {#if grantedForImport}
        {#each groupDays(preview) as [day, total] (day)}<p>{day} · {total} pages</p>{:else}<p>No eligible recent pages.</p>{/each}
      {/if}
      <button disabled={busy} onclick={() => { void go(3); }}>{grantedForImport ? 'Use this import' : 'Skip import'}</button>
      {#if grantedForImport}<button disabled={busy} onclick={() => { rows = []; grantedForImport = false; generation += 1; status = ''; void go(3); }}>Continue without importing</button>{/if}
      <button disabled={busy} onclick={() => { void go(1); }}>Back</button>
    {:else if step === 3}
      <h1 bind:this={heading} tabindex="-1">Choose what stays out.</h1>
      <p>Private browsing and known sensitive pages are excluded. Screenshots remain off.</p>
      <form onsubmit={addExclusion}><label for="exclusion">Exclude a site</label>
        <input id="exclusion" bind:value={exclusion} placeholder="example.org"><button>Add</button></form>
      {#each excluded as site (site)}
        <button onclick={() => { excluded = excluded.filter(value => value !== site); }}>Remove {site}</button>
      {/each}
      <label for="retention">Retention for imported visits and screenshot pruning</label>
      <p>Imported visits are shown within this period. Screenshots are only pruned when you confirm in Overview.</p>
      <select id="retention" bind:value={retention}><option value={7}>7 days</option><option value={14}>14 days</option><option value={30}>30 days</option></select>
      <button onclick={() => { void go(4); }}>Next</button>
      <button onclick={() => { void go(2); }}>Back</button>
    {:else}
      <h1 bind:this={heading} tabindex="-1">Pin Earlier so it’s easy to find.</h1>
      <p>{import.meta.env.BROWSER === 'firefox' ? 'Open the Extensions menu and pin Earlier to your toolbar.' : 'Open the puzzle-piece menu and click the pin beside Earlier.'}</p>
      <p>Start opens your timeline and saves these settings. It does not start taking screenshots.</p>
      <button disabled={busy} onclick={start}>Start Visual Timeline</button>
      <button disabled={busy} onclick={() => { void go(3); }}>Back</button>
    {/if}
  {/if}
  <p role="status">{status}</p>
</main>

<style>
  :global(html) { color-scheme: light dark; font: 100% system-ui, sans-serif; }
  :global(body) { margin: 0; }
  main { max-width: 34rem; margin: 3rem auto; padding: 0 1.25rem; }
  .eyebrow, .step { letter-spacing: .12em; font-size: .8rem; font-weight: 650; }
  p { line-height: 1.6; }
  button, input, select { font: inherit; }
  button { padding: .5rem .75rem; margin: .5rem .4rem .5rem 0; cursor: pointer; }
  label, input[type='range'] { display: block; margin: .65rem 0; }
  input[type='range'] { width: 100%; }
  .sample { background-size: 1200% 100%; background-repeat: no-repeat; aspect-ratio: 8 / 5; border-radius: 1rem; }
  :focus-visible { outline: 3px solid #4289a6; outline-offset: 4px; }
</style>
