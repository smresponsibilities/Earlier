import { commit, DIRECTORY, readRequest, recentDayKeys, vaultConnectionCache } from './vault.ts';
import { currentCompactionFiles, invalidateCompactions, reconcileCompactionFiles, unlinkCompactionFiles } from './compaction-vault.ts';
import { redactReel } from './reel-redact.ts';
import { compactBefore, loadMonth, prepareDeltaCompactions, saveBase, searchVault, SEARCH_STORES } from './search-storage.ts';
import type { Change } from './search-storage.ts';
import { RETENTION_BYTE_TARGET, RETENTION_INTERVAL_MS, selectRetentionBatch } from './maintenance.ts';
import type { Draft, Frame, Segment } from './vault.ts';

type Input =
  | { kind: 'put'; frame: Draft; buffer: ArrayBuffer; ensureSegment?: SessionSegment }
  | { kind: 'guardedPut'; frame: Draft; buffer: ArrayBuffer; authorization: MessagePort; guardStage?: true; ensureSegment?: SessionSegment }
  | { kind: 'putBatch'; frames: { frame: Draft; buffer: ArrayBuffer }[]; durability?: 'strict' | 'relaxed'; ensureSegment?: SessionSegment }
  | { kind: 'forget'; day: string; after: number; before: number }
  | { kind: 'segmentEnd'; segment: { id: string; end: number; dwellMs: number; openerTabId?: number } }
  | { kind: 'forgetRecent'; after: number; before: number }
  | { kind: 'wipeDomain'; domain: string }
  | { kind: 'segment'; segment: Segment }
  | { kind: 'delete'; segment: string }
  | { kind: 'deleteFrames'; ids: string[] }
  | { kind: 'search'; query: string; limit?: number }
  | { kind: 'repair' }
  | { kind: 'health' }
  | { kind: 'maintenance'; retentionDays?: number }
  | { kind: 'estimate' }
  | { kind: 'persist' };
type SessionSegment = { id: string; day: string; start: number };
const scope = self as unknown as DedicatedWorkerGlobalScope;
const STORE = ['frames', 'segments'];
const generation = /^frame-[0-9a-f-]+$/;
let queue: Promise<unknown> = Promise.resolve();
const remove = async (dir: FileSystemDirectoryHandle, file: string) => {
  if (!generation.test(file)) throw new Error('Unknown vault filename');
  try { await dir.removeEntry(file); }
  catch (error) { if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error; }
};
async function writeFrame(dir: FileSystemDirectoryHandle, frame: Draft, bytes: ArrayBuffer): Promise<Frame> {
  const file = 'frame-' + crypto.randomUUID();
  try {
    const handle = await dir.getFileHandle(file, { create: true });
    const sync = await handle.createSyncAccessHandle();
    try {
      if (sync.write(bytes, { at: 0 }) !== bytes.byteLength) throw new Error('Short generation write');
      sync.flush();
    } finally { sync.close(); }
    if ((await handle.getFile()).size !== bytes.byteLength) throw new Error('Generation size mismatch');
    return { id:frame.id, ts:frame.ts, day:frame.day, segment:frame.segment, domain:frame.domain, url:frame.url,
      file, bytes:bytes.byteLength, reelOffsetMs:frame.reelOffsetMs ?? null, stripIndex:frame.stripIndex ?? null,
      dpr:frame.dpr ?? 1, zoomFactor:frame.zoomFactor ?? 1, source:frame.source ?? 'browser',
      ...(safeText(frame.title, 512) ? {title:safeText(frame.title, 512)} : {}),
      ...(safeText(frame.visibleText, 1200) ? {visibleText:safeText(frame.visibleText, 1200)} : {}),
      ...(ratio(frame.scrollRatio) !== undefined ? {scrollRatio:ratio(frame.scrollRatio)} : {}) };
  } catch (error) {
    await remove(dir, file).catch(() => {});
    throw error;
  }
}
async function purge(db: IDBDatabase, dir: FileSystemDirectoryHandle, frames: Frame[], segment?: string) {
  const months = new Map<string, Awaited<ReturnType<typeof loadMonth>>>();
  for (const frame of frames) {
    const month = frame.day.slice(0,7);
    const loaded = months.get(month) ?? await loadMonth(db, month);
    loaded.index.remove(frame.id);
    months.set(month, loaded);
  }
  const affected = new Set(frames.map(frame=>frame.segment));
  if(segment!==undefined)affected.add(segment);
  // Read the current generation list before any redaction swaps rows.
  const derived=await currentCompactionFiles(db, affected);
  // Safe redaction (T-35): frames whose pixels live only inside a reel must
  // be rebuilt out of that reel before their metadata disappears. Every
  // handle() call already runs inside the DIRECTORY Web Lock, so the swap is
  // atomic without re-requesting it (Web Locks are not re-entrant). Rows
  // written before reel backing existed have no reelOffsetMs at all — they
  // are raw stills.
  const isReelBacked = (frame: { reelOffsetMs?: number | null }) =>
    frame.reelOffsetMs !== null && frame.reelOffsetMs !== undefined;
  const reelBacked = frames.filter(isReelBacked);
  const redacted = new Set<string>();
  if (reelBacked.length) {
    const permit = { signal: new AbortController().signal, stillIdle: () => true };
    for (const id of new Set(reelBacked.map(frame => frame.segment))) {
      const outcome = await redactReel(db, dir, id, reelBacked.filter(frame => frame.segment === id).map(frame => frame.id), permit);
      if ('repacked' in outcome) redacted.add(id);
    }
  }
  await commit(db, [...STORE, ...SEARCH_STORES, 'settings'], tx => {
    invalidateCompactions(tx,[...affected].filter(id => !redacted.has(id)));
    if (frames.length) staleMaintenanceReport(tx);
    if (segment !== undefined) tx.objectStore('segments').delete(segment);
    const frameStore = tx.objectStore('frames');
    const segmentStore = tx.objectStore('segments');
    for (const frame of frames) frameStore.delete(frame.id);
    if (segment === undefined) for (const id of affected) {
      // The count runs after deletion, in the same transaction as pin-state readback.
      const count = frameStore.index('by_segment').count(id);
      count.onsuccess = () => {
        if (count.result) return;
        const parent = segmentStore.get(id);
        parent.onsuccess = () => {
          if (parent.result?.pinned === false && parent.result.status === 'ready') segmentStore.delete(id);
        };
      };
    }
    for (const [month, index] of months) saveBase(tx, month, index);
  });
  for (const frame of frames) await remove(dir, frame.file).catch(() => {});
  await unlinkCompactionFiles(dir,derived);
  return frames.length;
}
function forSegment(db: IDBDatabase, id: string): Promise<Frame[]> {
  return readRequest(db.transaction('frames').objectStore('frames').index('by_segment').getAll(id));
}
const isQuota = (e: unknown) => e instanceof DOMException && e.name === 'QuotaExceededError';
const safeText = (value: unknown, max: number) => typeof value === 'string' ? value.slice(0, max) : '';
const positive = (n: number | undefined) => typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 1;
const offset = (n: number | null | undefined) => typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;
const ratio = (n: number | undefined) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1 ? n : undefined;
const DAY = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
const manualCursorId = 'vault-manual-burst-v1';
type ManualCursor = {id: string; frame: string};
type OverviewEdits = {edits?: Record<string, unknown>; groups?: Record<string, string>};
async function extendManualSegment(db: IDBDatabase, draft: Draft): Promise<Segment | undefined> {
  const cursor = await readRequest<ManualCursor | undefined>(db.transaction('settings').objectStore('settings').get(manualCursorId));
  if (!cursor) return;
  const latest = await readRequest<Frame | undefined>(db.transaction('frames').objectStore('frames').get(cursor.frame));
  if (!latest || latest.source !== 'browser' || latest.day !== draft.day || latest.url !== draft.url ||
      draft.ts < latest.ts || draft.ts - latest.ts > 480_000) return;
  const segment = await readRequest<Segment | undefined>(db.transaction('segments').objectStore('segments').get(latest.segment));
  if (!segment || segment.pinned || segment.status !== 'ready' || segment.reelPath || segment.stripPath ||
      segment.day !== draft.day || draft.ts < segment.start || draft.ts - segment.start > 2_700_000) return;
  const edits = await readRequest<OverviewEdits | undefined>(db.transaction('settings').objectStore('settings').get('overview-edits-v1'));
  if (edits?.edits?.['segment:' + segment.id + ':' + draft.day + ':' + new URL(draft.url).origin]) return;
  const members = await forSegment(db, segment.id);
  if (!members.length || members.length >= 120 || members.some(row =>
    row.source !== 'browser' || row.url !== draft.url || row.day !== draft.day || edits?.groups?.[row.id])) return;
  return segment;
}
function eligibleManual(input: Draft): boolean {
  if (input.manualBurst !== true || input.id !== input.segment || input.source === 'desktop') return false;
  try {
    const url = new URL(input.url);
    return (url.protocol === 'http:' || url.protocol === 'https:') && input.url === url.origin + '/';
  } catch { return false; }
}
async function putBatch(db: IDBDatabase, dir: FileSystemDirectoryHandle, items: {frame:Draft;buffer:ArrayBuffer}[], durability: 'strict' | 'relaxed', authorize?: () => Promise<boolean>,
  beforeStage?: () => Promise<boolean>, ensureSegment?: SessionSegment) {
  if (!Array.isArray(items) || !items.length || items.length > 25 ||
      new Set(items.map(item => item.frame.id)).size !== items.length) throw new Error('Expected 1–25 distinct frames');
  const changes: Change[] = [];
  const previous: Frame[] = [];
  const protectedSegments = new Set<string>();
  const drafts: {frame:Draft;buffer:ArrayBuffer}[] = [];
  let freshSegment: Segment | undefined;
  let acceptedManualFrame: string | undefined;
  for (const {frame:f, buffer} of items) {
    if (!f.id || !f.segment || !Number.isFinite(f.ts) || !(buffer instanceof ArrayBuffer) || !buffer.byteLength ||
        buffer.byteLength > 16 * 1024 * 1024 || !DAY.test(f.day) || [f.id,f.segment,f.domain,f.url].some(v => typeof v !== 'string')) throw new Error('Invalid frame');
    let parent = await readRequest(db.transaction('segments').objectStore('segments').get(f.segment)) as Segment | undefined;
    if (!parent && authorize && eligibleManual(f)) {
      parent = await extendManualSegment(db, f);
      acceptedManualFrame = f.id;
    }
    // A bounded session owns one segment for its whole life: the first frame
    // creates it atomically, so renaming the live segment in Overview or
    // crossing any frame count never fractures or orphans the session.
    // Scheduled Tier 2 writes use kind:'put' (no user-gesture challenge), so
    // segment creation must key on ensureSegment alone — gating it behind
    // authorize made every scheduled transition throw 'Unknown segment'
    // (T-32B regression).
    if (!parent && ensureSegment && f.segment === ensureSegment.id &&
        DAY.test(ensureSegment.day) && Number.isFinite(ensureSegment.start)) {
      freshSegment ??= {id:ensureSegment.id, day:ensureSegment.day, start:ensureSegment.start, status:'ready', pinned:false};
      parent = freshSegment;
    }
    if (!parent && authorize && f.id === f.segment) {
      freshSegment = {id:f.segment,day:f.day,start:f.ts,status:'ready',pinned:false};
      parent = freshSegment;
    }
    if (!parent) throw new Error('Unknown segment');
    protectedSegments.add(parent.id);
    const before = await readRequest(db.transaction('frames').objectStore('frames').get(f.id)) as Frame | undefined;
    if (authorize && before) throw new Error('Guarded capture must use a fresh frame ID');
    const monthKey = f.day.slice(0, 7);
    if (before) {
      previous.push(before);
      protectedSegments.add(before.segment);
      if (before.day.slice(0, 7) !== monthKey) changes.push({version:1,monthKey:before.day.slice(0,7),op:'delete',frameId:f.id});
    }
    // The sanitized title must reach the stored frame row as well as the
    // searchable copy: Overview cards render stored titles next to origins.
    const title = safeText(f.title, 512);
    const scrollRatio = ratio(f.scrollRatio);
    const draft: Draft = {
      id:f.id,ts:f.ts,day:f.day,segment:parent.id,domain:safeText(f.domain, 255),url:safeText(f.url, 4096),
      dpr:positive(f.dpr),zoomFactor:positive(f.zoomFactor),reelOffsetMs:offset(f.reelOffsetMs),stripIndex:offset(f.stripIndex),
      source:f.source === 'desktop' ? 'desktop' : 'browser',
      ...(title ? {title} : {}),
      ...(safeText(f.visibleText, 1200) ? {visibleText: safeText(f.visibleText, 1200)} : {}),
      ...(scrollRatio !== undefined ? {scrollRatio} : {}),
    };
    changes.push({version:1,monthKey,op:'upsert',payload:{id:draft.id,day:draft.day,url:draft.url,title,
      headings:Array.isArray(f.headings) ? f.headings.slice(0, 24).map(v => safeText(v, 256)) : undefined,
      visibleText:safeText(f.visibleText, 1200),bucket:safeText(f.bucket, 80),pinned:parent.pinned}});
    drafts.push({frame:draft,buffer});
  }
  // Replacements use strict durability before unlinking old generations.
  const derived=await currentCompactionFiles(db, protectedSegments);
  const selectedDurability = previous.length || derived.length ? 'strict' : durability;
  const put = async () => {
    // A guarded capture prepares a read-only plan. Apply it only in the same
    // transaction as the authorized screenshot, with no extra await after authorization.
    const prepared = authorize ? await prepareDeltaCompactions(db, changes) : [];
    if (!authorize) await compactBefore(db, changes);
    const rows: Frame[] = [];
    try {
      if (beforeStage && !await beforeStage()) throw new Error('Capture staging authorization invalidated');
      for (const {frame,buffer} of drafts) rows.push(await writeFrame(dir, frame, buffer));
      if (authorize && !await authorize()) throw new Error('Capture authorization invalidated');
      const stores = ['frames', 'search_deltas', 'settings'];
      if (freshSegment) stores.push('segments');
      if (prepared.length) stores.push('search_shards');
      await commit(db, stores, tx => {
        for (const [month, before] of prepared) saveBase(tx, month, before);
        if (freshSegment) tx.objectStore('segments').add({...freshSegment,pinKey:0});
        if (acceptedManualFrame) tx.objectStore('settings').put({id:manualCursorId,frame:acceptedManualFrame});
        invalidateCompactions(tx,protectedSegments);
        if (previous.length) staleMaintenanceReport(tx);
        for (const row of rows) tx.objectStore('frames').put(row);
        for (const change of changes) tx.objectStore('search_deltas').add(change);
      }, selectedDurability);
    } catch (error) {
      for (const row of rows) await remove(dir, row.file).catch(() => {});
      throw error;
    }
    for (const row of previous) await remove(dir, row.file).catch(() => {});
    await unlinkCompactionFiles(dir,derived);
    return rows;
  };
  try { return await put(); } catch (error) {
    if (authorize || !isQuota(error)) throw error;
    const segments: Segment[] = await readRequest(db.transaction('segments').objectStore('segments').index('by_pinned').getAll(0));
    const choices = segments.filter(s => !s.pinned && !protectedSegments.has(s.id)).sort((a,b) => a.start - b.start || (a.id < b.id ? -1 : 1));
    for (const choice of choices) {
      const rows = await forSegment(db, choice.id);
      if (!rows.length) continue;
      await purge(db, dir, rows, choice.id);
      try { return await put(); }
      catch (retry) {
        if (isQuota(retry)) throw new Error('Storage full after retry; pinned segments were preserved');
        throw retry;
      }
    }
    throw new Error('Storage full; pinned segments were preserved');
  }
}
const reportId = 'vault-maintenance-v1';
type Report = {id:string; completedAt:number; missingCount:number; stale?:true};
function staleMaintenanceReport(tx: IDBTransaction) {
  const store = tx.objectStore('settings');
  const stored = store.get(reportId);
  stored.onsuccess = () => {
    const report = stored.result as Report | undefined;
    // A mutation could have resolved a missing payload. Mark the old count
    // stale atomically. Only an edit following a known warning bypasses the ordinary scan cooldown.
    if (report?.missingCount && !report.stale) store.put({...report,stale:true});
  };
}
function saveMaintenanceReport(db:IDBDatabase, completedAt:number, missingCount:number) {
  return commit(db,['settings'],tx=>tx.objectStore('settings').put({id:reportId,completedAt,missingCount}));
}
async function handle(db: IDBDatabase, dir: FileSystemDirectoryHandle, input: Input, saveReport = true): Promise<unknown> {
  switch (input.kind) {
    case 'estimate': return navigator.storage.estimate?.() ?? {};
    case 'persist': return await navigator.storage.persist?.() ?? false;
    case 'health': {
      const [frames, rows] = await Promise.all([
        readRequest<Frame[]>(db.transaction('frames').objectStore('frames').getAll()),
        readRequest<unknown[]>(db.transaction('settings').objectStore('settings').getAll()),
      ]);
      const report = rows.find(row => (row as {id?:string} | null)?.id === reportId) as Report | undefined;
      return {
        rawFrames: frames.filter(frame => frame.reelOffsetMs === null).length,
        reelFrames: frames.filter(frame => frame.reelOffsetMs !== null).length,
        compactedSegments: rows.filter(row => typeof (row as {id?:string} | null)?.id === 'string' &&
          (row as {id:string}).id.startsWith('compaction:')).length,
        lastMaintenance: report ? { completedAt: report.completedAt, missingCount: report.missingCount, stale: report.stale === true } : undefined,
      };
    }
    case 'segment': {
      const s = input.segment;
      if (!s.id || !Number.isFinite(s.start) || !/^\d{4}-\d{2}-\d{2}$/.test(s.day) || typeof s.pinned !== 'boolean') throw new Error('Invalid segment');
      return commit(db, ['segments'], tx => tx.objectStore('segments').put({id:s.id, day:s.day, start:s.start, status:String(s.status), pinned:s.pinned, pinKey:Number(s.pinned), reelPath:safeText(s.reelPath,512)||null, reelCodec:safeText(s.reelCodec,80)||null, stripPath:safeText(s.stripPath,512)||null, aiSummary:safeText(s.aiSummary,2000)||null}));
    }
    case 'delete': return purge(db, dir, await forSegment(db, input.segment), input.segment);
    case 'segmentEnd': {
      // Tier 2 transition flush (T-37B): finalize end time/dwell on the live
      // segment row without touching compaction or pin fields.
      const s = input.segment;
      if (!s.id || !Number.isFinite(s.end) || !Number.isFinite(s.dwellMs)) throw new Error('Invalid segment end');
      return commit(db, ['segments'], tx => {
        const request = tx.objectStore('segments').get(s.id);
        request.onsuccess = () => {
          const row = request.result as Segment | undefined;
          if (!row) return;
          tx.objectStore('segments').put({ ...row, end: s.end, dwellMs: Math.max(0, Math.round(s.dwellMs)),
            ...(s.openerTabId !== undefined ? { openerTabId: s.openerTabId } : {}) });
        };
      });
    }
    case 'forgetRecent': {
      if (!Number.isFinite(input.after) || !Number.isFinite(input.before) || input.after > input.before) throw new Error('Invalid forget range');
      if (input.before - input.after > 900_000) throw new Error('Invalid forget window');
      const days = recentDayKeys(input.after, input.before);
      const index=db.transaction('frames').objectStore('frames').index('by_day_ts');
      const matches = await Promise.all(days.map(day=>readRequest<Frame[]>(index.getAll(IDBKeyRange.bound([day,input.after],[day,input.before])))));
      return purge(db, dir, matches.flat());
    }
    case 'wipeDomain': {
      if (!input.domain || input.domain.length > 255) throw new Error('Invalid domain');
      const matches=await readRequest<Frame[]>(db.transaction('frames').objectStore('frames').index('by_domain').getAll(input.domain));
      return purge(db, dir, matches);
    }
    case 'deleteFrames': {
      if (!Array.isArray(input.ids) || !input.ids.length || input.ids.length > 1000 ||
          input.ids.some(id => typeof id !== 'string' || !id || id.length > 256)) throw new Error('Invalid frame deletion');
      const ids = [...new Set(input.ids)];
      const store = db.transaction('frames').objectStore('frames');
      const rows = await Promise.all(ids.map(id => readRequest<Frame | undefined>(store.get(id))));
      const frames = rows.filter((row): row is Frame => row !== undefined);
      return purge(db, dir, frames);
    }
    case 'search': {
      if (typeof input.query !== 'string' || input.query.length > 512) throw new Error('Invalid search query');
      const hits = await searchVault(db, input.query, input.limit);
      const store = db.transaction('frames').objectStore('frames');
      const rows = await Promise.all(hits.map(hit => readRequest<Frame | undefined>(store.get(hit.id))));
      // The frames store is the authority on what still exists; join it so
      // results carry the timestamp and origin of a durable capture.
      return hits.flatMap((hit, index) => {
        const row = rows[index];
        return row ? [{ id: hit.id, day: hit.day, ts: row.ts, score: hit.score, snippet: hit.snippet, url: row.url, title: hit.title }] : [];
      });
    }
    case 'forget': {
      if (!DAY.test(input.day) || !Number.isFinite(input.after) || !Number.isFinite(input.before) || input.after > input.before) throw new Error('Invalid forget range');
      const range = IDBKeyRange.bound([input.day,input.after], [input.day,input.before]);
      const rows: Frame[] = await readRequest(db.transaction('frames').objectStore('frames').index('by_day_ts').getAll(range));
      return purge(db, dir, rows);
    }
    case 'guardedPut': {
      const port = input.authorization;
      const challenge = (phase: 'authorize-stage' | 'authorize') => new Promise<boolean>(resolve => {
        const finish = (allowed: boolean) => {
          clearTimeout(timer);
          port.onmessage = null;
          port.onmessageerror = null;
          resolve(allowed);
        };
        const timer = setTimeout(() => finish(false), 3000);
        port.onmessage = ({ data }) => {
          if (input.guardStage === true) {
            finish(data?.phase === phase && data?.allowed === true);
          } else finish(phase === 'authorize' && data === true);
        };
        port.onmessageerror = () => finish(false);
        try { port.postMessage(phase); } catch { finish(false); }
      });
      try {
        return (await putBatch(db, dir, [input], 'strict', () => challenge('authorize'),
          input.guardStage === true ? () => challenge('authorize-stage') : undefined, input.ensureSegment))[0];
      } finally { port.close(); }
    }
    case 'put': return (await putBatch(db, dir, [input], 'strict', undefined, undefined, input.ensureSegment))[0];
    case 'putBatch': return putBatch(db, dir, input.frames, input.durability === 'relaxed' ? 'relaxed' : 'strict', undefined, undefined, input.ensureSegment);
    case 'maintenance': {
      const retentionDays = input.retentionDays;
      if (retentionDays !== undefined && ![7,14,30].includes(retentionDays)) throw new Error('Invalid retention period');
      const now = Date.now();
      const previous = await readRequest<Report | undefined>(
        db.transaction('settings').objectStore('settings').get(reportId));
      if (retentionDays === undefined && previous && !previous.stale && typeof previous.missingCount === 'number' && previous.completedAt <= now && now - previous.completedAt < RETENTION_INTERVAL_MS)
        return { skipped: true, missingCount: previous.missingCount };
      const repair = await handle(db, dir, {kind:'repair'}, false) as {pruned:number;missing:string[];reelsPruned:number;invalidByteAccounting:boolean};
      const result = {skipped:false, segmentsPruned:0, missingCount:repair.missing.length,
        generationsPruned:repair.pruned, reelsPruned:repair.reelsPruned, invalidByteAccounting:repair.invalidByteAccounting};
      // Reconciliation is diagnostic. Keep remaining data intact when committed payloads are missing.
      if (retentionDays === undefined || result.missingCount > 0 || result.invalidByteAccounting) {
        await saveMaintenanceReport(db,now,result.missingCount);
        return result;
      }
      const tx = db.transaction(STORE);
      const [frames, segments] = await Promise.all([
        readRequest<Frame[]>(tx.objectStore('frames').getAll()),
        readRequest<Segment[]>(tx.objectStore('segments').getAll()),
      ]);
      const bySegment = new Map<string, Frame[]>();
      for (const frame of frames) {
        const group = bySegment.get(frame.segment);
        if (group) group.push(frame);
        else bySegment.set(frame.segment, [frame]);
      }
      const candidates = segments.map(segment => {
        const rows = bySegment.get(segment.id) ?? [];
        return {
          id: segment.id,
          latest: rows.reduce((latest, frame) => Math.max(latest, frame.ts), segment.start),
          bytes: rows.reduce((sum, frame) => sum + frame.bytes, 0),
          pinned: segment.pinned !== false || segment.status !== 'ready' ||
            !Number.isFinite(segment.start) || segment.start > now || rows.some(frame => !Number.isFinite(frame.ts) || frame.ts > now),
        };
      });
      const selected = selectRetentionBatch(candidates, now - retentionDays * 86_400_000, RETENTION_BYTE_TARGET);
      for (const segment of selected) await purge(db, dir, bySegment.get(segment) ?? [], segment);
      await saveMaintenanceReport(db,now,result.missingCount);
      return {...result, segmentsPruned:selected.length};
    }
    case 'repair': {
      const rows: Frame[] = await readRequest(db.transaction('frames').objectStore('frames').getAll());
      const files = new Set(rows.map(r => r.file));
      const missing: string[] = [];
      let totalBytes = 0;
      let invalidByteAccounting = false;
      for (let offset = 0; offset < rows.length; offset += 50) {
        const batch = rows.slice(offset, offset + 50);
        const absent = await Promise.all(batch.map(async row => {
          if (row.reelOffsetMs !== null && row.reelOffsetMs !== undefined) return false; // Reel-backed: pixels live in the verified reel.
          try { return (await (await dir.getFileHandle(row.file)).getFile()).size !== row.bytes; }
          catch (error) { if (error instanceof DOMException && error.name === 'NotFoundError') return true; throw error; }
        }));
        for (const [index, row] of batch.entries()) {
          if (!Number.isSafeInteger(row.bytes) || row.bytes <= 0 || !Number.isSafeInteger(totalBytes + row.bytes))
            invalidByteAccounting = true;
          else totalBytes += row.bytes;
          if (absent[index]) missing.push(row.id);
        }
      }
      let pruned = 0;
      const enumerable = dir as FileSystemDirectoryHandle & { keys(): AsyncIterable<string> };
      for await (const file of enumerable.keys()) if (generation.test(file) && !files.has(file)) { await remove(dir, file); pruned++; }
      const reelsPruned = await reconcileCompactionFiles(db,dir);
      if (saveReport) await saveMaintenanceReport(db,Date.now(),missing.length);
      return { pruned, missing, reelsPruned, invalidByteAccounting };
    }
    default: throw new Error('Unknown storage operation');
  }
}
const connection = vaultConnectionCache();
scope.onmessage = ({ data }: MessageEvent<{ id: number; input: Input }>) => {
  queue = queue.then(async () => {
    const { id, input } = data;
    try {
      if (!navigator.locks) throw new Error('Exclusive storage writer lock unavailable');
      const value = await navigator.locks.request(DIRECTORY, async () => {
        const db = await connection();
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY, { create: true });
        return handle(db, dir, input);
      });
      scope.postMessage({ id, value });
    } catch (error) { scope.postMessage({ id, error: error instanceof Error ? error.message : String(error) }); }
  }).catch(() => {});
};
