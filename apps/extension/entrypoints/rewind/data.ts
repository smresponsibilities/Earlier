import { DIRECTORY, openVault, readFrame, readRequest, commit, type Frame, type Segment } from '../../../../packages/storage/src/vault';
import { browser } from 'wxt/browser';
import { dayMs } from '../welcome/history';
import { loadOnboarding } from '../welcome/state';
import { dayKey, safeOrigin, type Moment } from './model';
export type Edit = { title?: string; pinned?: boolean };
const id = 'overview-edits-v1';
export async function load() {
  const db = await openVault();
  try {
    const frames = await readRequest<Frame[]>(db.transaction('frames').objectStore('frames').getAll());
    const segments = await readRequest<Segment[]>(db.transaction('segments').objectStore('segments').getAll());
    const saved = await loadOnboarding();
    const record = await readRequest<{ edits: Record<string, Edit> } | undefined>(db.transaction('settings').objectStore('settings').get(id));
    const moments: Moment[] = [];
    for (const f of frames) {
      const origin = safeOrigin(f.url);
      if (origin && Number.isFinite(f.ts)) moments.push({ id: 'frame:' + f.id, ts: f.ts, origin, frame: f.id, segment: f.segment });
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
        store.put({ id, edits: { ...edits, [key]: { ...edits[key], ...edit } } });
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
