import { VaultClient } from '../../../../packages/storage/src/index.ts';
import { DIRECTORY, openVault, readFrame, readRequest, commit, type Frame, type Segment } from '../../../../packages/storage/src/vault';
import { browser } from 'wxt/browser';
import { dayMs } from '../welcome/history';
import { loadOnboarding } from '../welcome/state';
import { dayKey, safeOrigin, type Moment } from './model';
export type Edit = { title?: string; pinned?: boolean };
const id = 'overview-edits-v1';
export async function groupFrames(ids: readonly string[], group: string) {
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
  } finally { db.close(); }
}

export async function load() {
  const db = await openVault();
  try {
    const frames = await readRequest<Frame[]>(db.transaction('frames').objectStore('frames').getAll());
    const segments = await readRequest<Segment[]>(db.transaction('segments').objectStore('segments').getAll());
    const saved = await loadOnboarding();
    const record = await readRequest<{ edits: Record<string, Edit>; groups?: Record<string,string> } | undefined>(db.transaction('settings').objectStore('settings').get(id));
    const moments: Moment[] = [];
    for (const f of frames) {
      const origin = safeOrigin(f.url);
      if (origin && Number.isFinite(f.ts)) moments.push({ id: 'frame:' + f.id, ts: f.ts, origin, frame: f.id, segment: f.segment, ...(record?.groups?.[f.id] ? {group:record.groups[f.id]} : {}) });
    }
    const seen = new Set(moments.map(m => m.origin + ':' + m.ts));
    const allowed = await browser.permissions.contains({permissions: ['history']});
    const earliest = Date.now() - (saved?.retentionDays ?? 14) * dayMs;
    for (const v of allowed ? saved?.history ?? [] : []) {
      const origin = safeOrigin(v.origin);
      const key = origin + ':' + v.ts;
      if (!origin || !Number.isFinite(v.ts) || v.ts < earliest || v.ts > Date.now() || seen.has(key)) continue;
      seen.add(key);
      moments.push({id: 'visit:' + key, ts: v.ts, origin});
    }
    const days = [...new Set(moments.map(m => dayKey(m.ts)))].sort().reverse();
    return { moments, days, edits: record?.edits ?? {}, pins: Object.fromEntries(segments.map(s => [s.id,s.pinned])) as Record<string, boolean> };
  } finally { db.close(); }
}
export async function saveEdit(key: string, edit: Edit) {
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
  } finally { db.close(); }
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
    } finally { db.close(); }
  });
}
export async function localFrame(frame: string) {
  const db = await openVault();
  try {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY);
    return await readFrame(db, dir, frame);
  } finally { db.close(); }
}

export async function deleteFrames(ids: string[]): Promise<void> {
  const vault = new VaultClient();
  try { await vault.request({kind:'deleteFrames', ids}); } finally { vault.close(); }
}
