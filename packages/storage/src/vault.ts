export interface Frame {
  id: string; day: string; ts: number; segment: string; domain: string; url: string;
  file: string; bytes: number;
  reelOffsetMs: number | null; stripIndex: number | null; dpr: number; zoomFactor: number; source: 'browser' | 'desktop';
  title?: string;
  visibleText?: string;
  scrollRatio?: number;
}
export interface Segment { id: string; day: string; start: number; status: string; pinned: boolean;
  reelPath?: string | null; reelCodec?: string | null; stripPath?: string | null; aiSummary?: string | null;
  /** Finalized segment end time and dwell, flushed by Tier 2 transitions (T-37B). */
  end?: number; dwellMs?: number; openerTabId?: number;
}
export interface Draft { id: string; day: string; ts: number; segment: string; domain: string; url: string;
  manualBurst?: boolean;
  title?: string; headings?: readonly string[]; visibleText?: string; bucket?: string;
  reelOffsetMs?: number | null; stripIndex?: number | null; dpr?: number; zoomFactor?: number; source?: 'browser' | 'desktop';
  scrollRatio?: number;
}
export const DIRECTORY = 'earlier-vault-v1';
export function openVault(name = 'earlier-vault-v1'): Promise<IDBDatabase> {
  return settleVaultOpen(indexedDB.open(name, 1), req => {
    const frames = req.result.createObjectStore('frames', { keyPath: 'id' });
    for (const [name, key] of [['by_day_ts', ['day', 'ts']], ['by_segment', 'segment'], ['by_domain', 'domain'], ['by_url', 'url']] as const) frames.createIndex(name, typeof key === 'string' ? key : [...key]);
    const segments = req.result.createObjectStore('segments', { keyPath: 'id' });
    segments.createIndex('by_day_start', ['day', 'start']);
    segments.createIndex('by_status', 'status');
    segments.createIndex('by_pinned', 'pinKey');
    req.result.createObjectStore('meta', { keyPath: 'id' }).put({ id:'schemaVersion', schemaVersion:1 });
    req.result.createObjectStore('search_deltas', { keyPath: 'id', autoIncrement: true }).createIndex('by_month', 'monthKey');
    for (const store of ['search_shards', 'settings', 'rules']) req.result.createObjectStore(store, { keyPath: 'id' });
  });
}

// IndexedDB requests cannot themselves be cancelled. If the blocker later
// exits, abort the deferred upgrade rather than silently changing data after
// the caller was told the upgrade failed. Always close a late connection.
export function settleVaultOpen(req: IDBOpenDBRequest, upgrade: (req: IDBOpenDBRequest) => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let blocked = false;
    req.onupgradeneeded = () => {
      if (blocked) req.transaction!.abort();
      else upgrade(req);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => {
      blocked = true;
      reject(new Error('Storage upgrade blocked by another tab'));
    };
    req.onsuccess = () => {
      const db = req.result;
      if (blocked) { db.close(); return; }
      db.addEventListener('versionchange', () => db.close(), { once: true });
      resolve(db);
    };
  });
}

export function vaultConnectionCache(open = openVault): () => Promise<IDBDatabase> {
  let pending: Promise<IDBDatabase> | undefined;
  return () => {
    if (pending) return pending;
    const opening = open().then(db => {
      db.addEventListener('versionchange', invalidate, { once: true });
      db.addEventListener('close', invalidate, { once: true });
      return db;
    }).catch(error => { invalidate(); throw error; });
    function invalidate() { if (pending === opening) pending = undefined; }
    pending = opening;
    return opening;
  };
}
export function readRequest<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((ok, fail) => { r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error); });
}
export function commit(db: IDBDatabase, stores: string[], write: (tx: IDBTransaction) => void, durability: IDBTransactionDurability = 'strict'): Promise<void> {
  return new Promise((ok, fail) => {
    const tx = db.transaction(stores, 'readwrite', { durability });
    tx.oncomplete = () => ok();
    tx.onabort = () => fail(tx.error ?? new Error('Storage transaction aborted'));
    try { write(tx); } catch (error) { tx.abort(); fail(error); }
  });
}
export function framesOnDay(db: IDBDatabase, day: string): Promise<Frame[]> {
  const range = IDBKeyRange.bound([day, -Infinity], [day, Infinity]);
  return readRequest(db.transaction('frames').objectStore('frames').index('by_day_ts').getAll(range));
}
export async function readFrame(db: IDBDatabase, dir: FileSystemDirectoryHandle, id: string): Promise<File | undefined> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const row: Frame | undefined = await readRequest(db.transaction('frames').objectStore('frames').get(id));
    if (!row) return undefined;
    // Raw-reclaimed frames (T-35) carry no file: their pixels live in the
    // segment reel. Never call getFileHandle('') — return "gone" instead.
    if (!row.file) return undefined;
    try { return await (await dir.getFileHandle(row.file)).getFile(); }
    catch (error) {
      if (!(error instanceof DOMException && error.name === 'NotFoundError') || attempt > 0) throw error;
    }
  }
  return undefined;
}

/** Match civil-day keys written in any timezone, even if the user has since traveled. */
export function recentDayKeys(after: number, before: number): string[] {
  const dayMs = 86_400_000;
  const start = Math.floor(after / dayMs);
  const end = Math.floor(before / dayMs);
  if (!Number.isFinite(new Date(after).getTime()) || !Number.isFinite(new Date(before).getTime()) ||
      after > before || before - after > 900_000) throw new Error('Invalid recent forget window');
  const keys: string[] = [];
  // A civil date for any time zone can differ from its UTC date by at most one day.
  // The caller still uses the bounds on ts inside every queried day.
  for (let d = start - 1; d <= end + 1; d++) {
    const date = new Date(d * dayMs);
    if (Number.isFinite(date.getTime())) {
      const key = date.toISOString().slice(0, 10);
      if (/^\d{4}-\d\d-\d\d$/.test(key)) keys.push(key);
    }
  }
  return keys;
}
