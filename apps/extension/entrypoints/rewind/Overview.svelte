<script lang="ts">
  import { isHistoryCleared, isPackageSender } from '../../media/sender';
  import { onMount, onDestroy, tick } from 'svelte';
  import { exportMetadata, importMetadata } from './backup';
  import { makeVaultClient } from '../../media/vault-client';
  import { loadOnboarding } from '../welcome/state';
  import { dayMs } from '../welcome/history';
  import { TopicOrganizer } from '../../../../packages/core/src/chaptering';
  import { browser } from 'wxt/browser';
  import '../../../../packages/ui/src/tokens.css';
  import BrandMark from '../../../../packages/ui/src/BrandMark.svelte';
  import { cluster, dayKey, safeOrigin, hostnameOf, type Moment, type Block } from './model';
  import { t } from '../../../../packages/ui/src/i18n';
  import { summarizerAvailability, buildSummaryInput, summarizeOnDevice, type SummarizerAvailability } from '../../media/summarizer';
  import { load, localFrame, deleteFrames, groupFrames, saveEdit, setSegmentPin, setHiddenDomains, setStoragePrefs, pruneLocalCaptures, configuredRetention, checkVaultMaintenance, inspectCompaction, loadCompactionStrip, loadSegmentForSummary, loadSegmentText, saveSegmentSummary, type Edit } from './data';
  import { startIdleCompaction, type IdleCompaction } from './compaction-queue';
  import { AUTO_CAPTURE_KEY, createAutoCaptureState, validAllowlistRule, type AutoCaptureState } from '../../media/auto-capture';

  // Tier 2 in-app settings (T-37B): enable/disable, cadence, allowlist-only,
  // allowlist editing and the last 50 privacy decision reasons live inside
  // Overview. permissions.request stays bound to this package page's direct
  // user gesture; the background storage.onChanged listener re-schedules
  // capture the moment the state key changes.
  const autoPort = createAutoCaptureState({
    get: key => browser.storage.local.get(key).then(map => map[key]),
    set: (key, value) => browser.storage.local.set({ [key]: value }).then(() => undefined),
    request: grant => browser.permissions.request({ origins: [...grant.origins], permissions: [...grant.permissions] as ('alarms' | 'idle')[] }).then(result => result === true),
    contains: origins => browser.permissions.contains({ origins: [...origins] }),
    clearAlarms: async () => { await browser.alarms?.clearAll().catch(() => undefined); },
  });
  let autoState = $state<AutoCaptureState>({ enabled: false, cadenceSeconds: 10, allowlistOnly: false, allow: [] });
  let autoHealth = $state<'ok' | 'missing'>('missing');
  let autoError = $state('');
  let autoAllowDraft = $state('');
  let captureLog = $state<{ ts: number; reason: string }[]>([]);
  async function refreshAuto() {
    autoState = await autoPort.load();
    autoHealth = await browser.permissions.contains({ origins: ['http://*/*', 'https://*/*'] }) ? 'ok' : 'missing';
  }
  async function refreshCaptureLog() {
    const stored = (await browser.storage.session.get('earlier-capture-log'))['earlier-capture-log'];
    captureLog = Array.isArray(stored) ? stored as { ts: number; reason: string }[] : [];
  }
  async function enableTier2() {
    autoError = '';
    try {
      const { state } = await autoPort.enable({
        cadenceSeconds: autoState.cadenceSeconds, allowlistOnly: autoState.allowlistOnly, allow: autoState.allow,
      });
      autoState = state;
      await refreshAuto();
    } catch { autoError = t('overview_tier2_error'); }
  }
  async function disableTier2() {
    autoError = '';
    try { autoState = await autoPort.disable(); } catch { autoError = t('overview_tier2_error'); }
  }
  async function patchAutoState(patch: Partial<AutoCaptureState>) {
    autoError = '';
    const next = { ...autoState, ...patch };
    autoState = next;
    await browser.storage.local.set({ [AUTO_CAPTURE_KEY]: next });
  }
  async function addAllowRule() {
    autoError = '';
    try {
      const rule = validAllowlistRule(autoAllowDraft);
      if (!autoState.allow.includes(rule)) await patchAutoState({ allow: [...autoState.allow, rule] });
      autoAllowDraft = '';
    } catch { autoError = t('overview_tier2_rule_invalid'); }
  }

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
  let searchInput = $state<HTMLInputElement>();
  let organized = $state(false);
  let pinnedOnly = $state(false);
  let count = $state(24);
  let selected = $state('');
  let step = $state(0);
  let ready = $state(false);
  let requestDay: (value?: string) => Promise<void> = async () => {};
  let status = $state('');
  let pruning = $state(false);
  let compaction: IdleCompaction | undefined;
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
    status = t('overview_status_reel_preparing');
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
      status = t('overview_status_reel_done');
    } catch (error) {
      if (!signal.aborted) {
        const safe = new Set(['Selection changed','Unsupported reel selection','Reel input exceeds bounds',
          'A saved image is not a WebP','WebM encoding unavailable','Could not encode and verify a VP9 WebM in this browser',
          'Saved screenshots changed during export','Codec unsupported','No video track','Missing decoded frame','Decoded frame timestamp mismatch']);
        const detail = error instanceof Error && safe.has(error.message) ? error.message
          : error instanceof DOMException && error.name === 'NotFoundError' ? 'Missing saved payload' : 'Reel export failed';
        console.warn('[earlier-webm] '+detail);
      }
      status = signal.aborted ? t('overview_status_reel_canceled') : t('overview_status_reel_failed');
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
      status = t('overview_status_backup_done');
    } catch { status = t('overview_status_backup_failed'); }
    finally { backingUp = false; }
  }
  async function restoreBackup(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = '';
    if (!file || backingUp || !window.confirm(t('overview_confirm_import'))) return;
    backingUp = true;
    try {
      const r = await importMetadata(file);
      status = r.partial
        ? t('overview_status_import_partial', r.added)
        : t('overview_status_import_done', r.added, r.labels, r.pins, r.unmatched ?? 0);
      requestDay(day);
    } catch { status = t('overview_status_import_failed'); }
    finally { backingUp = false; }
  }
  async function prune() {
    if (pruning) return;
    pruning = true;
    status = '';
    try {
      const retentionDays = await configuredRetention();
      if (!retentionDays) { status = t('overview_status_no_retention'); return; }
      if (!window.confirm(t('overview_confirm_prune', retentionDays))) return;
      stopPlayback();
      cancelAnimationFrame(raf);
      diagnosisEpoch += 1;
      const result = await pruneLocalCaptures(retentionDays);
      compaction?.pause();
      missingFiles = result.missingCount > 0;
      status = result.invalidByteAccounting ? t('overview_status_prune_invalid') : result.missingCount ? t('overview_status_prune_missing') :
        t('overview_status_pruned', result.segmentsPruned);
      requestDay(day);
    } catch { status = t('overview_status_prune_failed'); }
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
  let hidden = $state<string[]>([]);
  const title = (b: Block) => edits[b.id]?.title || b.moments.find(m => m.title)?.title || new URL(b.origin).hostname;
  const toCoreSegment = (b: Block) => ({
    id: b.id, title: title(b), pinned: isPinned(b),
    frames: b.moments.map(m => ({id:m.id, at:m.ts, day:dayKey(m.ts), dwellMs:0, tabId:0, url:m.origin, title:m.title ?? title(b)})),
    detours: [],
  });
  const matchingBlocks = $derived(blocks.filter(b => !pinnedOnly || isPinned(b)).filter(b => !hidden.includes(hostnameOf(b.origin))));
  const blockById = $derived(new Map(matchingBlocks.map(b => [b.id, b] as const)));
  const shown = $derived(matchingBlocks.slice(0, count));
  // Topic buckets color the ribbon and the Theater bar; computed for the
  // whole filtered day so Timeline and Organized agree.
  const bucketByBlock = $derived(new Map(new TopicOrganizer().organize(matchingBlocks.map(toCoreSegment)).flatMap(lane => lane.segments.map(s => [s.id, lane.bucket] as const))));
  const bucketSlug = (bucket: string) => bucket.replace(/[^a-z]+/gi, '-').toLowerCase();
  type SearchHitRow = { id: string; day: string; ts?: number; score: number; snippet: string; url: string; title: string };
  let crossDay = $state<SearchHitRow[]>([]);
  let searching = $state(false);
  let searchEpoch = 0;
  // Search runs against the persistent cross-day index in the vault worker and
  // merges imported history visits in memory only; visits never enter shards.
  $effect(() => {
    const trimmed = query.trim();
    const terms = trimmed + (pinnedOnly && trimmed ? ' pinned:true' : '');
    if (!terms) { crossDay = []; searching = false; return; }
    const epoch = ++searchEpoch;
    const timer = window.setTimeout(() => {
      void (async () => {
        searching = true;
        try {
          const client = makeVaultClient();
          let rows: SearchHitRow[];
          try { rows = await client.request({ kind:'search', query: terms, limit: 40 }) as SearchHitRow[]; }
          finally { client.close(); }
          if (epoch !== searchEpoch) return;
          try {
            if (await browser.permissions.contains({ permissions: ['history'] })) {
              const saved = await loadOnboarding();
              const retention = (saved?.retentionDays ?? 14) * dayMs;
              const now = Date.now();
              const words = terms.toLowerCase().split(/\s+/).filter(word => word && !word.includes(':'));
              const captured = new Set(rows.map(row => row.day + ':' + safeOrigin(row.url)));
              for (const visit of saved?.history ?? []) {
                if (rows.length >= 60 || !Number.isFinite(visit.ts) || visit.ts < now - retention || visit.ts > now) continue;
                const origin = safeOrigin(visit.origin);
                if (!origin || captured.has(dayKey(visit.ts) + ':' + origin)) continue;
                if (!words.some(word => origin.toLowerCase().includes(word))) continue;
                rows = [...rows, { id: 'visit:' + visit.origin + ':' + visit.ts, day: dayKey(visit.ts), ts: visit.ts,
                  score: 0, snippet: origin, url: origin, title: hostnameOf(origin) }];
              }
            }
          } catch { /* History merging is best-effort; capture results stand. */ }
          if (epoch === searchEpoch) crossDay = rows;
        } catch { if (epoch === searchEpoch) { crossDay = []; } }
        finally { if (epoch === searchEpoch) searching = false; }
      })();
    }, 180);
    return () => { window.clearTimeout(timer); };
  });
  // Organized mode groups similar segments into the six topic lanes; the
  // Standup export runs the same organizer over every matching block.
  const organizedLanes = $derived(organized ? new TopicOrganizer().organize(shown.map(toCoreSegment)) : []);
  const standupLanes = $derived(new TopicOrganizer().organize(matchingBlocks.map(toCoreSegment)));
  function standupMarkdown(): string {
    const lines: string[] = [];
    for (const lane of standupLanes) {
      lines.push('## ' + lane.bucket);
      for (const segment of lane.segments) {
        const block = matchingBlocks.find(b => b.id === segment.id);
        if (!block) continue;
        const minutes = Math.max(1, Math.round((block.end - block.start) / 60000));
        lines.push('- ' + time(block.start) + '–' + time(block.end) + ' ' + title(block) + ' (' + minutes + ' min) — ' + block.origin);
        for (const detour of block.detours)
          lines.push('  - ' + time(detour.ts) + ' ' + (detour.title ?? hostnameOf(detour.origin)) + ' — ' + detour.origin);
      }
    }
    return lines.join('\n');
  }
  async function copyStandup() {
    try { await navigator.clipboard.writeText(standupMarkdown()); status = t('overview_status_standup_copied'); }
    catch { status = t('overview_status_clipboard'); }
  }
  // Bounded ImageBitmap LRU: full frames and sprite strips share one budget,
  // and every eviction closes the bitmap.
  const bitmaps = new Map<string, ImageBitmap>();
  const BITMAP_LIMIT = 28;
  const strips = new Map<string, Promise<{ bitmap: ImageBitmap; tiles: readonly number[] } | undefined>>();
  function rememberBitmap(key: string, bitmap: ImageBitmap) {
    bitmaps.delete(key);
    bitmaps.set(key, bitmap);
    while (bitmaps.size > BITMAP_LIMIT) {
      const oldest = bitmaps.keys().next().value;
      if (oldest === undefined) break;
      bitmaps.get(oldest)?.close();
      bitmaps.delete(oldest);
    }
  }
  async function bitmapFor(key: string, load: () => Promise<Blob | undefined>): Promise<ImageBitmap | undefined> {
    const cached = bitmaps.get(key);
    if (cached) { bitmaps.delete(key); bitmaps.set(key, cached); return cached; }
    const file = await load();
    if (!file) return undefined;
    const bitmap = await createImageBitmap(file);
    rememberBitmap(key, bitmap);
    return bitmap;
  }
  async function stripFor(segmentId: string) {
    let pending = strips.get(segmentId);
    if (!pending) {
      pending = (async () => {
        const blob = await loadCompactionStrip(segmentId);
        if (!blob) return undefined;
        const bitmap = await createImageBitmap(blob);
        rememberBitmap('strip:' + segmentId, bitmap);
        const row = await inspectCompaction(segmentId);
        return row ? { bitmap, tiles: row.spriteFrames } : undefined;
      })().catch(() => undefined);
      strips.set(segmentId, pending);
    }
    return pending;
  }
  onDestroy(() => { closeTheater(); cancelAnimationFrame(raf); cancelAnimationFrame(hoverFrame); for (const bitmap of bitmaps.values()) bitmap.close(); bitmaps.clear(); });
  // Keep thumbnail work bounded, even when Show more reveals the rest of the day.
  const thumbnailFrames = $derived.by(() => {
    const candidates = new Map<string, string>();
    for (const block of shown) {
      const id = block.moments.find(moment => moment.frame)?.frame;
      if (id) candidates.set(block.id, id);
      if (candidates.size >= 12) break;
    }
    return candidates;
  });
  let thumbnailQueue = Promise.resolve();
  function previewThumbnail(node: HTMLCanvasElement, id: string) {
    let epoch = 0;
    function render(frameId: string) {
      const token = ++epoch;
      node.hidden = true;
      const context = node.getContext('2d');
      if (!context) return;
      thumbnailQueue = thumbnailQueue.then(async () => {
        if (token !== epoch) return;
        const bitmap = await bitmapFor('frame:' + frameId, () => localFrame(frameId));
        if (token !== epoch || !bitmap) return;
        context.clearRect(0, 0, node.width, node.height);
        context.drawImage(bitmap, 0, 0, node.width, node.height);
        node.hidden = false;
      }).catch(() => { /* Keep the monogram when a saved preview cannot be read. */ });
    }
    render(id);
    return { update: render, destroy: () => { ++epoch; } };
  }
  function monogram(block: Block) {
    const hostname = new URL(block.origin).hostname.replace(/^www\./u, '');
    return Array.from(hostname)[0]?.toUpperCase() ?? '•';
  }

  const active = $derived(blocks.find(b => b.id === selected));
  async function hideDomain(block: Block, trigger: HTMLButtonElement) {
    const host = hostnameOf(block.origin);
    if (hidden.includes(host)) return;
    stopPlayback();
    try {
      await setHiddenDomains([...hidden, host]);
      hidden = [...hidden, host];
      status = t('overview_status_hidden', host);
      await restoreEditFocus(trigger);
    } catch { status = t('overview_status_hidden_failed'); }
  }
  async function unhideDomain(host: string) {
    try {
      await setHiddenDomains(hidden.filter(value => value !== host));
      hidden = hidden.filter(value => value !== host);
      status = t('overview_status_unhidden', host);
    } catch { status = t('overview_status_hidden_failed'); }
  }
  // Storage Health & Diagnostics (T-35).
  type Health = { usage?: number; quota?: number; persisted?: boolean;
    rawFrames?: number; reelFrames?: number; compactedSegments?: number;
    lastMaintenance?: { completedAt: number; missingCount: number; stale?: boolean } };
  let health = $state<Health>();
  let autoPrune = $state(false), reclaimRaw = $state(false);
  async function refreshHealth() {
    try {
      const [estimate, persisted, counts] = await Promise.all([
        navigator.storage.estimate?.() ?? {} as StorageEstimate,
        navigator.storage.persisted?.() ?? false,
        (async () => {
          const client = makeVaultClient();
          try { return await client.request({ kind: 'health' }) as Health; } finally { client.close(); }
        })(),
      ]);
      health = { usage: estimate.usage, quota: estimate.quota, persisted, ...counts };
    } catch { status = t('overview_status_health_failed'); }
  }
  async function verifyRepair() {
    try {
      const client = makeVaultClient();
      try {
        const result = await client.request({ kind: 'repair' }) as { pruned: number; missing: string[]; invalidByteAccounting: boolean };
        status = t('overview_status_repaired', result.pruned, result.missing.length) +
          (result.invalidByteAccounting ? t('overview_status_bytes_invalid') : '');
      } finally { client.close(); }
      await refreshHealth();
    } catch { status = t('overview_status_repair_failed'); }
  }
  async function requestPersistence() {
    try {
      const granted = await (navigator.storage.persist?.() ?? false);
      status = granted ? t('overview_status_persist_granted') : t('overview_status_persist_declined');
      await refreshHealth();
    } catch { status = t('overview_status_persist_failed'); }
  }
  async function toggleStoragePref(key: 'autoPrune' | 'reclaimRaw', value: boolean) {
    try {
      await setStoragePrefs({ [key]: value });
      if (key === 'autoPrune') autoPrune = value; else reclaimRaw = value;
      status = key === 'autoPrune'
        ? (value ? t('overview_status_autoprune_on') : t('overview_status_autoprune_off'))
        : (value ? t('overview_status_reclaim_on') : t('overview_status_reclaim_off'));
    } catch { status = t('overview_status_pref_failed'); }
  }
  // Optional on-device summaries (T-18/T-36): text metadata only, strictly
  // behind the popup opt-in, and the model runs locally via feature detection.
  let summaries = $state<Record<string, string>>({});
  let summariesOptIn = $state(false);
  let summarizing = $state(false);
  let summarizerState = $state<SummarizerAvailability | 'checking'>('checking');
  const summarizerReady = $derived(summariesOptIn && summarizerState === 'available');
  async function summarizeBlock(block: Block) {
    if (!summarizerReady || summarizing || !block.segment) return;
    summarizing = true;
    status = t('overview_status_summarizing');
    try {
      const [segment, textItems] = await Promise.all([loadSegmentForSummary(block.segment), loadSegmentText(block.segment)]);
      if (!segment) { status = t('overview_status_summarize_failed'); return; }
      const result = await summarizeOnDevice(buildSummaryInput(textItems));
      if (!result.ok) {
        status = result.reason === 'unavailable' || result.reason === 'downloadable' || result.reason === 'downloading' || result.reason === 'unsupported'
          ? t('overview_summarizer_unavailable') : t('overview_status_summarize_failed');
        if (result.reason === 'downloadable' || result.reason === 'downloading') summarizerState = result.reason;
        return;
      }
      await saveSegmentSummary(segment, result.text);
      summaries = {...summaries, [block.segment]: result.text};
      status = t('overview_status_summarized');
    } catch { status = t('overview_status_summarize_failed'); }
    finally { summarizing = false; }
  }
  const frame = $derived(active?.moments[step]?.frame);
  let imageState = $state('');
  let raf = 0;
  let playback = $state<number | undefined>();
  function stopPlayback() {
    if (playback !== undefined) window.clearInterval(playback);
    playback = undefined;
  }
  function timelineKeys(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const target = event.target;
    if (target instanceof Element && target.closest('input,select,textarea,[contenteditable="true"],dialog,details')) return;
    if (event.altKey && event.key === '/') {
      event.preventDefault();
      searchInput?.focus();
      return;
    }
    if (!active || !detail?.contains(target as Node | null)) return;
    if (event.altKey && event.key.toLowerCase() === 'p') {
      event.preventDefault();
      void togglePin(active);
    } else if (!event.altKey && (event.key === 'ArrowLeft' || event.key === ',' )) {
      event.preventDefault();
      playerStep(-1);
    } else if (!event.altKey && (event.key === 'ArrowRight' || event.key === '.')) {
      event.preventDefault();
      playerStep(1);
    } else if (!event.altKey && (event.key === 'j' || event.key === 'J')) {
      event.preventDefault();
      playerJump(-10_000);
    } else if (!event.altKey && (event.key === 'l' || event.key === 'L')) {
      event.preventDefault();
      playerJump(10_000);
    } else if (!event.altKey && (event.key === 'k' || event.key === 'K')) {
      event.preventDefault();
      togglePlayerPlay();
    } else if (!event.altKey && event.key === 'Home') {
      event.preventDefault();
      seekToEntry(playerMoments[0]);
    } else if (!event.altKey && event.key === 'End') {
      event.preventDefault();
      seekToEntry(playerMoments.at(-1));
    } else if (!event.altKey && event.key === ' ') {
      event.preventDefault();
      togglePlayerPlay();
    }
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
      status = split ? t('overview_status_split') : t('overview_status_merged');
      await restoreEditFocus(trigger);
    } catch { status = t('overview_status_regroup_failed'); }
  }
  async function deleteMoment(block: Block, trigger: HTMLButtonElement) {
    const frameId = block.moments[step]?.frame;
    if (!frameId || !window.confirm(t('overview_confirm_delete'))) return;
    stopPlayback();
    try {
      await deleteFrames([frameId]);
      const token = ++diagnosisEpoch;
      const checkWarning = missingFiles || startupState === 'pending';
      moments = moments.filter(m => m.frame !== frameId);
      step = Math.max(0, step - 1);
      requestDay(day);
      status = t('overview_status_deleted');
      // Deletion pauses any in-flight idle compaction immediately.
      compaction?.pause();
      await restoreEditFocus(trigger);
      if (checkWarning) {
        try {
          const report = await checkVaultMaintenance();
          if (token === diagnosisEpoch) missingFiles = report.missingCount > 0;
        } catch {
          if (token === diagnosisEpoch) status = t('overview_status_deleted_no_check');
        }
      }
    } catch { status = t('overview_status_delete_failed'); }
  }
  async function restoreSites(block: Block) {
    const urls = [...new Set(block.moments.map(m => safeOrigin(m.origin)).filter((url): url is string => Boolean(url)))];
    if (!urls.length || (urls.length > 12 && !window.confirm(t('overview_confirm_restore', urls.length)))) return;
    try { await browser.windows.create({url: urls}); status = t('overview_status_restored'); }
    catch { status = t('overview_status_restore_failed'); }
  }
  const time = (ts: number) => new Date(ts).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  // Full-day Theater: every moment of the filtered day in time order, with
  // idle gaps longer than two minutes shown as explicit banners.
  type TheaterStep = { block: Block; index: number; moment: Moment } | { gap: string };
  const theaterSteps = $derived.by(() => {
    const steps: TheaterStep[] = [];
    let previous: Moment | undefined;
    for (const b of shown) for (const moment of b.moments) {
      if (previous && moment.ts - previous.ts >= 120000)
        steps.push({ gap: t('overview_idle_gap', Math.max(1, Math.round((moment.ts - previous.ts) / 60000))) });
      steps.push({ block: b, index: b.moments.indexOf(moment), moment });
      previous = moment;
    }
    return steps;
  });
  const theaterCurrent = $derived.by(() => {
    const entry = theaterSteps[theaterPos];
    return entry && !('gap' in entry) ? entry : undefined;
  });
  let theater = $state(false);
  let theaterPos = $state(0);
  let theaterGapText = $state('');
  let theaterSpeed = $state(4);
  let theaterTimer: number | undefined;
  function theaterTick() {
    const next = theaterPos + 1;
    if (next >= theaterSteps.length) { closeTheater(); return; }
    const entry = theaterSteps[next];
    if (entry && 'gap' in entry) {
      theaterGapText = entry.gap;
      if (!skipGaps) {
        // Skip-idle-gaps off: hold on the gap banner for a bounded beat, then
        // advance past the gap exactly once so the hold cannot re-arm itself
        // on the same entry forever.
        if (theaterGapHold === undefined)
          theaterGapHold = window.setTimeout(() => {
            theaterGapHold = undefined;
            theaterPos = next;
            theaterGapText = '';
            theaterTick();
          }, 2000);
        return;
      }
    } else theaterGapText = '';
    theaterPos = next;
    if (entry && !('gap' in entry)) { select(entry.block, false); step = entry.index; }
  }
  function startTheater() {
    stopPlayback();
    closeTheater();
    theater = true;
    theaterPos = -1;
    theaterGapText = '';
    theaterTimer = window.setInterval(theaterTick, 1000 / theaterSpeed);
    theaterTick();
  }
  function closeTheater() {
    if (theaterTimer !== undefined) window.clearInterval(theaterTimer);
    theaterTimer = undefined;
    if (theaterGapHold !== undefined) { window.clearTimeout(theaterGapHold); theaterGapHold = undefined; }
    theater = false;
    theaterGapText = '';
  }
  function setTheaterSpeed(rate: number) {
    theaterSpeed = rate;
    if (theater && theaterTimer !== undefined) {
      window.clearInterval(theaterTimer);
      theaterTimer = window.setInterval(theaterTick, 1000 / rate);
    }
  }
  // T-37C hero video player: the whole filtered day plays and scrubs like one
  // continuous recording. playerMoments flattens every matching block into a
  // time-ordered program; the unified scrub bar seeks by wall clock, the
  // floating filmstrip preview rides sprite strips + the 28-bitmap LRU, and
  // the transport drives Space/K, J/L (±10s) and ,/. (frame step).
  let skipGaps = $state(true);
  let theaterGapHold: number | undefined;
  type PlayerEntry = { block: Block; index: number; moment: Moment };
  const playerMoments = $derived.by(() => {
    const list: PlayerEntry[] = [];
    for (const b of matchingBlocks) for (const [index, moment] of b.moments.entries()) list.push({ block: b, index, moment });
    return list.sort((a, b) => a.moment.ts - b.moment.ts || (a.moment.id < b.moment.id ? -1 : 1));
  });
  const playerIndex = $derived.by(() => {
    const current = active?.moments[step];
    return current ? Math.max(0, playerMoments.findIndex(entry => entry.moment === current)) : -1;
  });
  const dayBounds = $derived.by(() => {
    if (!day) return { start: 0, end: 86_400_000 };
    const [y, m, d] = day.split('-').map(Number);
    const start = new Date(y!, (m ?? 1) - 1, (d ?? 1)!, 0, 0, 0, 0).getTime();
    return { start, end: start + 86_400_000 };
  });
  const dayPosition = (ts: number) => Math.max(0, Math.min(99.8, ((ts - dayBounds.start) / (dayBounds.end - dayBounds.start)) * 100));
  const playerClock = $derived.by(() => {
    const ts = active?.moments[step]?.ts;
    return ts ? new Date(ts).toLocaleTimeString(undefined, { hour12: false }) : '--:--:--';
  });
  const playerGaps = $derived.by(() => {
    const marks: { at: number; minutes: number }[] = [];
    let previous: Moment | undefined;
    for (const entry of playerMoments) {
      if (previous && entry.moment.ts - previous.ts >= 120000)
        marks.push({ at: dayPosition((previous.ts + entry.moment.ts) / 2), minutes: Math.max(1, Math.round((entry.moment.ts - previous.ts) / 60000)) });
      previous = entry.moment;
    }
    return marks;
  });
  function seekToEntry(entry: PlayerEntry | undefined) {
    if (!entry) return;
    stopPlayback();
    cancelAnimationFrame(raf);
    selected = entry.block.id;
    step = entry.index;
  }
  function playerStep(delta: number) {
    if (!playerMoments.length) return;
    const next = Math.max(0, Math.min(playerMoments.length - 1, (playerIndex < 0 ? 0 : playerIndex) + delta));
    seekToEntry(playerMoments[next]);
  }
  function playerJump(deltaMs: number) {
    const current = active?.moments[step];
    if (!current) return;
    const target = current.ts + deltaMs;
    let best: PlayerEntry | undefined;
    let bestDiff = Infinity;
    for (const entry of playerMoments) {
      const diff = Math.abs(entry.moment.ts - target);
      if (diff < bestDiff) { bestDiff = diff; best = entry; }
    }
    seekToEntry(best);
  }
  function togglePlayerPlay() { if (theater) closeTheater(); else startTheater(); }
  // Hover filmstrip preview: floating frame + exact timecode + title + domain
  // + topic chip above the cursor; compacted segments slice the cached sprite
  // strip (zero extra OPFS reads) and raw frames ride the shared LRU.
  let playerHover = $state<{ x: number; entry: PlayerEntry } | undefined>();
  let hoverEpoch = 0;
  let hoverCanvas: HTMLCanvasElement | undefined = $state();
  let hoverFrame = 0;
  function nearestEntry(fraction: number): PlayerEntry | undefined {
    const ts = dayBounds.start + fraction * 86_400_000;
    let nearest: PlayerEntry | undefined;
    let bestDiff = Infinity;
    for (const entry of playerMoments) {
      const diff = Math.abs(entry.moment.ts - ts);
      if (diff < bestDiff) { bestDiff = diff; nearest = entry; }
    }
    return nearest;
  }
  function playerHoverMove(event: PointerEvent) {
    if (event.buttons & 1) return;
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    if (!box.width || !playerMoments.length) return;
    const fraction = Math.max(0, Math.min(0.9999, (event.clientX - box.left) / box.width));
    const epoch = ++hoverEpoch;
    const at = fraction * 100;
    cancelAnimationFrame(hoverFrame);
    hoverFrame = requestAnimationFrame(() => {
      const nearest = nearestEntry(fraction);
      if (epoch !== hoverEpoch || !nearest) return;
      playerHover = { x: at, entry: nearest };
    });
  }
  function playerHoverLeave() { hoverEpoch++; playerHover = undefined; }
  function playerScrub(event: PointerEvent) {
    // Drag or click seeks to the nearest captured moment; plain hover only
    // opens the floating preview.
    if (event.type === 'pointermove' && !(event.buttons & 1)) { playerHoverMove(event); return; }
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    if (!box.width || !playerMoments.length) return;
    const fraction = Math.max(0, Math.min(0.9999, (event.clientX - box.left) / box.width));
    seekToEntry(nearestEntry(fraction));
  }
  $effect(() => {
    const node = hoverCanvas;
    const hover = playerHover;
    if (!node || !hover) return;
    const ctx = node.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, node.width, node.height);
    let current = true;
    void (async () => {
      const block = hover.entry.block;
      const stepInBlock = block.moments.indexOf(hover.entry.moment);
      if (block.segment && block.moments.length >= 12) {
        const strip = await stripFor(block.segment);
        if (!current || !strip) return;
        let tile = 0;
        for (let i = 0; i < strip.tiles.length; i++) if ((strip.tiles[i] ?? 0) <= stepInBlock) tile = i;
        ctx.drawImage(strip.bitmap, tile * 320, 0, 320, 200, 0, 0, node.width, node.height);
        return;
      }
      const id = hover.entry.moment.frame;
      if (!id) return;
      const bitmap = await bitmapFor('frame:' + id, () => localFrame(id));
      if (!current || !bitmap) return;
      const scale = Math.min(node.width / bitmap.width, node.height / bitmap.height);
      ctx.drawImage(bitmap, (node.width - bitmap.width * scale) / 2, (node.height - bitmap.height * scale) / 2, bitmap.width * scale, bitmap.height * scale);
    })().catch(() => undefined);
    return () => { current = false; };
  });
  // Continuous day scrubbing lives on the unified player scrub bar (T-37C);
  // the legacy ribbon scrubber was folded into playerScrub().

  onMount(() => {
    let alive = true;
    const initialDiagnosisEpoch = diagnosisEpoch;
    void summarizerAvailability().then(state => { if (alive) summarizerState = state; });
    void startupMaintenance.then(report => {
      if (!alive) return;
      startupState = !report ? 'unavailable' : report.skipped ? 'throttled' : 'completed';
      if (initialDiagnosisEpoch === diagnosisEpoch) missingFiles = (report?.missingCount ?? 0) > 0;
    });
    let epoch = 0;
    requestDay = value => {
      const generation = ++epoch;
      const done = load(value).then(result => {
        if (!alive || generation !== epoch) return;
        moments = result.moments;
        days = result.days;
        edits = result.edits;
        pins = result.pins;
        hidden = result.hiddenDomains;
        autoPrune = result.storagePrefs.autoPrune;
        reclaimRaw = result.storagePrefs.reclaimRaw;
        summaries = result.summaries;
        summariesOptIn = result.summariesOptIn;
        day = result.day;
        ready = true;
      }).catch(() => {
        if (alive && generation === epoch) { status = t('overview_status_open_failed'); ready = true; }
      });
      return done;
    };
    requestDay();
    compaction = startIdleCompaction();
    // Storage Health opens populated instead of at zero (T-36B). Vault
    // maintenance on Overview open is owned by the startup check in
    // main.ts (start()); a second trigger here would race it and flip the
    // reported state from 'completed' to 'throttled'.
    void refreshHealth();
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
      compaction?.stop();
      browser.permissions.onRemoved.removeListener(revoked);
      browser.runtime.onMessage.removeListener(cleared);
    };

  });
  $effect(() => {
    const node = canvas;
    const id = frame;
    const block = active;
    if (!node) return;
    const ctx = node.getContext('2d');
    if (!id || !ctx) {
      ctx?.clearRect(0, 0, node.width, node.height);
      imageState = id ? '' : t('overview_no_screenshot');
      return;
    }
    // The previous frame stays on the canvas while the next one decodes, and
    // each new frame paints in one raster, so playback never flashes an empty
    // stage between moments (T-37C seamless cross-segment transitions).
    imageState = '';
    let current = true;
    void (async () => {
      // Compacted segments scrub from the cached sprite strip: after the one
      // strip load, hovering performs zero per-frame OPFS reads.
      if (block?.segment && block.moments.length >= 12) {
        const strip = await stripFor(block.segment);
        if (!current) return;
        if (strip) {
          let tile = 0;
          for (let i = 0; i < strip.tiles.length; i++) if ((strip.tiles[i] ?? 0) <= step) tile = i;
          ctx.drawImage(strip.bitmap, tile * 320, 0, 320, 200, 0, 0, node.width, node.height);
          return;
        }
      }
      const bitmap = await bitmapFor('frame:' + id, () => localFrame(id));
      if (!current) return;
      if (!bitmap) { imageState = t('overview_image_unavailable'); return; }
      ctx.fillStyle = getComputedStyle(node).backgroundColor || '#111';
      ctx.fillRect(0, 0, node.width, node.height);
      const scale = Math.min(node.width / bitmap.width, node.height / bitmap.height);
      const w = bitmap.width * scale, h = bitmap.height * scale;
      ctx.drawImage(bitmap, (node.width - w) / 2, (node.height - h) / 2, w, h);
    })();
    return () => { current = false; };
  });

  function select(b: Block, focus: boolean, at = 0) {
    stopPlayback();
    cancelAnimationFrame(raf);
    selected = b.id; step = at;
    if (focus) void tick().then(() => detail?.focus());
  }
  function selectDay(value: string) { stopPlayback(); cancelAnimationFrame(raf); day = value; count = 24; selected = ''; step = 0; return requestDay(value); }
  async function jumpToResult(row: SearchHitRow) {
    if (!days.includes(row.day)) { status = t('overview_status_day_outside'); return; }
    if (row.day !== day) await selectDay(row.day);
    if (row.id.startsWith('visit:')) { status = t('overview_status_visit'); return; }
    const block = blocks.find(b => b.moments.some(m => m.frame === row.id));
    if (block) select(block, true, Math.max(0, block.moments.findIndex(m => m.frame === row.id)));
    else status = t('overview_status_open_day');
  }
  function scrub(event: PointerEvent, block: Block) {
    if (playback !== undefined || event.pointerType !== 'mouse' || !block.moments.some(m => m.frame)) return;
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    if (!box.width) return;
    const index = Math.max(0, Math.min(block.moments.length - 1, Math.floor((event.clientX - box.left) / box.width * block.moments.length)));
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => { selected = block.id; step = index; });
  }
  async function edit(b: Block, patch: Edit) {
    try { await saveEdit(b.id, patch); edits = {...edits, [b.id]: {...edits[b.id], ...patch}}; status = t('overview_status_saved'); }
    catch { status = t('overview_status_edit_failed'); }
  }
  async function togglePin(b: Block) {
    const pinned = !isPinned(b);
    if (!b.segment) return edit(b, {pinned});
    try { await setSegmentPin(b.segment, pinned); pins = {...pins, [b.segment]:pinned}; status = t('overview_status_saved'); }
    catch { status = t('overview_status_pin_failed'); }
  }
  async function openSite(raw: string) {
    const origin = safeOrigin(raw);
    if (!origin) return;
    try { await browser.tabs.create({url: origin}); }
    catch { status = t('overview_status_open_site_failed'); }
  }
  // Scroll restoration helper serialized into the page by scripting.executeScript.
  function restoreScrollRatio(ratio: number) {
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    if (max > 0) window.scrollTo(0, Math.min(max, Math.max(0, ratio * max)));
  }
  async function jumpBack(m: Moment) {
    const origin = safeOrigin(m.origin);
    if (!origin) return;
    try {
      const tab = await browser.tabs.create({url: origin, active: true});
      // Top-of-page captures (scrollRatio 0, preserved since T-36B) need no
      // scroll injection at all.
      if (!m.scrollRatio) { status = t('overview_status_jump_top'); return; }
      // Under Tier 1 there is no Tier 2 host grant, so scroll injection is
      // impossible: disclose clearly instead of failing in the console.
      const granted = await browser.permissions.contains({ origins: [origin + '/'] }).catch(() => false);
      if (!granted) { status = t('overview_status_jump_no_access'); return; }
      const done = await new Promise<number | null>(resolve => {
        const listener = (tabId: number, info: {status?: string}) => {
          if (tabId === tab.id && info.status === 'complete') { browser.tabs.onUpdated.removeListener(listener); resolve(tabId); }
        };
        browser.tabs.onUpdated.addListener(listener);
        setTimeout(() => { browser.tabs.onUpdated.removeListener(listener); resolve(null); }, 15000);
      });
      if (done === null) { status = t('overview_status_scroll_pending'); return; }
      await browser.scripting.executeScript({target: {tabId: done}, func: restoreScrollRatio, args: [m.scrollRatio]});
      status = t('overview_status_jumped');
    } catch { status = t('overview_status_jump_failed'); }
  }
  const position = (ts: number) => {
    const d = new Date(ts);
    return (d.getHours() * 60 + d.getMinutes()) / 14.4;
  };
  const width = (b: Block) => Math.max(0.4, position(b.end) - position(b.start));
</script>
<svelte:window onkeydown={timelineKeys} />
<main data-startup-maintenance={startupState}>
  <header class="page-header">
    <div class="identity">
      <BrandMark />
      <div><p class="kicker">{t('overview_kicker')}</p><h1 bind:this={overviewHeading} tabindex="-1">{t('overview_title')}</h1></div>
    </div>
    <p class="privacy-note">{t('overview_on_device')}</p>
  </header>
  <div class="overview-tools">
    <p>{t('overview_intro')} <a href="./welcome.html">{t('overview_auto_settings')}</a></p>
    <details class="storage">
      <summary>{t('overview_backup_summary')}</summary>
      <div class="storage-content">
        <button disabled={!ready || pruning || backingUp} onclick={prune}>{t('overview_btn_prune')}</button>
        <section aria-label={t('overview_backup_title')}>
          <h2>{t('overview_backup_title')}</h2>
          <p>{t('overview_backup_desc')}</p>
          <button disabled={!ready || backingUp || pruning} onclick={downloadBackup}>{t('overview_btn_export_backup')}</button>
          <label>{t('overview_import_label')} <input type="file" accept=".json,application/json" disabled={!ready || backingUp || pruning} onchange={e => restoreBackup(e.currentTarget)}></label>
        </section>
      </div>
    </details>
    <details class="storage-health" ontoggle={event => { if ((event.currentTarget as HTMLDetailsElement).open) void refreshHealth(); }}>
      <summary>{t('overview_health_summary')}</summary>
      <div class="storage-content">
        <p>{health?.usage !== undefined ? t('overview_health_usage', Math.round((health.usage ?? 0) / 1048576), Math.round((health.quota ?? 0) / 1048576)) + ' ' : ''}{t('overview_health_counts', health?.reelFrames ?? 0, health?.rawFrames ?? 0, health?.compactedSegments ?? 0)}{health?.persisted === false ? t('overview_health_best_effort') : ''}.</p>
        <p>{health?.lastMaintenance ? t('overview_health_maint', new Date(health.lastMaintenance.completedAt).toLocaleString(), health.lastMaintenance.missingCount) + (health.lastMaintenance.stale ? t('overview_health_maint_stale') : '') : t('overview_health_no_maint')}</p>
        <label><input type="checkbox" checked={autoPrune} onchange={e => void toggleStoragePref('autoPrune', e.currentTarget.checked)}> {t('overview_pref_autoprune')}</label>
        <label><input type="checkbox" checked={reclaimRaw} onchange={e => void toggleStoragePref('reclaimRaw', e.currentTarget.checked)}> {t('overview_pref_reclaim')}</label>
        <button onclick={() => void refreshHealth()}>{t('overview_btn_refresh_health')}</button>
        <button onclick={() => void requestPersistence()}>{t('overview_btn_persist')}</button>
        <button onclick={() => void verifyRepair()}>{t('overview_btn_repair')}</button>
      </div>
    </details>
    <details class="storage auto-capture-drawer" ontoggle={event => { if ((event.currentTarget as HTMLDetailsElement).open) { void refreshAuto(); void refreshCaptureLog(); } }}>
      <summary>{t('overview_tier2_summary')}</summary>
      <div class="storage-content">
        <p>{autoState.enabled ? t('overview_tier2_on', autoState.cadenceSeconds) : t('overview_tier2_off')}</p>
        <p>{autoHealth === 'ok' ? t('overview_tier2_health_ok') : t('overview_tier2_health_missing')}</p>
        {#if !autoState.enabled}
          <button onclick={() => void enableTier2()}>{t('overview_tier2_enable')}</button>
        {:else}
          <button onclick={() => void disableTier2()}>{t('overview_tier2_disable')}</button>
          <label>{t('overview_tier2_cadence')}
            <select value={autoState.cadenceSeconds} onchange={e => void patchAutoState({ cadenceSeconds: Number(e.currentTarget.value) as AutoCaptureState['cadenceSeconds'] })}>
              <option value={5}>5s</option><option value={10}>10s</option><option value={30}>30s</option>
            </select>
          </label>
          <label><input type="checkbox" checked={autoState.allowlistOnly} onchange={e => void patchAutoState({ allowlistOnly: e.currentTarget.checked })}> {t('overview_tier2_allowonly')}</label>
          <div class="tier2-allow">
            <label>{t('overview_tier2_allow_add')} <input type="text" bind:value={autoAllowDraft} placeholder="example.com"></label>
            <button onclick={() => void addAllowRule()}>{t('overview_tier2_allow_btn')}</button>
            {#each autoState.allow as rule (rule)}
              <button onclick={() => void patchAutoState({ allow: autoState.allow.filter(existing => existing !== rule) })}>{t('overview_tier2_allow_remove', rule)}</button>
            {/each}
          </div>
        {/if}
        {#if autoError}<p role="alert">{autoError}</p>{/if}
        <section aria-label={t('overview_tier2_log')}>
          <h2>{t('overview_tier2_log')}</h2>
          {#if captureLog.length === 0}<p>{t('overview_tier2_log_empty')}</p>{/if}
          <ul>
            {#each captureLog as entry, index (entry.ts + '-' + index)}
              <li><time datetime={new Date(entry.ts).toISOString()}>{new Date(entry.ts).toLocaleTimeString()}</time> {entry.reason}</li>
            {/each}
          </ul>
          <button onclick={() => void refreshCaptureLog()}>{t('overview_tier2_log_refresh')}</button>
        </section>
      </div>
    </details>
  </div>
  {#if missingFiles}<p role="alert">{t('overview_alert_missing')}</p>{/if}
  {#if !ready}<p>{t('overview_opening')}</p>
  {:else if days.length === 0}<p>{t('overview_empty')}</p><a href="./welcome.html">{t('overview_open_setup')}</a>
  {:else}
    <div class="toolbar">
      <label>{t('overview_day')} <select aria-label={t('overview_day')} value={day} onchange={e => selectDay(e.currentTarget.value)}>{#each days as date}<option value={date}>{date}</option>{/each}</select></label>
      <button aria-pressed={!organized} onclick={() => {organized = false;}}>{t('overview_timeline')}</button>
      <button aria-pressed={organized} onclick={() => {organized = true;}}>{t('overview_organized')}</button>
      <label>{t('overview_filter_label')} <input type="search" bind:this={searchInput} bind:value={query} oninput={() => {count = 24;}}></label>
      <label><input type="checkbox" bind:checked={pinnedOnly}> {t('overview_pinned')}</label>
      <button aria-pressed={theater} onclick={() => { theater ? closeTheater() : startTheater(); }}>{t('overview_theater')}</button>
      <button onclick={() => void copyStandup()}>{t('overview_btn_standup')}</button>
      {#if hidden.length}
        <details class="hidden-domains">
          <summary>{t('overview_hidden_count', hidden.length)}</summary>
          {#each hidden as host (host)}<button onclick={() => void unhideDomain(host)}>{t('overview_show_domain', host)}</button>{/each}
        </details>
      {/if}
    </div>
    {#if !query.trim()}
      <div class="player-scrub-wrap">
        <div class="player-scrub" role="group" aria-label={t('overview_scrub_aria')} onpointerdown={playerScrub} onpointermove={playerScrub} onpointerleave={playerHoverLeave}>
          {#each matchingBlocks as b (b.id)}<button class="chapter" data-bucket={bucketSlug(bucketByBlock.get(b.id) ?? 'Media')} aria-label={t('overview_ribbon_item', time(b.start), title(b))} aria-current={selected === b.id ? 'true' : undefined} style:left={Math.min(position(b.start), 99.6) + '%'} style:width={Math.min(width(b), 100-position(b.start)) + '%'} onclick={() => select(b, true)}></button>{/each}
          {#each playerGaps as gap, gi (gi)}<span class="player-gapmark" style:left={gap.at + '%'} title={t('overview_idle_gap', gap.minutes)} aria-hidden="true"></span>{/each}
          {#if active}<span class="player-head" style:left={dayPosition(active.moments[step]?.ts ?? active.start) + '%'} aria-hidden="true"></span>{/if}
        </div>
        <p class="player-ticks" aria-hidden="true"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>24:00</span></p>
        {#if playerHover}
          <div class="hover-card" style:left={'clamp(6.9rem, ' + playerHover.x + '%, calc(100% - 6.9rem))'} aria-hidden="true">
            <canvas bind:this={hoverCanvas} width="192" height="120"></canvas>
            <p><b>{time(playerHover.entry.moment.ts)}</b> {title(playerHover.entry.block)}</p>
            <p>{hostnameOf(playerHover.entry.block.origin)} <span class="bucket-chip" data-bucket={bucketSlug(bucketByBlock.get(playerHover.entry.block.id) ?? 'Media')}>{bucketByBlock.get(playerHover.entry.block.id) ?? 'Media'}</span></p>
          </div>
        {/if}
      </div>
    {/if}
    <section class="detail" bind:this={detail} tabindex="-1" aria-label={t('overview_details_aria')}>
      {#if active}
        {@const block = active}
        <div class="detail-heading"><div><p class="kicker">{t('overview_kicker_segment')}</p><h2>{title(block)}</h2></div>
          <p class="timecode"><span class="player-clock">{playerClock}</span> {time(block.moments[step]?.ts ?? block.start)}</p>
        </div>
        <div class="stage" class:stage-empty={!frame || Boolean(imageState)}>
          <canvas bind:this={canvas} width="960" height="540" aria-label={t('overview_canvas_aria')}></canvas>
          {#if imageState}<p>{imageState}</p>{/if}
          {#if theater}
            {#if theaterGapText}<p class="theater-gap" role="status">{theaterGapText}</p>{/if}
            <div class="theater-bar">
              <b>{theaterCurrent ? title(theaterCurrent.block) : t('overview_idle_gap_label')}</b>
              <span>{theaterCurrent ? hostnameOf(theaterCurrent.block.origin) + ' · ' + time(theaterCurrent.moment.ts) : ''}</span>
              {#if theaterCurrent}<span class="bucket-chip" data-bucket={bucketSlug(bucketByBlock.get(theaterCurrent.block.id) ?? 'Media')}>{bucketByBlock.get(theaterCurrent.block.id) ?? 'Media'}</span>{/if}
              {#if theaterCurrent?.moment.snippet}<span class="snippet">{theaterCurrent.moment.snippet}</span>{/if}
              {#if theaterCurrent?.moment.scrollRatio !== undefined}
                <button onclick={() => { const m = theaterCurrent?.moment; if (m) void jumpBack(m); }}>{t('overview_jump_back')}</button>
              {/if}
              <button onclick={closeTheater}>{t('overview_exit_theater')}</button>
            </div>
          {/if}
        </div>
        <div class="player-transport" aria-label={t('overview_player_aria')}>
          <button aria-pressed={theater} onclick={togglePlayerPlay}>{theater ? t('overview_pause') : t('overview_play')}</button>
          <button onclick={() => playerStep(-1)} aria-label={t('overview_prev_frame')}>⏮</button>
          <button onclick={() => playerStep(1)} aria-label={t('overview_next_frame')}>⏭</button>
          <button onclick={() => playerJump(-10_000)} aria-label={t('overview_jump_back10')}>J−10s</button>
          <button onclick={() => playerJump(10_000)} aria-label={t('overview_jump_fwd10')}>L+10s</button>
          <label>{t('overview_speed')} <select value={theaterSpeed} onchange={e => setTheaterSpeed(Number(e.currentTarget.value))}>{#each [1, 2, 4, 8, 16] as rate}<option value={rate} selected={rate === theaterSpeed}>{t('overview_speed_x', rate)}</option>{/each}</select></label>
          <label><input type="checkbox" bind:checked={skipGaps}> {t('overview_skip_gaps')}</label>
          <span class="player-readout">{t('overview_frame_xy', playerIndex + 1, playerMoments.length)}</span>
          <button onclick={() => { const m = active?.moments[step]; if (m) void jumpBack(m); }}>{t('overview_jump_back_moment')}</button>
          <button onclick={() => void copyStandup()}>{t('overview_btn_standup')}</button>
        </div>
        <div class="segment-actions">
          <form onsubmit={e => {e.preventDefault(); const value = new FormData(e.currentTarget).get('title'); if (typeof value === 'string') void edit(block, {title: value.trim().slice(0, 100)});}}>
            <label>{t('overview_label')} <input name="title" maxlength="100" value={title(block)}></label><button type="submit">{t('overview_rename')}</button>
          </form>
          <button onclick={() => void togglePin(block)}>{isPinned(block) ? t('overview_unpin') : t('overview_pin')}</button>
          {#if canEditGroups(block) && step > 0}<button onclick={e => void regroup(block, true, e.currentTarget)}>{t('overview_split')}</button>{/if}
          {#if canEditGroups(block) && mergeNeighbor(block)}<button onclick={e => void regroup(block, false, e.currentTarget)}>{t('overview_merge')}</button>{/if}
          {#if block.moments[step]?.frame}<button class="danger" onclick={e => void deleteMoment(block, e.currentTarget)}>{t('overview_delete_selected')}</button>{/if}
          {#if canEditGroups(block) && block.moments.length >= 2 && block.moments.length <= 120}
            <button disabled={packing} onclick={() => void exportReel(block)}>{t('overview_export_reel')}</button>
            {#if packing}<button onclick={() => reelAbort?.abort()}>{t('overview_cancel_reel')}</button>{/if}
            <p>{t('overview_reel_note')}</p>
          {/if}
          <button onclick={() => void openSite(block.origin)}>{t('overview_open_site')}</button>
          <button onclick={e => void hideDomain(block, e.currentTarget)}>{t('overview_hide', hostnameOf(block.origin))}</button>
          <button onclick={() => void restoreSites(block)}>{t('overview_restore')}</button>
          {#if summariesOptIn && block.segment}
            {#if summarizerReady}
              <button disabled={summarizing} onclick={() => void summarizeBlock(block)}>{t('overview_summarize_btn')}</button>
            {:else if summarizerState !== 'checking'}
              <p>{t('overview_summarizer_unavailable')}</p>
            {/if}
            {#if summaries[block.segment]}
              <p class="ai-summary"><b>{t('overview_summary_label')}:</b> {summaries[block.segment]}</p>
            {/if}
          {/if}
        </div>
      {:else}
        <div class="empty-stage"><p class="kicker">{t('overview_kicker_empty')}</p><p>{t('overview_select_hint')}</p></div>
      {/if}
    </section>
    <details class="library" open>
      <summary>{t('overview_library_summary')}</summary>
      <div class="grid">
        <div>
        {#if query.trim()}
          <section aria-label={t('overview_search_title')}>
            <h2>{t('overview_search_title')}</h2>
            {#if !crossDay.length}<p>{searching ? t('overview_searching') : t('overview_no_matches')}</p>{/if}
            {#each crossDay.slice(0, count) as row (row.id)}
              <button class="result" onclick={() => void jumpToResult(row)}>
                <strong>{row.title || hostnameOf(row.url)}{row.score ? '' : t('overview_imported_visit_suffix')}</strong>
                <span>{row.day}{row.ts ? ' · ' + time(row.ts) : ''} · {safeOrigin(row.url)}</span>
                <span class="snippet">{row.snippet}</span>
              </button>
            {/each}
            {#if crossDay.length > count}<button onclick={() => {count += 24;}}>{t('overview_show_more')}</button>{/if}
          </section>
        {:else}
          {#if !shown.length}<p>{t('overview_no_segments')}</p>{/if}
          {#snippet card(b: Block)}
            <button class="card" aria-pressed={selected === b.id} onclick={() => select(b, true)} onpointermove={e => scrub(e, b)}>
              <span class="thumbnail" aria-hidden="true">
                <span>{monogram(b)}</span>
                {#if thumbnailFrames.get(b.id)}
                  <canvas use:previewThumbnail={thumbnailFrames.get(b.id)!} width="112" height="72" hidden></canvas>
                {/if}
              </span>
              <span class="card-copy">
                <strong>{title(b)}{isPinned(b) ? t('overview_pinned_suffix') : ''}</strong>
                <span>{hostnameOf(b.origin)} · {time(b.start)} · {t(b.moments.length === 1 ? 'overview_moment_count_one' : 'overview_moment_count_other', b.moments.length)}</span>
                {#if b.detours.length}
                  <span class="detours">{t(b.detours.length === 1 ? 'overview_detours_one' : 'overview_detours_other', b.detours.length, b.detours.map(d => d.title ?? hostnameOf(d.origin)).join(', '))}</span>
                {/if}
              </span>
            </button>
          {/snippet}
          {#if organized}
            {#each organizedLanes as lane (lane.id)}
              <section><h2>{lane.bucket}</h2>
                {#each lane.segments.map(s => blockById.get(s.id)).filter((b): b is Block => b !== undefined) as b (b.id)}
                  {@render card(b)}
                {/each}
              </section>
            {/each}
          {:else}
            <section><h2>{t('overview_timeline')}</h2>
              {#each shown as b (b.id)}
                {@render card(b)}
              {/each}
            </section>
          {/if}
          {#if shown.length < matchingBlocks.length}<button onclick={() => {count += 24;}}>{t('overview_show_more')}</button>{/if}
        {/if}
      </div>
      </div>
    </details>
  {/if}
  <p role="status">{status}</p>
</main>
<style>
  :global(body){margin:0;font:16px var(--ui)}
  main{--paper:var(--bg);--line:var(--border-strong);--focus:var(--accent);--dark:var(--darkroom-bg);--dark-ink:var(--darkroom-fg);max-width:1200px;margin:auto;padding:0 clamp(1rem,3vw,2rem) 2rem}
  .page-header{display:flex;justify-content:space-between;align-items:center;gap:1rem;position:sticky;top:0;z-index:3;background:var(--paper);min-height:4.3rem;border-bottom:1px solid var(--line)}
  .identity{display:flex;gap:.65rem;align-items:center;min-width:0}
  .identity h1{font-size:1.3rem;line-height:1.1;margin:.2rem 0 0}
  .kicker{font-size:.69rem;letter-spacing:.13em;font-weight:750;margin:0}
  .privacy-note{white-space:nowrap;font-size:.78rem;color:var(--ink-muted)}
  .overview-tools{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:start;gap:1rem;padding:.85rem 0}
  .overview-tools>p{margin:.4rem 0}
  .storage{border:1px solid var(--line);border-radius:.55rem;background:var(--surface);width:max-content;max-width:100%}
  .storage[open]{width:min(28rem,100%)}
  .storage summary{padding:.55rem .8rem;font-weight:675;cursor:pointer}
  .storage-content{padding:.25rem .8rem .8rem;display:grid;gap:.6rem}
  .storage-health{border:1px solid var(--line);border-radius:.55rem;background:var(--surface);width:max-content;max-width:100%}
  .storage-health[open]{width:min(28rem,100%)}
  .storage-health summary{padding:.55rem .8rem;font-weight:675;cursor:pointer}
  .storage-content section{border-top:1px solid var(--line);padding-top:.55rem}
  .storage-content h2{font-size:1rem;margin:.2rem 0}
  .storage-content p{font-size:.86rem;line-height:1.45}
  .storage-content label{display:grid;gap:.25rem;margin-top:.7rem}
  .storage-content input[type=file]{min-width:0;width:100%;box-sizing:border-box}
/* T-37B Tier 2 settings drawer + decision log. */
.tier2-allow{display:flex;flex-wrap:wrap;gap:.4rem;align-items:center}
.tier2-allow label{display:flex;gap:.4rem;align-items:center;margin-top:0}
.tier2-allow input[type=text]{min-width:0;max-width:16rem}
.auto-capture-drawer ul{max-height:11rem;overflow-y:auto;margin:.2rem 0;padding-left:1.1rem;display:grid;gap:.15rem}
.auto-capture-drawer li{font-size:.78rem;line-height:1.35}
  .toolbar,.segment-actions form{display:flex;align-items:center;flex-wrap:wrap;gap:.6rem;margin:0 0 .8rem}
  input,button,select,summary{font:inherit}
  button,select,input:not([type=checkbox]):not([type=range]){padding:.5rem;border:1px solid var(--line);border-radius:.45rem;background:var(--surface);color:var(--ink)}
  button{cursor:pointer}button:disabled{opacity:.65;cursor:not-allowed}
  button[aria-pressed=true]{background:var(--primary-bg);color:var(--primary-fg)}
  .theater-bar{position:absolute;left:0;right:0;bottom:0;display:flex;align-items:center;flex-wrap:wrap;gap:.4rem .7rem;padding:.45rem .6rem;background:color-mix(in srgb, var(--dark) 82%, transparent);color:var(--dark-ink);font-size:.82rem}
  .theater-bar b{overflow-wrap:anywhere}
  .theater-bar .snippet{flex-basis:100%;overflow-wrap:anywhere;color:var(--dark-ink);opacity:.9}
  .theater-bar button{min-height:1.8rem;padding:.15rem .45rem;font-size:.78rem}
  .theater-gap{position:absolute;inset:0;display:grid;place-items:center;margin:0;font:750 1.2rem var(--ui);color:var(--dark-ink);background:color-mix(in srgb, var(--dark) 55%, transparent)}
  .bucket-chip{padding:.1rem .45rem;border-radius:999px;font-size:.72rem;font-weight:700;background:var(--accent-soft);color:var(--ink)}
  .bucket-chip[data-bucket=coding-docs]{background:#7fa3d1}
  .bucket-chip[data-bucket=research]{background:#9c8fd1}
  .bucket-chip[data-bucket=design]{background:#d18fa8}
  .bucket-chip[data-bucket=shopping]{background:#d1b07f}
  .bucket-chip[data-bucket=comms]{background:#7fd1a4}
  .bucket-chip[data-bucket=media]{background:#d17f7f}
  .hidden-domains{display:inline-block}
  .hidden-domains summary{cursor:pointer;font-size:.82rem}
  .hidden-domains button{margin:.2rem .25rem .2rem 0;font-size:.78rem}
  /* T-37C hero video player: unified scrub bar, playhead, gap marks, ticks. */
  .player-scrub-wrap{position:relative;margin:0 0 .4rem}
  .player-scrub{position:relative;height:1.6rem;background:var(--line);border-radius:.45rem;overflow:visible;touch-action:none}
  .player-scrub .chapter{position:absolute;top:0;height:100%;background:var(--ok);border:0;padding:0;border-radius:2px}
  .player-scrub .chapter[data-bucket=coding-docs]{background:#7fa3d1}
  .player-scrub .chapter[data-bucket=research]{background:#9c8fd1}
  .player-scrub .chapter[data-bucket=design]{background:#d18fa8}
  .player-scrub .chapter[data-bucket=shopping]{background:#d1b07f}
  .player-scrub .chapter[data-bucket=comms]{background:#7fd1a4}
  .player-scrub .chapter[data-bucket=media]{background:#d17f7f}
  .player-scrub .chapter[aria-current=true]{background:var(--accent);min-width:.4rem;z-index:1}
  .player-scrub .chapter:focus-visible{outline:2px solid var(--dark-ink);outline-offset:-2px;z-index:1}
  .player-gapmark{position:absolute;top:-3px;bottom:-3px;width:3px;border-radius:2px;background:repeating-linear-gradient(45deg,var(--ink-muted),var(--ink-muted) 2px,transparent 2px,transparent 5px);z-index:1}
  .player-head{position:absolute;top:-6px;bottom:-6px;width:3px;border-radius:2px;background:var(--accent);box-shadow:0 0 0 1px var(--paper);z-index:2}
  .player-ticks{display:flex;justify-content:space-between;font-size:.72rem;margin:.25rem 0 .8rem;color:var(--ink-muted)}
  .hover-card{position:absolute;bottom:calc(100% + .5rem);transform:translateX(-50%);z-index:4;display:grid;gap:.25rem;padding:.45rem;border:1px solid var(--line);border-radius:.5rem;background:var(--surface);box-shadow:0 6px 18px rgba(0,0,0,.18);max-width:13rem;pointer-events:none}
  .hover-card canvas{width:100%;height:auto;border-radius:.35rem;background:var(--dark)}
  .hover-card p{margin:0;font-size:.74rem;line-height:1.35;overflow-wrap:anywhere}
  .hover-card .bucket-chip{font-size:.66rem}
  .player-transport{display:flex;align-items:center;flex-wrap:wrap;gap:.45rem .6rem;margin:.6rem 0 .2rem}
  .player-transport button,.player-transport select{min-height:2rem;padding:.25rem .55rem;font-size:.82rem}
  .player-readout{font-size:.8rem;color:var(--ink-muted);font-variant-numeric:tabular-nums}
  .player-clock{font-variant-numeric:tabular-nums}
  .library{border:1px solid var(--line);border-radius:.75rem;background:var(--surface);margin-top:1rem}
  .library summary{padding:.6rem .85rem;font-weight:675;cursor:pointer}
  .library .grid{padding:0 .85rem .85rem;margin:0}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(15rem,1fr));gap:.75rem;align-items:start}
  .grid h2{overflow-wrap:anywhere}
  .detail{position:relative;scroll-margin-top:5.05rem;border:1px solid var(--line);border-radius:.75rem;padding:1rem;background:var(--surface);min-width:0;box-shadow:0 10px 26px rgba(0,0,0,.08)}
  .detail-heading{display:flex;align-items:start;justify-content:space-between;gap:.5rem;margin-bottom:.65rem}
  .detail-heading h2{margin:.26rem 0 0}
  .timecode{margin:0;flex-shrink:0;font:small ui-monospace,monospace}
  .card{display:grid;grid-template-columns:3.5rem minmax(0,1fr);align-items:center;gap:.62rem;text-align:start;width:100%;margin:.35rem 0}
  .result{display:grid;gap:.15rem;text-align:start;width:100%;margin:.35rem 0}
  .result>span{font-size:.78rem;color:var(--ink-muted);overflow-wrap:anywhere}
  .result .snippet{color:var(--ink)}
  .card-copy{display:grid;gap:.22rem;overflow-wrap:anywhere}
  .card-copy>span{font-size:.78rem}
  .card-copy .detours{font-size:.72rem;color:var(--ink-muted)}
  .thumbnail{position:relative;width:3.5rem;height:2.25rem;display:grid;place-items:center;border-radius:.3rem;overflow:hidden;background:var(--dark);color:var(--dark-ink);font:700 .95rem ui-monospace,monospace}
  .thumbnail canvas:not([hidden]){position:absolute;inset:0;display:block;width:100%;height:100%}
  .stage,.empty-stage{position:relative;border-radius:.5rem;background:var(--dark);color:var(--dark-ink);overflow:hidden}
  .stage canvas{display:block;width:100%;height:auto;background:var(--dark)}
  .stage>p{position:absolute;inset:0;display:grid;place-items:center;text-align:center;margin:0;padding:1rem}
  .stage-empty canvas{opacity:0}
  .empty-stage{display:grid;place-content:center;min-height:9rem;text-align:center;padding:1rem}
  .empty-stage p{margin:.3rem 0}
  .segment-actions{display:flex;align-items:center;flex-wrap:wrap;gap:.5rem;margin-top:.7rem}
  .segment-actions p,.segment-actions form{flex-basis:100%;margin:0}
  .segment-actions p{font-size:.82rem}
  .segment-actions .ai-summary{font-size:.82rem;border-inline-start:2px solid var(--accent);padding-inline-start:.5rem;overflow-wrap:anywhere}
  .segment-actions .danger{border-color:var(--danger);color:var(--danger)}
  :focus-visible{outline:3px solid var(--focus);outline-offset:3px}
  @media(max-width:760px){.overview-tools{grid-template-columns:minmax(0,1fr)}.overview-tools>.storage,.overview-tools>.storage-health{width:100%;min-width:0}.grid{grid-template-columns:minmax(0,1fr)}.detail{position:static}.overview-tools{gap:.5rem}}
  @media(max-width:480px){main{padding:0 .6rem 1.5rem}.theater-bar{gap:.3rem .5rem;font-size:.76rem}.segment-actions .danger{flex-basis:100%}}
  @media(max-width:340px){.privacy-note{display:none}.page-header{min-height:3.75rem}}
</style>
