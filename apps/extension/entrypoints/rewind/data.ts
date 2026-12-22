import { makeVaultClient } from '../../media/vault-client';
import { DIRECTORY, openVault, readFrame, readRequest, commit, type Frame, type Segment } from '../../../../packages/storage/src/vault';
import type { SummaryInputItem } from '../../media/summarizer';
import { inspectReel } from '../../../../packages/storage/src/compaction-vault';
import { browser } from 'wxt/browser';
import { dayMs, type Retention } from '../welcome/history';
import { loadOnboarding } from '../welcome/state';
import { dayKey, safeOrigin, type Moment } from './model';
import { syncShardFrames } from './shard-sync';
export type Edit = { title?: string; pinned?: boolean };
const id = 'overview-edits-v1';
export async function groupFrames(ids: readonly string[], group: string) {
  if (!navigator.locks) throw new Error('Exclusive storage writer lock unavailable');
  await navigator.locks.request(DIRECTORY, async () => {
    const db = await openVault();
    try {
      await commit(db, ['settings','frames'], tx => {
        const frames = tx.objectStore('frames');
        const settings = tx.objectStore('settings');
        const current = settings.get(id);
        const valid: string[] = [];
        for (const frame of ids) {
          const existing = frames.get(frame);
          existing.onsuccess = () => { if (existing.result) valid.push(frame); };
        }
        const barrier = settings.get(id);
        barrier.onsuccess = () => {
          if (valid.length !== ids.length) {tx.abort(); return;}
          const previous = current.result ?? {};
          settings.put({ ...previous, id, groups: { ...previous.groups, ...Object.fromEntries(ids.map(frame => [frame, group])) } });
        };
      });
      // Split/merge changes which block each frame belongs to, so labels and
      // buckets move with it in the persistent search index.
      await syncShardFrames(db, { ids });
    } finally { db.close(); }
  });
}

function frameDates(db: IDBDatabase): Promise<Set<string>> {
  return new Promise((resolve, reject) => {
    const days = new Set<string>();
    const request = db.transaction('frames').objectStore('frames').index('by_day_ts').openKeyCursor();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) { resolve(days); return; }
      const key = cursor.key;
      if (Array.isArray(key) && typeof key[1] === 'number' && Number.isFinite(key[1])) days.add(dayKey(key[1]));
      cursor.continue();
    };
  });
}
export async function load(requestedDay?: string) {
  const db = await openVault();
  try {
    const [capturedDates, saved, record, allowed] = await Promise.all([
      frameDates(db),
      loadOnboarding(),
      readRequest<{ edits: Record<string, Edit>; groups?: Record<string,string>; hiddenDomains?: string[]; autoPrune?: boolean; reclaimRaw?: boolean } | undefined>(db.transaction('settings').objectStore('settings').get(id)),
      browser.permissions.contains({permissions: ['history']}),
    ]);
    const now = Date.now();
    const earliest = now - (saved?.retentionDays ?? 14) * dayMs;
    const visits = (allowed ? saved?.history ?? [] : []).filter(v => safeOrigin(v.origin) && Number.isFinite(v.ts) && v.ts >= earliest && v.ts <= now);
    const days = [...new Set([...capturedDates, ...visits.map(v => dayKey(v.ts))])].sort().reverse();
    const day = requestedDay && days.includes(requestedDay) ? requestedDay : days[0] ?? '';
    const frames: Frame[] = [];
    if (day) {
      const [y,m,d] = day.split('-').map(Number);
      const lower = +new Date(y!,m!-1,d!);
      const upper = +new Date(y!,m!-1,d!+1);
      // Real writes use UTC day keys. Also query the local key for old test/dev snapshots.
      const keys = new Set([day]);
      let midnight = new Date(lower);
      midnight.setUTCHours(0,0,0,0);
      while (+midnight < upper) {
        keys.add(midnight.toISOString().slice(0,10));
        midnight = new Date(+midnight + dayMs);
      }
      const index = db.transaction('frames').objectStore('frames').index('by_day_ts');
      for (const page of await Promise.all([...keys].map(key => readRequest<Frame[]>(index.getAll(IDBKeyRange.bound([key,lower],[key,upper],false,true))))))
        frames.push(...page);
    }
    const moments: Moment[] = [];
    for (const f of frames) {
      const origin = safeOrigin(f.url);
      if (origin && Number.isFinite(f.ts)) moments.push({ id: 'frame:' + f.id, ts: f.ts, origin, frame: f.id, segment: f.segment, ...(f.title ? {title:f.title} : {}), ...(f.scrollRatio !== undefined ? {scrollRatio:f.scrollRatio} : {}), ...(f.visibleText ? {snippet:f.visibleText.replace(/\s+/g, ' ').trim().slice(0, 160)} : {}), ...(record?.groups?.[f.id] ? {group:record.groups[f.id]} : {}) });
    }
    const seen = new Set(moments.map(m => m.origin + ':' + m.ts));
    for (const v of visits) {
      const origin = safeOrigin(v.origin);
      const key = origin + ':' + v.ts;
      if (!origin || dayKey(v.ts) !== day || seen.has(key)) continue;
      seen.add(key);
      moments.push({id: 'visit:' + key, ts: v.ts, origin});
    }
    const segments = db.transaction('segments').objectStore('segments');
    const segmentRows = await Promise.all([...new Set(frames.map(f => f.segment))].map(key => readRequest<Segment | undefined>(segments.get(key))));
    const privacy = (await browser.storage.local.get('earlier-privacy-v1'))['earlier-privacy-v1'] as { segmentSummaries?: boolean } | undefined;
    return { moments, days, day, edits: record?.edits ?? {}, hiddenDomains: Array.isArray(record?.hiddenDomains) ? record.hiddenDomains.filter((value): value is string => typeof value === 'string' && value.length > 0) : [], storagePrefs: { autoPrune: record?.autoPrune === true, reclaimRaw: record?.reclaimRaw === true }, pins: Object.fromEntries(segmentRows.flatMap(row => row ? [[row.id,row.pinned]] : [])) as Record<string, boolean>,
      summaries: Object.fromEntries(segmentRows.flatMap(row => row?.aiSummary ? [[row.id, row.aiSummary]] : [])) as Record<string, string>,
      summariesOptIn: privacy?.segmentSummaries === true };
  } finally { db.close(); }
}
export async function saveEdit(key: string, edit: Edit) {
  if (!navigator.locks) throw new Error('Exclusive storage writer lock unavailable');
  await navigator.locks.request(DIRECTORY, async () => {
    const db = await openVault();
    try {
      await commit(db, ['settings'], tx => {
        const store = tx.objectStore('settings');
        const request = store.get(id);
        request.onsuccess = () => {
          const edits = request.result?.edits ?? {};
          store.put({ ...request.result, id, edits: { ...edits, [key]: { ...edits[key], ...edit } } });
        };
      });
      // Custom names must stay searchable across days, so the frames under
      // this block key get their label and bucket synced into the index.
      await syncShardFrames(db, { keys: [key] });
    } finally { db.close(); }
  });
}

/** Non-destructive display filter: hidden domains stay stored, only Overview hides them. */
export async function setHiddenDomains(list: string[]) {
  if (!navigator.locks) throw new Error('Exclusive storage writer lock unavailable');
  await navigator.locks.request(DIRECTORY, async () => {
    const db = await openVault();
    try {
      await commit(db, ['settings'], tx => {
        const store = tx.objectStore('settings');
        const request = store.get(id);
        request.onsuccess = () => {
          store.put({ ...request.result, id, hiddenDomains: [...new Set(list)] });
        };
      });
    } finally { db.close(); }
  });
}

export type StoragePrefs = { autoPrune: boolean; reclaimRaw: boolean };

/** Maintenance preferences (T-35): autoPrune gates age/size pruning, reclaimRaw gates raw reclamation. */
export async function setStoragePrefs(patch: Partial<StoragePrefs>) {
  if (!navigator.locks) throw new Error('Exclusive storage writer lock unavailable');
  await navigator.locks.request(DIRECTORY, async () => {
    const db = await openVault();
    try {
      await commit(db, ['settings'], tx => {
        const store = tx.objectStore('settings');
        const request = store.get(id);
        request.onsuccess = () => {
          const prior = request.result as { autoPrune?: boolean; reclaimRaw?: boolean } | undefined;
          store.put({ ...request.result, id,
            ...(patch.autoPrune !== undefined ? { autoPrune: patch.autoPrune } : {}),
            ...(patch.reclaimRaw !== undefined ? { reclaimRaw: patch.reclaimRaw } : {}),
            ...(prior?.autoPrune !== undefined && patch.autoPrune === undefined ? { autoPrune: prior.autoPrune } : {}),
            ...(prior?.reclaimRaw !== undefined && patch.reclaimRaw === undefined ? { reclaimRaw: prior.reclaimRaw } : {}) });
        };
      });
    } finally { db.close(); }
  });
}
export async function setSegmentPin(segment: string, pinned: boolean): Promise<void> {
  if (!navigator.locks) throw new Error('Exclusive storage writer lock unavailable');
  await navigator.locks.request(DIRECTORY, async () => {
    const db = await openVault();
    try {
      await commit(db, ['segments'], tx => {
        const store = tx.objectStore('segments');
        const request = store.get(segment);
        request.onsuccess = () => {
          if (!request.result) { tx.abort(); return; }
          store.put({ ...request.result, pinned, pinKey: Number(pinned) });
        };
      });
      // Pin state is searchable across days: every frame of the segment
      // carries the flag in the persistent index.
      await syncShardFrames(db, { segments: [segment] });
    } finally { db.close(); }
  });
}
/**
 * Reads a frame's pixels for Overview thumbnails and the detail viewer.
 * Raw frames come straight from OPFS; raw-reclaimed frames (T-35, file === ''
 * with a reel offset) decode the exact moment from the verified segment reel,
 * so compaction + reclamation never breaks viewing (T-36B).
 */
export async function localFrame(frameId: string): Promise<Blob | undefined> {
  const db = await openVault();
  try {
    const row = await readRequest<Frame | undefined>(db.transaction('frames').objectStore('frames').get(frameId));
    if (!row) return undefined;
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY);
    if (row.file) return await readFrame(db, dir, frameId);
    if (row.reelOffsetMs === null || row.reelOffsetMs === undefined) return undefined;
    const compaction = await inspectReel(db, dir, row.segment);
    const index = compaction?.snapshot.sources.findIndex((source: { id: string }) => source.id === row.id) ?? -1;
    if (!compaction || index < 0) return undefined;
    const at = compaction.offsets[index] ?? row.reelOffsetMs;
    const reel = await (await (await dir.getDirectoryHandle('compactions')).getFileHandle(compaction.video.id)).getFile();
    const { decodeReelMoments } = await import('../../../../packages/media/src/compaction');
    const moments = await decodeReelMoments(reel, [row.id], [at / 1000],
      { signal: new AbortController().signal, stillIdle: () => true });
    return moments[0]?.webp;
  } finally { db.close(); }
}

export async function inspectCompaction(segment: string) {
  const db = await openVault();
  try {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY);
    return await inspectReel(db, dir, segment);
  } finally { db.close(); }
}

export async function loadCompactionStrip(segment: string): Promise<Blob | undefined> {
  const db = await openVault();
  try {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY);
    const row = await inspectReel(db, dir, segment);
    if (!row) return undefined;
    // Sprite strips are written under the vault's compactions/ subdirectory.
    const files = await dir.getDirectoryHandle('compactions');
    return await (await files.getFileHandle(row.sprite.id)).getFile();
  } finally { db.close(); }
}

export async function deleteFrames(ids: string[]): Promise<void> {
  const vault = makeVaultClient();
  try { await vault.request({kind:'deleteFrames', ids}); } finally { vault.close(); }
}

export async function configuredRetention(): Promise<Retention | undefined> {
  const saved = await loadOnboarding();
  const days = saved?.retentionDays;
  return saved?.onboardingCompleted && (days === 7 || days === 14 || days === 30) ? days : undefined;
}

export async function pruneLocalCaptures(retentionDays: Retention) {
  const vault = makeVaultClient();
  try { return await vault.request({kind:'maintenance', retentionDays}) as {segmentsPruned:number;missingCount:number;invalidByteAccounting?:boolean}; }
  finally { vault.close(); }
}

export async function checkVaultMaintenance() {
  const vault = makeVaultClient();
  try { return await vault.request({kind:'maintenance'}) as {missingCount:number;skipped:boolean}; }
  finally { vault.close(); }
}

// Optional on-device summaries (T-18/T-36). Reads and writes touch text
// metadata only; the pixels stay in OPFS and the model runs in this page.
export async function loadSegmentForSummary(segment: string): Promise<Segment | undefined> {
  const db = await openVault();
  try {
    return await readRequest<Segment | undefined>(db.transaction('segments').objectStore('segments').get(segment));
  } finally { db.close(); }
}

export async function loadSegmentText(segment: string): Promise<SummaryInputItem[]> {
  const db = await openVault();
  try {
    const rows = await readRequest<Frame[]>(db.transaction('frames').objectStore('frames').index('by_segment').getAll(segment));
    // Bounded, ordered text metadata only — never pixels or binary payloads.
    return rows.slice(0, 20).map(row => ({
      ...(row.title ? {title: row.title} : {}),
      ...(row.visibleText ? {visibleText: row.visibleText} : {}),
    }));
  } finally { db.close(); }
}

export async function saveSegmentSummary(segment: Segment, summary: string): Promise<void> {
  const vault = makeVaultClient();
  try { await vault.request({kind: 'segment', segment: {...segment, aiSummary: summary}}); }
  finally { vault.close(); }
}
