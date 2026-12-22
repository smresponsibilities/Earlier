// Pure Tab Restore / Parachute planning (T-10/T-36). No browser API access:
// the Recovery component applies these plans and must persist and verify the
// recovery record before any tab closes.
import { safeSite } from './import';

export const RESTORE_CONFIRM_ABOVE = 12;
export const SHELF_LIMIT = 100;

export type SweepTab = { id: number; pinned?: boolean; url?: string; title?: string };
export type SweepPlan = {
  closeIds: number[];
  recordSites: string[];
  preserved: { id: number; label: string; pinned: boolean }[];
};

/** Deduplicate valid http(s) origins (safeSite maps URLs to origins) in first-seen order. */
export function dedupeSites(sites: readonly (string | undefined | null)[]): string[] {
  const origins = new Set<string>();
  for (const site of sites) {
    const origin = safeSite(site ?? undefined);
    if (origin !== undefined) origins.add(origin);
  }
  return [...origins];
}

/** Confirmed window restore: dedupe shelf origins and mark when the user must confirm (>12 tabs). */
export function planRestore(sites: readonly string[]): { sites: string[]; needsConfirm: boolean } {
  const deduped = dedupeSites(sites);
  return { sites: deduped, needsConfirm: deduped.length > RESTORE_CONFIRM_ABOVE };
}

/**
 * Build the user-confirmed sweep plan. Fail closed: only tabs with a readable
 * http(s) origin that are not pinned and not the active tab may close. Pinned,
 * active and uncertain (unreadable) tabs are preserved by default.
 */
export function planSweep(tabs: readonly SweepTab[], activeId: number | undefined): SweepPlan {
  const origins = new Set<string>();
  const closeIds: number[] = [];
  const preserved: SweepPlan['preserved'] = [];
  for (const tab of tabs) {
    if (!Number.isSafeInteger(tab.id) || tab.id < 0) continue;
    const origin = safeSite(tab.url ?? undefined);
    if (tab.pinned === true || tab.id === activeId || !origin) {
      preserved.push({ id: tab.id, label: origin ?? tab.title ?? '', pinned: tab.pinned === true });
      continue;
    }
    if (!origins.has(origin)) origins.add(origin);
    closeIds.push(tab.id);
  }
  return { closeIds, recordSites: [...origins], preserved };
}

/** Merge swept origins into the shelf; refuse when the merged shelf would overflow. */
export function mergeShelf(existing: readonly string[], additions: readonly string[]): string[] {
  const merged = dedupeSites([...existing, ...dedupeSites(additions)]);
  if (merged.length > SHELF_LIMIT) throw new Error('shelf-full');
  return merged;
}