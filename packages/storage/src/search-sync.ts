import { compactBefore, loadMonth, type Change } from './search-storage.ts';
import type { SearchFrame } from '../../core/src/search.ts';
import { commit, readRequest } from './vault.ts';

/**
 * Searchable-copy patches for frames that already exist in the vault. A patch
 * merges onto the frame's stored shard content so labels, pins and buckets
 * never drop fields such as extracted text; a patch for a frame with no stored
 * shard content becomes that frame's full searchable content.
 */
export interface ShardPatch { frame: SearchFrame }

function mergeShardFrame(existing: SearchFrame | undefined, patch: SearchFrame): SearchFrame {
  if (!existing) {
    if (!patch.id || !patch.day || !patch.url) throw new Error('Search patch requires id, day and url');
    return { ...patch, pinned: patch.pinned ?? false };
  }
  const merged: SearchFrame = { ...existing };
  if (patch.title !== undefined) merged.title = patch.title;
  if (patch.pinned !== undefined) merged.pinned = patch.pinned;
  if (patch.bucket !== undefined) merged.bucket = patch.bucket;
  if (patch.url !== undefined) merged.url = patch.url;
  if (patch.headings !== undefined) merged.headings = patch.headings;
  if (patch.visibleText !== undefined) merged.visibleText = patch.visibleText;
  return merged;
}

/** Delta upserts for the patched frames, merged with their stored shard content. */
export async function buildShardChanges(db: IDBDatabase, patches: readonly ShardPatch[]): Promise<Change[]> {
  if (!patches.length) return [];
  const months = new Map<string, { all: Map<string, SearchFrame>; patched: Map<string, SearchFrame> }>();
  for (const patch of patches) {
    if (!patch.frame?.id || !patch.frame.day) throw new Error('Invalid search patch');
    const monthKey = patch.frame.day.slice(0, 7);
    let month = months.get(monthKey);
    if (!month) {
      const loaded = await loadMonth(db, monthKey);
      month = { all: new Map(loaded.index.exportMonth(monthKey).map(frame => [frame.id, frame])), patched: new Map() };
      months.set(monthKey, month);
    }
    const merged = mergeShardFrame(month.all.get(patch.frame.id), patch.frame);
    month.all.set(merged.id, merged);
    month.patched.set(merged.id, merged);
  }
  return [...months].flatMap(([monthKey, month]) =>
    [...month.patched.values()].map(frame => ({ version: 1 as const, monthKey, op: 'upsert' as const, payload: frame })));
}

/** Folds pending deltas into monthly shards when they would exceed the bound, then appends the new deltas. */
export async function writeShardChanges(db: IDBDatabase, changes: readonly Change[]): Promise<void> {
  if (!changes.length) return;
  await compactBefore(db, changes);
  await commit(db, ['search_deltas'], tx => {
    for (const change of changes) tx.objectStore('search_deltas').add(change);
  });
}

export async function applyShardPatches(db: IDBDatabase, patches: readonly ShardPatch[]): Promise<void> {
  await writeShardChanges(db, await buildShardChanges(db, patches));
}