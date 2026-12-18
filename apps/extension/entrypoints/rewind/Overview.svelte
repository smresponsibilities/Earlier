<script lang="ts">
  import { isHistoryCleared, isPackageSender } from '../../media/sender';
  import { onMount, onDestroy, tick } from 'svelte';
  import { exportMetadata, importMetadata } from './backup';
  import { SearchIndex } from '../../../../packages/core/src/search';
  import { classify } from '../../../../packages/core/src/chaptering';
  import { browser } from 'wxt/browser';
  import { cluster, dayKey, safeOrigin, type Moment, type Block } from './model';
  import { load, localFrame, deleteFrames, groupFrames, saveEdit, setSegmentPin, pruneLocalCaptures, configuredRetention, checkVaultMaintenance, type Edit } from './data';

  const { startupMaintenance }: { startupMaintenance: Promise<{missingCount:number;skipped:boolean} | undefined> } = $props();
  let startupState = $state<'pending'|'completed'|'throttled'|'unavailable'>('pending');
  let diagnosisEpoch = 0;
  let missingFiles = $state(false);
  let moments = $state<Moment[]>([]);
  let days = $state<string[]>([]);
  let pins = $state<Record<string, boolean>>({});
  const isPinned = (b: Block) => b.segment ? Boolean(pins[b.segment]) : Boolean(edits[b.id]?.pinned);
  let edits = $state<Record<string, Edit>>({});
  let day = $state('');
  let query = $state('');
  let organized = $state(false);
  let pinnedOnly = $state(false);
  let count = $state(24);
  let selected = $state('');
  let step = $state(0);
  let ready = $state(false);
  let requestDay: (value?: string) => void = () => {};
  let status = $state('');
  let pruning = $state(false);
  let packing = $state(false);
  let reelAbort: AbortController | undefined;
  onDestroy(() => reelAbort?.abort());
  async function exportReel(block: Block) {
    if (!block.segment || packing) return;
    const segment = block.segment;
    const ids = block.moments.flatMap(moment => moment.frame && moment.segment === segment ? [moment.frame] : []);
    if (ids.length < 2 || ids.length !== block.moments.length || ids.length > 120) return;
    reelAbort = new AbortController();
    const { signal } = reelAbort;
    packing = true;
    status = 'Preparing WebM locally…';
    try {
      const { exportSegmentReel } = await import('./reel');
      await exportSegmentReel(segment, ids, signal, (blob) => {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'earlier-segment.webm';
        document.body.append(link);
        try { link.click(); } finally {
          link.remove();
          window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
        }
      });
      status = 'WebM handed to the browser to save.';
    } catch (error) {
      if (!signal.aborted) {
        const safe = new Set(['Selection changed','Unsupported reel selection','Reel input exceeds bounds',
          'A saved image is not a WebP','WebM encoding unavailable','Could not encode and verify a VP9 WebM in this browser',
          'Saved screenshots changed during export','Codec unsupported','No video track','Missing decoded frame','Decoded frame timestamp mismatch']);
        const detail = error instanceof Error && safe.has(error.message) ? error.message
          : error instanceof DOMException && error.name === 'NotFoundError' ? 'Missing saved payload' : 'Reel export failed';
        console.warn('[earlier-webm] '+detail);
      }
      status = signal.aborted ? 'Export canceled.' : 'Could not export this segment as verified WebM. Saved screenshots were not changed.';
    }
    finally { packing = false; reelAbort = undefined; }
  }
  let backingUp = $state(false);
  async function downloadBackup() {
    if (backingUp) return;
    backingUp = true;
    try {
      const url = URL.createObjectURL(await exportMetadata());
      const link = document.createElement('a');
      link.href = url;
      link.download = 'earlier-metadata-v1.json';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      status = 'Metadata backup prepared.';
    } catch { status = 'Could not export metadata. Only exact site exclusions are supported, and backups are limited to 10 MiB.'; }
    finally { backingUp = false; }
  }
  async function restoreBackup(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = '';
    if (!file || backingUp || !window.confirm('Add site exclusions, apply labels that match saved screenshots, and pin matches? Existing screenshots and history are not imported.')) return;
    backingUp = true;
    try {
      const r = await importMetadata(file);
      status = r.partial
        ? 'Added ' + r.added + ' exclusions. Capture labels and pins were not applied; you can retry safely.'
        : 'Imported metadata: ' + r.added + ' exclusions added, ' + r.labels + ' labels and ' + r.pins + ' pins matched, ' + r.unmatched + ' unmatched.';
      requestDay(day);
    } catch { status = 'Could not import metadata. Check that the file is an Earlier v1 JSON backup no larger than 10 MiB.'; }
    finally { backingUp = false; }
  }
  async function prune() {
    if (pruning) return;
    pruning = true;
    status = '';
    try {
      const retentionDays = await configuredRetention();
      if (!retentionDays) { status = 'Choose a retention period in setup before pruning screenshots.'; return; }
      if (!window.confirm('Permanently remove up to five oldest unpinned screenshot segments? This removes captures older than ' + retentionDays + ' days or trims unpinned captures when screenshot storage exceeds 512 MiB. Imported visits are not changed.')) return;
      stopPlayback();
      cancelAnimationFrame(raf);
      diagnosisEpoch += 1;
      const result = await pruneLocalCaptures(retentionDays);
      missingFiles = result.missingCount > 0;
      status = result.invalidByteAccounting ? 'Screenshot storage metadata is invalid. No saved segments were pruned.' : result.missingCount ? 'Some capture files are missing. No saved segments were pruned.' :
        'Screenshot segments pruned: ' + result.segmentsPruned + '.';
      requestDay(day);
    } catch { status = 'Storage maintenance did not finish. Refresh before checking what remains.'; }
    finally { pruning = false; }
  }
  let canvas: HTMLCanvasElement | undefined = $state();
  let detail: HTMLElement | undefined = $state();
  let overviewHeading: HTMLElement | undefined = $state();
  // When an async edit removes its own control, restore focus without stealing
  // it from anyone who has already moved elsewhere.
  async function restoreEditFocus(trigger: HTMLButtonElement) {
    if (document.activeElement !== trigger) return;
    await tick();
    if (!trigger.isConnected && document.activeElement === document.body) {
      (active ? detail : overviewHeading)?.focus();
    }
  }
  const blocks = $derived(cluster(moments.filter(m => dayKey(m.ts) === day)));
  const title = (b: Block) => edits[b.id]?.title || new URL(b.origin).hostname;
  const bucket = (b: Block) => classify({id: b.id, at: b.start, day, dwellMs:b.end-b.start, tabId:0, url:b.origin, title:title(b)});
  const matchingBlocks = $derived(blocks.filter(b => !pinnedOnly || isPinned(b)));
  const search = $derived.by(() => {
    const index = new SearchIndex();
    for (const b of matchingBlocks) index.upsert({id:b.id, day, title:title(b), url:b.origin, pinned:isPinned(b), bucket:bucket(b)});
    return index;
  });
  const matches = $derived.by(() => {
    if (!query.trim()) return matchingBlocks;
    const byId = new Map(matchingBlocks.map(b => [b.id,b]));
    return search.search(query.trim(), {limit: matchingBlocks.length}).flatMap(h => {
      const block = byId.get(h.id);
      return block ? [block] : [];
    });
  });
  const shown = $derived(matches.slice(0, count));
  const lanes = $derived(organized ? [...new Set(shown.map(bucket))] : ['Timeline']);
  const active = $derived(blocks.find(b => b.id === selected));
  const frame = $derived(active?.moments[step]?.frame);
  let imageState = $state('');
  let raf = 0;
  let playback = $state<number | undefined>();
  let speed = $state(4);
  function stopPlayback() {
    if (playback !== undefined) window.clearInterval(playback);
    playback = undefined;
  }
  function play(block: Block) {
    if (playback !== undefined) { stopPlayback(); return; }
    if (step >= block.moments.length - 1) step = 0;
    playback = window.setInterval(() => {
      if (selected !== block.id || step >= block.moments.length - 1) { stopPlayback(); return; }
      step += 1;
      if (step === block.moments.length - 1) stopPlayback();
    }, 1000 / speed);
  }
  function canEditGroups(b: Block) { return b.moments.every(m => m.frame && m.segment === b.segment); }
  function mergeNeighbor(b: Block) {
    const next = blocks[blocks.findIndex(x => x.id === b.id) + 1];
    return next && canEditGroups(next) && next.segment === b.segment && next.origin === b.origin ? next : undefined;
  }
  async function regroup(b: Block, split: boolean, trigger: HTMLButtonElement) {
    if (!canEditGroups(b)) return;
    const next = split ? undefined : mergeNeighbor(b);
    if (split && (step <= 0 || step >= b.moments.length) || !split && !next) return;
    const selectedMoments = split ? b.moments.slice(step) : [...b.moments,...(next?.moments ?? [])];
    const ids = selectedMoments.flatMap(m => m.frame ? [m.frame] : []);
    const set = new Set(ids);
    const group = crypto.randomUUID();
    try {
      await groupFrames(ids, group);
      moments = moments.map(m => m.frame && set.has(m.frame) ? {...m, group} : m);
      const target = blocks.find(x => x.moments[0]?.frame === ids[0]);
      if (target) select(target, false);
      status = split ? 'Split the overview segment.' : 'Merged the overview segments.';
      await restoreEditFocus(trigger);
    } catch { status = 'Could not update the overview segments.'; }
  }
  async function deleteMoment(block: Block, trigger: HTMLButtonElement) {
    const frameId = block.moments[step]?.frame;
    if (!frameId || !window.confirm('Permanently delete this saved screenshot? This does not change your browser history.')) return;
    stopPlayback();
    try {
      await deleteFrames([frameId]);
      const token = ++diagnosisEpoch;
      const checkWarning = missingFiles || startupState === 'pending';
      moments = moments.filter(m => m.frame !== frameId);
      step = Math.max(0, step - 1);
      requestDay(day);
      status = 'Saved screenshot deleted.';
      await restoreEditFocus(trigger);
      if (checkWarning) {
        try {
          const report = await checkVaultMaintenance();
          if (token === diagnosisEpoch) missingFiles = report.missingCount > 0;
        } catch {
          if (token === diagnosisEpoch) status = 'Saved screenshot deleted. Could not refresh the storage warning.';
        }
      }
    } catch { status = 'Could not delete the saved screenshot.'; }
  }
  async function restoreSites(block: Block) {
    const urls = [...new Set(block.moments.map(m => safeOrigin(m.origin)).filter((url): url is string => Boolean(url)))];
    if (!urls.length || (urls.length > 12 && !window.confirm('Open ' + urls.length + ' saved site origins in a new window?'))) return;
    try { await browser.windows.create({url: urls}); status = 'Opened saved sites in a new window.'; }
    catch { status = 'Could not restore the saved sites.'; }
  }
  const time = (ts: number) => new Date(ts).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

  onMount(() => {
    let alive = true;
    const initialDiagnosisEpoch = diagnosisEpoch;
    void startupMaintenance.then(report => {
      if (!alive) return;
      startupState = !report ? 'unavailable' : report.skipped ? 'throttled' : 'completed';
      if (initialDiagnosisEpoch === diagnosisEpoch) missingFiles = (report?.missingCount ?? 0) > 0;
    });
    let epoch = 0;
    requestDay = value => {
      const generation = ++epoch;
      void load(value).then(result => {
        if (!alive || generation !== epoch) return;
        moments = result.moments;
        days = result.days;
        edits = result.edits;
        pins = result.pins;
        day = result.day;
        ready = true;
      }).catch(() => {
        if (alive && generation === epoch) { status = 'Could not open local storage.'; ready = true; }
      });
    };
    requestDay();
    const clearImports = () => {
      moments = moments.filter(m => m.frame);
      requestDay(day);
    };
    const revoked = (p: {permissions?: string[]}) => { if (p.permissions?.includes('history')) clearImports(); };
    const cleared = (message: unknown, sender: {id?: string}) => {
      if (isPackageSender(sender, browser.runtime.id, browser.runtime.getURL(''), 'package') && isHistoryCleared(message)) clearImports();
    };
    browser.permissions.onRemoved.addListener(revoked);
    browser.runtime.onMessage.addListener(cleared);
    return () => {
      alive = false;
      stopPlayback();
      cancelAnimationFrame(raf);
      browser.permissions.onRemoved.removeListener(revoked);
      browser.runtime.onMessage.removeListener(cleared);
    };

  });
  $effect(() => {
    const node = canvas;
    const id = frame;
    if (!node) return;
    const ctx = node.getContext('2d');
    ctx?.clearRect(0, 0, node.width, node.height);
    imageState = id ? 'Loading saved image…' : 'No screenshot for this moment.';
    if (!id || !ctx) return;
    let current = true;
    void localFrame(id).then(async file => {
      if (!current || !file) { if (current) imageState = 'Saved image unavailable.'; return; }
      const bitmap = await createImageBitmap(file);
      try {
        if (!current) return;
        const scale = Math.min(node.width / bitmap.width, node.height / bitmap.height);
        const w = bitmap.width * scale, h = bitmap.height * scale;
        ctx.drawImage(bitmap, (node.width - w) / 2, (node.height - h) / 2, w, h);
        imageState = '';
      } finally { bitmap.close(); }
    }).catch(() => { if (current) imageState = 'Saved image unavailable.'; });
    return () => { current = false; };
  });

  function select(b: Block, focus: boolean) {
    stopPlayback();
    cancelAnimationFrame(raf);
    selected = b.id; step = 0;
    if (focus) void tick().then(() => detail?.focus());
  }
  function selectDay(value: string) { stopPlayback(); cancelAnimationFrame(raf); day = value; count = 24; selected = ''; step = 0; requestDay(value); }
  function scrub(event: PointerEvent, block: Block) {
    if (playback !== undefined || event.pointerType !== 'mouse' || !block.moments.some(m => m.frame)) return;
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    if (!box.width) return;
    const index = Math.max(0, Math.min(block.moments.length - 1, Math.floor((event.clientX - box.left) / box.width * block.moments.length)));
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => { selected = block.id; step = index; });
  }
  async function edit(b: Block, patch: Edit) {
    try { await saveEdit(b.id, patch); edits = {...edits, [b.id]: {...edits[b.id], ...patch}}; status = 'Overview saved.'; }
    catch { status = 'Could not save the edit.'; }
  }
  async function togglePin(b: Block) {
    const pinned = !isPinned(b);
    if (!b.segment) return edit(b, {pinned});
    try { await setSegmentPin(b.segment, pinned); pins = {...pins, [b.segment]:pinned}; status = 'Overview saved.'; }
    catch { status = 'Could not save the vault pin.'; }
  }
  async function openSite(raw: string) {
    const origin = safeOrigin(raw);
    if (!origin) return;
    try { await browser.tabs.create({url: origin}); }
    catch { status = 'Could not open the saved site.'; }
  }
  const position = (ts: number) => {
    const d = new Date(ts);
    return (d.getHours() * 60 + d.getMinutes()) / 14.4;
  };
  const width = (b: Block) => Math.max(0.4, position(b.end) - position(b.start));
</script>
<main data-startup-maintenance={startupState}>
  <header><p class="kicker">EARLIER / LOCAL BROWSER HISTORY</p><h1 bind:this={overviewHeading} tabindex="-1">Overview</h1>
    <p>Review saved captures and imported visits. Earlier keeps the site origin, not the exact page.</p>
    <button disabled={!ready || pruning || backingUp} onclick={prune}>Prune local screenshots</button>
    <section aria-label="Metadata backup">
      <h2>Metadata backup</h2>
      <p>Export site exclusions, your screenshot labels and pins. The file may contain private labels or excluded site names, but no screenshots or browsing history. Labels and pins only restore when the corresponding captures already exist.</p>
      <button disabled={!ready || backingUp || pruning} onclick={downloadBackup}>Export metadata backup</button>
      <label>Import metadata backup <input type="file" accept=".json,application/json" disabled={!ready || backingUp || pruning} onchange={e => restoreBackup(e.currentTarget)}></label>
    </section>
  </header>
  {#if missingFiles}<p role="alert">Some saved screenshot files are missing. Earlier has not removed any saved segments.</p>{/if}
  {#if !ready}<p>Opening local storage…</p>
  {:else if days.length === 0}<p>No saved moments yet.</p><a href="./welcome.html">Open setup</a>
  {:else}
    <div class="toolbar">
      <label>Day <select aria-label="Day" value={day} onchange={e => selectDay(e.currentTarget.value)}>{#each days as date}<option value={date}>{date}</option>{/each}</select></label>
      <button aria-pressed={!organized} onclick={() => {organized = false;}}>Timeline</button>
      <button aria-pressed={organized} onclick={() => {organized = true;}}>Organized</button>
      <label>Filter by site or label <input type="search" bind:value={query} oninput={() => {count = 24;}}></label>
      <label><input type="checkbox" bind:checked={pinnedOnly}> Pinned</label>
    </div>
    <div class="ribbon" role="group" aria-label="Day ribbon">
      {#each blocks as b (b.id)}<button aria-label={time(b.start) + ' · ' + title(b)} style:left={Math.min(position(b.start), 99.6) + '%'} style:width={Math.min(width(b), 100-position(b.start)) + '%'} onclick={() => select(b, true)}></button>{/each}
    </div>
    <p class="clock"><span>00:00</span><span>12:00</span><span>24:00</span></p>
    <div class="grid">
      <div>
        {#if !shown.length}<p>No matching segments.</p>{/if}
        {#each lanes as lane (lane)}
          <section><h2>{lane}</h2>
            {#each shown.filter(b => !organized || bucket(b) === lane) as b (b.id)}
              <button class="card" aria-pressed={selected === b.id} onclick={() => select(b, true)} onpointermove={e => scrub(e, b)}>
                <strong>{title(b)}{isPinned(b) ? ' · Pinned' : ''}</strong>
                <span>{time(b.start)} · {b.moments.length} {b.moments.length === 1 ? 'moment' : 'moments'}</span>
              </button>
            {/each}
          </section>
        {/each}
        {#if shown.length < matches.length}<button onclick={() => {count += 24;}}>Show more</button>{/if}
      </div>
      <section class="detail" bind:this={detail} tabindex="-1" aria-label="Segment details">
        {#if active}
          {@const block = active}
          <h2>{title(block)}</h2>
          <canvas bind:this={canvas} width="960" height="540" aria-label="Local screenshot"></canvas>
          {#if imageState}<p>{imageState}</p>{/if}
          <p>{time(block.moments[step]?.ts ?? block.start)}</p>
          {#if block.moments.length > 1}<label>Moment <input aria-valuetext={time(block.moments[step]?.ts ?? block.start)} type="range" min="0" max={block.moments.length - 1} bind:value={step} oninput={stopPlayback}></label>
            <button onclick={() => play(block)}>{playback === undefined ? 'Play saved moments' : 'Pause playback'}</button>
            <label>Moments per second <select bind:value={speed} onchange={stopPlayback}>{#each [2, 4, 8, 16] as rate}<option value={rate}>{rate}</option>{/each}</select></label>
          {/if}
          <form onsubmit={e => {e.preventDefault(); const value = new FormData(e.currentTarget).get('title'); if (typeof value === 'string') void edit(block, {title: value.trim().slice(0, 100)});}}>
            <label>Label <input name="title" maxlength="100" value={title(block)}></label><button type="submit">Rename</button>
          </form>
          <button onclick={() => void togglePin(block)}>{isPinned(block) ? 'Unpin segment' : 'Pin segment'}</button>
          {#if canEditGroups(block) && step > 0}<button onclick={e => void regroup(block, true, e.currentTarget)}>Split at selected moment</button>{/if}
          {#if canEditGroups(block) && mergeNeighbor(block)}<button onclick={e => void regroup(block, false, e.currentTarget)}>Merge with next</button>{/if}
          {#if block.moments[step]?.frame}<button onclick={e => void deleteMoment(block, e.currentTarget)}>Delete selected screenshot</button>{/if}
          {#if canEditGroups(block) && block.moments.length >= 2 && block.moments.length <= 120}
            <button disabled={packing} onclick={() => void exportReel(block)}>Export segment reel (.webm)</button>
            {#if packing}<button onclick={() => reelAbort?.abort()}>Cancel reel export</button>{/if}
            <p>Exported video is a separate copy on disk. Deleting captures in Earlier does not delete that copy.</p>
          {/if}
          <button onclick={() => void openSite(block.origin)}>Open saved site</button>
          <button onclick={() => void restoreSites(block)}>Restore saved sites in a new window</button>
        {:else}<p>Select a segment to inspect its saved moments.</p>{/if}
      </section>
    </div>
  {/if}
  <p role="status">{status}</p>
</main>
<style>
  :global(body){margin:0;background:#f4f0e7;color:#26221c;font:16px system-ui,sans-serif}
  main{max-width:1200px;margin:auto;padding:2rem} h1{font-size:3rem;margin:.3rem 0}
  .kicker{font-size:.8rem;letter-spacing:.14em;font-weight:750}
  .toolbar,form{display:flex;align-items:center;flex-wrap:wrap;gap:.7rem;margin:1rem 0}
  input,button,select{font:inherit} button,select,input:not([type=checkbox]):not([type=range]){padding:.5rem;border:1px solid #655d4d;border-radius:.4rem;background:#fffdf8;color:inherit}
  button{cursor:pointer} button[aria-pressed=true]{background:#294e43;color:white} .ribbon{position:relative;height:1rem;background:#dbd1bd;border-radius:6px;overflow:hidden}
  .ribbon button{position:absolute;height:100%;background:#48695b;border:0;padding:0;border-radius:2px}.ribbon button:focus-visible{outline:2px solid #ffedb1;outline-offset:-2px;z-index:1}.clock{display:flex;justify-content:space-between;font-size:.75rem}
  .grid{display:grid;grid-template-columns:minmax(12rem,1fr) minmax(0,2fr);gap:1rem;align-items:start}
  .detail{position:sticky;top:1rem;border:1px solid #b6ab98;border-radius:.75rem;padding:1rem;background:#fffdf8}
  .card{display:flex;justify-content:space-between;gap:.8rem;text-align:start;width:100%;margin:.4rem 0}
  canvas{display:block;width:100%;height:auto;background:#242b28;border-radius:.4rem} :focus-visible{outline:3px solid #9f421c;outline-offset:3px}
  @media(max-width:760px){main{padding:1rem}.grid{grid-template-columns:1fr}.detail{position:static}}
</style>
