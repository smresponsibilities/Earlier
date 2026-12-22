import { browser } from 'wxt/browser';
import { DIRECTORY, openVault, readRequest, commit, type Frame, type Segment } from '../../../../packages/storage/src/vault';
import { compactBefore } from '../../../../packages/storage/src/search-storage';
import { dayKey, safeOrigin } from './model';
import { backupId, parseBackup, readBackup, MAX_BACKUP_BYTES, type Backup } from './backup-format';
import { exclusionHost } from '../popup/exclusion';
import { buildSyncChanges } from './shard-sync';

const privacy = 'earlier-privacy-v1';
const overview = 'overview-edits-v1';
type Overview = { id: string; edits?: Record<string, {title?: string; pinned?: boolean}>; groups?: Record<string, string> };
async function settings(): Promise<{excludedDomains?: unknown}> {
  const value = (await browser.storage.local.get(privacy))[privacy];
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
function blockKey(frame: Frame, saved?: Overview): string | undefined {
  const origin = safeOrigin(frame.url);
  if (!origin || !Number.isFinite(frame.ts)) return;
  const group = saved?.groups?.[frame.id];
  return (group ? 'group:' + group : 'segment:' + frame.segment) + ':' + dayKey(frame.ts) + ':' + origin;
}
export async function exportMetadata(): Promise<Blob> {
  if (!navigator.locks) throw new Error('Local locks unavailable');
  const prior = await navigator.locks.request('earlier-popup-settings', settings);
  const exclusions = [...new Set((Array.isArray(prior.excludedDomains) ? prior.excludedDomains : []).flatMap((host: unknown) => {
    if (typeof host !== 'string' || exclusionHost('https://' + host) !== host)
      throw new Error('Backup supports exact site exclusions only.');
    return ['https://' + host];
  }))].sort();
  const db = await openVault();
  try {
    const tx = db.transaction(['frames','segments','settings']);
    const [frames, segments, saved] = await Promise.all([
      readRequest<Frame[]>(tx.objectStore('frames').getAll()),
      readRequest<Segment[]>(tx.objectStore('segments').index('by_pinned').getAll(1)),
      readRequest<Overview | undefined>(tx.objectStore('settings').get(overview)),
    ]);
    const seen = new Set<string>(), labels: Backup['labels'] = [];
    for (const frame of frames) {
      const key = blockKey(frame, saved);
      if (!key || seen.has(key) || !backupId(frame.id)) continue;
      const title = saved?.edits?.[key]?.title;
      if (title === undefined) continue;
      seen.add(key);
      labels.push({frameId:frame.id, title});
    }
    const backup = {version:1, exclusions, labels, pins:segments.map(s => s.id).filter(backupId).sort()};
    const text = JSON.stringify(backup);
    const blob = new Blob([text], {type:'application/json'});
    if (blob.size > MAX_BACKUP_BYTES) throw new Error('Backup exceeds 10 MiB.');
    parseBackup(text);
    return blob;
  } finally { db.close(); }
}
export async function importMetadata(file: File) {
  const backup = await readBackup(file);
  if (!navigator.locks) throw new Error('Local locks unavailable');
  const added = await navigator.locks.request('earlier-popup-settings', async () => {
    const prior = await settings();
    const existing: unknown[] = Array.isArray(prior.excludedDomains) ? prior.excludedDomains : [];
    const next = [...new Set([...existing, ...backup.exclusions.map(exclusionHost)])];
    const count = next.length - new Set(existing).size;
    if (count) await browser.storage.local.set({[privacy]:{...prior, excludedDomains:next}});
    return count;
  });
  let labels = 0, pins = 0, unmatched = 0;
  try {
    await navigator.locks.request(DIRECTORY, async () => {
      const db = await openVault();
      try {
        // Pre-read the vault under the lock: the searchable-copy deltas are
        // computed against the same state the restore transaction applies to,
        // then committed inside that same transaction.
        const [rows, segmentRows, saved] = await Promise.all([
          readRequest<Frame[]>(db.transaction('frames').objectStore('frames').getAll()),
          readRequest<Segment[]>(db.transaction('segments').objectStore('segments').getAll()),
          readRequest<Overview | undefined>(db.transaction('settings').objectStore('settings').get(overview)),
        ]);
        const titles = new Map<string, string>();
        for (const edit of backup.labels) if (rows.some(row => row.id === edit.frameId)) titles.set(edit.frameId, edit.title);
        const pinnedSegments = new Set(backup.pins.filter(pin => segmentRows.some(row => row.id === pin)));
        const changes = await buildSyncChanges(db, { ids: [...titles.keys()], segments: [...pinnedSegments] },
          { rows, segments: segmentRows, state: saved ?? {} }, { titles, pinnedSegments });
        await compactBefore(db, changes);
        await commit(db, ['frames','segments','settings','search_deltas'], tx => {
          const settingsStore = tx.objectStore('settings');
          const current = settingsStore.get(overview);
          const edits: Record<string,{title?: string; pinned?: boolean}> = {};
          const segments = tx.objectStore('segments');
          for (const edit of backup.labels) {
            const request = tx.objectStore('frames').get(edit.frameId);
            request.onsuccess = () => {
              const frame = request.result as Frame | undefined;
              const key = frame && blockKey(frame, current.result);
              if (!key) { unmatched++; return; }
              edits[key] = {...current.result?.edits?.[key], title:edit.title};
              labels++;
            };
          }
          for (const id of backup.pins) {
            const request = segments.get(id);
            request.onsuccess = () => {
              if (!request.result) { unmatched++; return; }
              if (!request.result.pinned) segments.put({...request.result, pinned:true, pinKey:1});
              pins++;
            };
          }
          const barrier = settingsStore.get(overview);
          barrier.onsuccess = () => {
            if (labels) settingsStore.put({...current.result, id:overview, edits:{...current.result?.edits,...edits}});
          };
          for (const change of changes) tx.objectStore('search_deltas').add(change);
        });
      } finally { db.close(); }
    });
  } catch {
    return {added, labels:0, pins:0, unmatched:undefined, partial:true};
  }
  return {added, labels, pins, unmatched, partial:false};
}
