import { SearchIndex, queryMonthRange } from '../../core/src/search.ts';
import type { SearchFrame, SearchHit } from '../../core/src/search.ts';
import { commit, readRequest } from './vault.ts';
export interface Base { id: string; version: 1; frames: SearchFrame[] }
export type Change = { version: 1; monthKey: string } & (
  { op: 'upsert'; payload: SearchFrame } | { op: 'delete'; frameId: string }
);
type Delta = Change & { id: number };
export const SEARCH_STORES = ['search_shards', 'search_deltas'];
export const MAX_DELTAS = 50;
const MONTH_KEY = /^\d{4}-(?:0[1-9]|1[0-2])$/;
export async function loadMonth(db: IDBDatabase, month: string) {
  if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month)) throw new Error('Invalid search month');
  const tx = db.transaction(SEARCH_STORES);
  const [base, deltas] = await Promise.all([
    readRequest(tx.objectStore('search_shards').get(month)) as Promise<Base | undefined>,
    readRequest(tx.objectStore('search_deltas').index('by_month').getAll(month)) as Promise<Delta[]>
  ]);
  if ((base && base.version !== 1) || deltas.some(d => d.version !== 1)) throw new Error('Unknown search storage version');
  const index = new SearchIndex();
  if (base) index.importMonth(month, base.frames);
  for (const delta of deltas.sort((a, b) => a.id - b.id)) {
    if (delta.op === 'upsert') index.upsert(delta.payload); else index.remove(delta.frameId);
  }
  return { index, ids: deltas.map(d => d.id) };
}
export function saveBase(tx: IDBTransaction, month: string, monthData: Awaited<ReturnType<typeof loadMonth>>): void {
  const base: Base = { id: month, version: 1, frames: monthData.index.exportMonth(month) };
  if (base.frames.length) tx.objectStore('search_shards').put(base);
  else tx.objectStore('search_shards').delete(month);
  for (const id of monthData.ids) tx.objectStore('search_deltas').delete(id);
}
export async function searchMonth(db: IDBDatabase, month: string, query: string): Promise<SearchHit[]> {
  return (await loadMonth(db, month)).index.search(query, { month });
}
export interface VaultSearchHit { id: string; day: string; ts?: number; score: number; snippet: string; url: string; title: string }
/** Every calendar month that currently holds shard or delta content, within the query's after:/before: range. */
export async function vaultMonths(db: IDBDatabase, range: { after?: string; before?: string } = {}): Promise<string[]> {
  const months = new Set<string>();
  for (const key of await readRequest<IDBValidKey[]>(db.transaction('search_shards').objectStore('search_shards').getAllKeys()))
    if (typeof key === 'string' && MONTH_KEY.test(key)) months.add(key);
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction('search_deltas').objectStore('search_deltas').index('by_month').openKeyCursor();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) { resolve(); return; }
      if (typeof cursor.key === 'string' && MONTH_KEY.test(cursor.key)) months.add(cursor.key);
      cursor.continue();
    };
  });
  return [...months].filter(month =>
    (range.after === undefined || month >= range.after.slice(0, 7)) &&
    (range.before === undefined || month <= range.before.slice(0, 7))).sort();
}
/** Cross-month BM25 over every stored shard and delta, pruned by the query's after:/before: filters. */
export async function searchVault(db: IDBDatabase, query: string, limit?: number): Promise<SearchHit[]> {
  const index = new SearchIndex();
  for (const month of await vaultMonths(db, queryMonthRange(query))) {
    const loaded = await loadMonth(db, month);
    index.importMonth(month, loaded.index.exportMonth(month));
  }
  return index.search(query, { limit });
}
export async function prepareDeltaCompactions(db: IDBDatabase, changes: readonly Change[]) {
  const prepared: [string, Awaited<ReturnType<typeof loadMonth>>][] = [];
  const pending = new Map<string, number>();
  for (const change of changes) pending.set(change.monthKey, (pending.get(change.monthKey) ?? 0) + 1);
  for (const [month, incoming] of pending) {
    const count = await readRequest(db.transaction('search_deltas').objectStore('search_deltas').index('by_month').count(month));
    if (incoming > MAX_DELTAS) throw new Error('Batch exceeds monthly delta bound');
    if (count + incoming > MAX_DELTAS) prepared.push([month, await loadMonth(db, month)]);
  }
  return prepared;
}
export async function compactBefore(db: IDBDatabase, changes: readonly Change[]): Promise<void> {
  const prepared = await prepareDeltaCompactions(db, changes);
  if (prepared.length) await commit(db, SEARCH_STORES, tx => {
    for (const [month, before] of prepared) saveBase(tx, month, before);
  });
}
