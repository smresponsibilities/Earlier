import { classify } from '../../../../packages/core/src/chaptering';
import type { SearchFrame } from '../../../../packages/core/src/search.ts';
import { buildShardChanges, writeShardChanges } from '../../../../packages/storage/src/search-sync.ts';
import type { Change } from '../../../../packages/storage/src/search-storage.ts';
import { readRequest, type Frame, type Segment } from '../../../../packages/storage/src/vault';
import { dayKey, safeOrigin } from './model';

export type OverviewState = { edits?: Record<string, { title?: string; pinned?: boolean }>; groups?: Record<string, string>; hiddenDomains?: string[] };
export type ShardPatchInput = { title?: string; pinned?: boolean };
export type ShardSyncFilter = { ids?: readonly string[]; keys?: readonly string[]; segments?: readonly string[] };

// Mirrors cluster() and backup.blockKey: a block is a group or segment key
// scoped to one day and origin, and Overview edits are stored under that key.
export function blockKeyOf(frame: Frame, groups: Record<string, string>): string | undefined {
  const origin = safeOrigin(frame.url);
  if (!origin || !Number.isFinite(frame.ts)) return undefined;
  const group = groups[frame.id];
  return (group ? 'group:' + group : 'segment:' + frame.segment) + ':' + dayKey(frame.ts) + ':' + origin;
}

type BlockInfo = { day: string; start: number; end: number };

/**
 * The searchable copy of the captured frames: labels from Overview edits,
 * segment pin state, and the bucket classification of each frame's block.
 * `overrides` lets a caller describe a state it is about to commit (backup
 * import) instead of the state currently on disk.
 */
export function computeShardFrames(rows: readonly Frame[], segments: readonly Segment[], state: OverviewState,
  overrides?: { titles?: Map<string, string>; pinnedSegments?: Set<string> }): { key?: string; frame: SearchFrame }[] {
  const groups = state.groups ?? {};
  const edits = state.edits ?? {};
  const pinned = new Map<string, boolean>(segments.map(segment => [segment.id, Boolean(segment.pinned)]));
  if (overrides?.pinnedSegments) for (const id of overrides.pinnedSegments) pinned.set(id, true);
  const blocks = new Map<string, BlockInfo & { captured?: string }>();
  for (const frame of rows) {
    const key = blockKeyOf(frame, groups);
    if (!key) continue;
    const block = blocks.get(key);
    if (block) {
      block.start = Math.min(block.start, frame.ts);
      block.end = Math.max(block.end, frame.ts);
      if (!block.captured && frame.title) block.captured = frame.title;
    } else blocks.set(key, { day: dayKey(frame.ts), start: frame.ts, end: frame.ts, ...(frame.title ? {captured:frame.title} : {}) });
  }
  const out: { key?: string; frame: SearchFrame }[] = [];
  for (const frame of rows) {
    const origin = safeOrigin(frame.url);
    const key = blockKeyOf(frame, groups);
    const block = key ? blocks.get(key) : undefined;
    if (!origin || !key || !block) continue;
    // An empty label means the user cleared the custom name, so the stored
    // edit must not shadow the captured title or hostname with "".
    const title = overrides?.titles?.get(frame.id) || edits[key]?.title || block.captured || new URL(origin).hostname;
    out.push({
      key,
      frame: {
        id: frame.id,
        day: dayKey(frame.ts),
        url: origin,
        title,
        pinned: pinned.get(frame.segment) ?? false,
        bucket: classify({ id: key, at: block.start, day: block.day, dwellMs: block.end - block.start, tabId: 0, url: origin, title }),
      },
    });
  }
  return out;
}

function matchesFilter(entry: { key?: string; frame: SearchFrame }, row: Frame | undefined, filter: ShardSyncFilter, groups: Record<string, string>): boolean {
  if (filter.ids && filter.ids.includes(entry.frame.id)) return true;
  if (filter.segments && row && filter.segments.includes(row.segment)) return true;
  if (filter.keys && entry.key && filter.keys.includes(entry.key)) return true;
  if (filter.keys && row && !entry.key) {
    // The frame lost its block key under the new grouping state; it still
    // needs a patch so its stale searchable copy cannot linger.
    const previous = blockKeyOf(row, groups);
    if (previous && filter.keys.includes(previous)) return true;
  }
  return false;
}

async function vaultState(db: IDBDatabase): Promise<{ rows: Frame[]; segments: Segment[]; state: OverviewState }> {
  const [rows, segments, state] = await Promise.all([
    readRequest<Frame[]>(db.transaction('frames').objectStore('frames').getAll()),
    readRequest<Segment[]>(db.transaction('segments').objectStore('segments').getAll()),
    readRequest<OverviewState | undefined>(db.transaction('settings').objectStore('settings').get('overview-edits-v1')),
  ]);
  return { rows, segments, state: state ?? {} };
}

/** Delta upserts for the frames matching the filter, computed against `state`. */
export async function buildSyncChanges(db: IDBDatabase, filter: ShardSyncFilter,
  prestate?: { rows: Frame[]; segments: Segment[]; state: OverviewState },
  overrides?: { titles?: Map<string, string>; pinnedSegments?: Set<string> }): Promise<Change[]> {
  const { rows, segments, state } = prestate ?? await vaultState(db);
  const groups = state.groups ?? {};
  const byId = new Map(rows.map(row => [row.id, row]));
  const patches = computeShardFrames(rows, segments, state, overrides)
    .filter(entry => matchesFilter(entry, byId.get(entry.frame.id), filter, groups))
    .map(entry => ({ frame: entry.frame }));
  return buildShardChanges(db, patches);
}

/**
 * Rewrites the searchable copy of the frames matching the filter, inside the
 * caller's DIRECTORY lock. Reads committed state, so callers invoke this after
 * their metadata commit.
 */
export async function syncShardFrames(db: IDBDatabase, filter: ShardSyncFilter): Promise<void> {
  await writeShardChanges(db, await buildSyncChanges(db, filter));
}