<script lang="ts">
  import { onDestroy } from 'svelte';
  import { resolveActiveTab } from './active-tab';
  import { browser } from 'wxt/browser';
  import { t } from '../../../../packages/ui/src/i18n';
  import { IMPORT_LIMIT, parseImport, safeSite, siteMonogram } from './import';
  import { planRestore, planSweep, mergeShelf } from './restore-plan';
  import { makeVaultClient } from '../../media/vault-client';
  import { DIRECTORY, openVault, readFrame, type Frame } from '../../../../packages/storage/src/vault.ts';

  const KEY = 'earlier-site-recovery-v1';
  type Shelf = { sites: string[]; pinned: true };
  type Scope = {kind:'forgetRecent'; after:number; before:number} | {kind:'wipeDomain'; domain:string};
  type Pending = {kind:'pinShelf'; sites:string[]} | {kind:'clearShelf'} | Scope
    | {kind:'restoreSites'; sites:string[]}
    | {kind:'sweep'; closeIds:number[]; sites:string[]; preserved:{id:number;label:string;pinned:boolean}[]};

  let status = $state('');
  let preview = $state('');
  let confirmDisabled = $state(true);
  let busy = $state(false);
  let sweepTabs = $state<{close: string[]; preserved: {id: number; label: string; pinned: boolean}[]} | null>(null);
  let stripVisible = $state(false);
  let stripStatus = $state('');
  let sliderValue = $state('0');
  let sliderMax = $state('0');
  let sliderDisabled = $state(true);
  let canvas: HTMLCanvasElement | undefined = $state();
  let picker: HTMLInputElement | undefined = $state();
  let format: HTMLSelectElement | undefined = $state();

  let pending: Pending | undefined, generation = 0;
  let stripRows: Frame[] = [], stripOrigin = '', drawId = 0;
  const safeErrors = new Set([
    t('popup_err_no_site'), t('popup_err_site_removed'), t('popup_err_site_preview'),
    t('popup_err_file_size'), t('popup_err_no_sites'), t('popup_err_shelf_full'),
    t('popup_err_sweep'), t('popup_err_sweep_verify'),
  ]);

  async function active(): Promise<string> {
    const tab = await resolveActiveTab();
    const site = safeSite(tab?.url);
    if (!site) throw new Error(t('popup_err_no_site'));
    return site;
  }
  async function read(): Promise<Shelf> {
    const raw = (await browser.storage.local.get(KEY))[KEY] as Shelf | undefined;
    return { sites: Array.isArray(raw?.sites) ? raw.sites.map(safeSite).filter((x): x is string => x !== undefined).slice(0, 100) : [], pinned: true };
  }
  async function paint() {
    const id = ++drawId, row = stripRows[Number(sliderValue)], ctx = canvas?.getContext('2d');
    if (!ctx || !canvas) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!row) return;
    if (await active() !== stripOrigin) throw new Error(t('popup_err_site_preview'));
    const db = await openVault();
    try {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY);
      const file = await readFrame(db, dir, row.id);
      if (!file) { if (id === drawId) stripStatus = t('popup_strip_gone'); return; }
      const bitmap = await createImageBitmap(file);
      try {
        if (id !== drawId || await active() !== stripOrigin) return;
        const scale = Math.min(canvas.width / bitmap.width, canvas.height / bitmap.height);
        const w = bitmap.width * scale, h = bitmap.height * scale;
        ctx.drawImage(bitmap, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
        stripStatus = t('popup_strip_showing', Number(sliderValue) + 1, stripRows.length);
      } finally { bitmap.close(); }
    } finally { db.close(); }
  }
  function hideStrip() {
    ++drawId;
    stripVisible = false; stripRows = [];
    canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
  }
  const navigation = (_: number, change: {status?: string; url?: string}) => { if (change.url !== undefined || change.status === 'loading') hideStrip(); };
  $effect(() => {
    browser.tabs.onUpdated.addListener(navigation);
    browser.tabs.onActivated.addListener(hideStrip);
    browser.windows.onFocusChanged.addListener(hideStrip);
    const pagehide = () => hideStrip();
    window.addEventListener('pagehide', pagehide, { once: true });
    return () => {
      browser.tabs.onUpdated.removeListener(navigation);
      browser.tabs.onActivated.removeListener(hideStrip);
      browser.windows.onFocusChanged.removeListener(hideStrip);
      window.removeEventListener('pagehide', pagehide);
    };
  });
  onDestroy(() => { hideStrip(); });

  let shelfSites = $state<string[]>([]);
  async function render() {
    const saved = await read();
    shelfSites = saved.sites;
  }
  const cancel = () => { ++generation; pending = undefined; preview = ''; sweepTabs = null; confirmDisabled = true; };
  const propose = (value: Pending, text: string) => { pending = value; preview = text; confirmDisabled = false; };
  async function run(action: () => Promise<void>) {
    busy = true;
    try { await action(); }
    catch (error) { status = error instanceof Error && safeErrors.has(error.message) ? error.message : t('popup_err_generic'); }
    finally { busy = false; }
  }
  function button(label: string, action: () => Promise<void>) {
    const onclick = (event: MouseEvent) => {
      if (!event.isTrusted || busy) return;
      void run(action);
    };
    return { label, onclick };
  }
  const confirmAction = async () => {
    const value = pending;
    if (!value) return;
    cancel();
    if (value.kind === 'pinShelf') {
      if (!navigator.locks) throw new Error(t('popup_err_lock'));
      await navigator.locks.request(KEY, async () => {
        const prior = await read();
        const next: Shelf = {sites: [...new Set([...prior.sites, ...value.sites])], pinned: true};
        if (next.sites.length > 100) throw new Error(t('popup_err_shelf_full'));
        await browser.storage.local.set({[KEY]: next});
        if (JSON.stringify((await read()).sites) !== JSON.stringify(next.sites)) throw new Error(t('popup_err_readback'));
      });
      await render();
      status = t('popup_done_pin');
    } else if (value.kind === 'clearShelf') {
      if (!navigator.locks) throw new Error(t('popup_err_lock'));
      await navigator.locks.request(KEY, async () => {
        await browser.storage.local.remove(KEY);
        if ((await read()).sites.length) throw new Error(t('popup_err_clear_verify'));
      });
      await render();
      status = t('popup_done_clear');
    } else if (value.kind === 'restoreSites') {
      try {
        await browser.windows.create({url: value.sites});
        status = t('popup_done_restore', value.sites.length);
      } catch { status = t('popup_status_restore_failed'); }
    } else if (value.kind === 'sweep') {
      // T-10 Parachute ordering: the recovery record is written and verified
      // above the lock before any tab close is attempted. The active tab,
      // pinned tabs and unreadable tabs were already excluded from closeIds.
      if (!navigator.locks) throw new Error(t('popup_err_lock'));
      await navigator.locks.request(KEY, async () => {
        const prior = await read();
        let next: Shelf;
        try {
          next = {sites: mergeShelf(prior.sites, value.sites), pinned: true};
        } catch { throw new Error(t('popup_err_shelf_full')); }
        await browser.storage.local.set({[KEY]: next});
        if (JSON.stringify((await read()).sites) !== JSON.stringify(next.sites)) throw new Error(t('popup_err_sweep_verify'));
      });
      await render();
      const results = await Promise.allSettled(value.closeIds.map(id => browser.tabs.remove(id)));
      const closed = results.filter(entry => entry.status === 'fulfilled').length;
      const failed = results.length - closed;
      status = t('popup_done_sweep', value.sites.length, closed, failed);
    } else {
      if (value.kind === 'wipeDomain' && new URL(await active()).hostname !== value.domain) throw new Error(t('popup_err_site_removed'));
      hideStrip();
      const vault = makeVaultClient();
      try {
        const count = await vault.request(value);
        status = t('popup_done_delete', String(count));
      } finally { vault.close(); }
    }
  };
  const buttons = [
    button(t('popup_cancel_preview'), async () => cancel()),
    button(t('popup_preview_clear'), async () => {
      cancel(); propose({kind: 'clearShelf'}, t('popup_confirm_clear'));
    }),
    button(t('popup_show_saves'), async () => {
      hideStrip();
      const origin = await active(), db = await openVault();
      try {
        // Bounded newest-first lookup without reading every frame or opening another writer.
        const rows = await new Promise<Frame[]>((resolve, reject) => {
          const index = db.transaction('frames').objectStore('frames').index('by_day_ts');
          const request = index.openCursor(null, 'prev');
          const selected: Frame[] = [];
          let scanned = 0;
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor || selected.length >= 8 || scanned++ >= 500) {resolve(selected); return;}
            const row = cursor.value as Frame;
            // Raw-reclaimed rows (T-35) have no raw file left; the strip reads
            // raw stills only, so skip reel-backed frames instead of failing.
            if (safeSite(row.url) === origin && row.file) selected.push(row);
            cursor.continue();
          };
        });
        if (await active() !== origin) throw new Error(t('popup_err_site_preview'));
        stripRows = rows; stripOrigin = origin;
        sliderMax = String(Math.max(0, rows.length - 1)); sliderValue = '0'; sliderDisabled = rows.length < 2;
        stripStatus = rows.length ? t('popup_strip_opening') : t('popup_strip_none');
        stripVisible = true;
        if (rows.length) await paint();
      } finally { db.close(); }
    }),
    button(t('popup_preview_pin'), async () => {
      cancel();
      const site = await active();
      propose({kind: 'pinShelf', sites: [site]}, t('popup_confirm_pin', site));
    }),
    button(t('popup_preview_forget'), async () => {
      cancel();
      const before = Date.now();
      propose({kind: 'forgetRecent', after: before - 900_000, before}, t('popup_confirm_forget'));
    }),
    button(t('popup_preview_wipe'), async () => {
      cancel();
      const domain = new URL(await active()).hostname;
      propose({kind: 'wipeDomain', domain}, t('popup_confirm_wipe', domain));
    }),
    button(t('popup_preview_import'), async () => {
      cancel();
      const current = generation, file = picker?.files?.[0];
      if (!file || file.size > IMPORT_LIMIT) throw new Error(t('popup_err_file_size'));
      const chosen = (format?.value ?? 'onetab') as Parameters<typeof parseImport>[1];
      const result = parseImport(await file.text(), chosen);
      if (current !== generation) return;
      if (!result.sites.length) throw new Error(t('popup_err_no_sites'));
      propose({kind: 'pinShelf', sites: result.sites}, t('popup_confirm_import', result.sites.length, result.ignored));
    }),
    // Restoring opens one deduplicated window from the shelf (T-10); the
    // preview/confirm step covers the >12-tab confirmation requirement.
    button(t('popup_restore_sites'), async () => {
      cancel();
      const saved = await read();
      const plan = planRestore(saved.sites);
      if (!plan.sites.length) throw new Error(t('popup_err_no_sites'));
      propose({kind: 'restoreSites', sites: plan.sites}, t('popup_confirm_restore', plan.sites.length));
    }),
    button(t('popup_sweep_preview'), async () => {
      cancel();
      const win = await browser.windows.getCurrent();
      if (!win.id || win.type !== 'normal' || win.incognito === true) throw new Error(t('popup_err_sweep'));
      const tabs = await browser.tabs.query({windowId: win.id});
      const activeId = tabs.find(entry => entry.active)?.id;
      const plan = planSweep(tabs.map(entry => ({id: entry.id ?? -1, pinned: entry.pinned, url: entry.url, title: entry.title})), activeId);
      if (!plan.closeIds.length) throw new Error(t('popup_err_sweep'));
      sweepTabs = {close: plan.recordSites, preserved: plan.preserved};
      propose({kind: 'sweep', closeIds: plan.closeIds, sites: plan.recordSites, preserved: plan.preserved},
        t('popup_confirm_sweep', plan.recordSites.length, plan.closeIds.length));
    }),
  ];
  const quickForget = buttons.find(entry => entry.label === t('popup_preview_forget'));
  const formatOptions: [string, string][] = [
    ['onetab', t('popup_import_onetab')],
    ['session-json', t('popup_import_session_json')],
    ['session-csv', t('popup_import_session_csv')],
    ['toby', t('popup_import_toby')],
  ];
  $effect(() => {
    void render().catch(() => { status = t('popup_err_read'); });
    picker?.addEventListener('change', cancel);
    format?.addEventListener('change', cancel);
    return () => {
      picker?.removeEventListener('change', cancel);
      format?.removeEventListener('change', cancel);
    };
  });
</script>

<section aria-label={t('popup_recovery_aria')}>
  <h2>{t('popup_recovery_title')}</h2>
  <p>{t('popup_recovery_note')}</p>
  <input bind:this={picker} type="file" accept=".txt,.csv,.json" aria-label={t('popup_import_aria')}>
  <select bind:this={format} aria-label={t('popup_format_aria')}>
    {#each formatOptions as [value, label] (value)}<option value={value}>{label}</option>{/each}
  </select>
  <div>
    {#each buttons as entry (entry.label)}
      <button type="button" disabled={busy} data-quick-forget={entry === quickForget ? '' : undefined} onclick={entry.onclick}>{entry.label}</button>
      {' '}
    {/each}
  </div>
  <p>{preview}</p>
  <button type="button" disabled={busy || confirmDisabled} onclick={() => void run(confirmAction)}>{t('popup_confirm')}</button>
  {#if sweepTabs}
    <ul aria-label={t('popup_sweep_list_aria')}>
      {#each sweepTabs.close as site (site)}<li>{site}</li>{/each}
      {#each sweepTabs.preserved as kept (kept.id)}
        <li>{kept.label || t('popup_sweep_tab_unknown')}{kept.pinned ? ' (' + t('popup_sweep_tab_pinned') + ')' : ''}</li>
      {/each}
    </ul>
  {/if}
  <p role="status">{status}</p>
  <section hidden={!stripVisible}>
    <label>{t('popup_strip_label')}
      <input type="range" min="0" max={sliderMax} step="1" bind:value={sliderValue} disabled={sliderDisabled}
        oninput={() => { void paint().catch(() => { stripStatus = t('popup_strip_error'); }); }}>
    </label>
    <p role="status">{stripStatus}</p>
    <canvas bind:this={canvas} width="192" height="108" aria-label={t('popup_strip_canvas_aria')}></canvas>
  </section>
  <ul>
    {#each shelfSites as site (site)}
      <li>
        <span class="site-monogram" aria-hidden="true">{siteMonogram(site)}</span>
        <a href={site} target="_blank" rel="noopener noreferrer">{site}</a>
      </li>
    {:else}
      {t('popup_shelf_empty')}
    {/each}
  </ul>
</section>