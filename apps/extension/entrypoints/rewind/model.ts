import { clusterVisits } from '../../../../packages/core/src/chaptering';

export interface Moment { id: string; ts: number; origin: string; frame?: string; segment?: string; group?: string; title?: string; scrollRatio?: number; snippet?: string }
export interface Block { id: string; moments: Moment[]; detours: Moment[]; origin: string; start: number; end: number; segment?: string }
export function safeOrigin(raw: string): string | undefined {
  try {
    const u = new URL(raw);
    if ((u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password &&
        u.pathname === '/' && !u.search && !u.hash) return u.origin;
  } catch { return undefined; }
  return undefined;
}
export function dayKey(ts: number): string {
  const d = new Date(ts);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}
export function hostnameOf(origin: string): string {
  try { return new URL(origin).hostname.replace(/^www\./u, ''); } catch { return origin; }
}
// Stable per-origin pseudo tab identity so SegmentClusterer can tell origin
// switches apart without any real tab IDs (which are not persisted).
const originTabs = new Map<string, number>();
function originTab(origin: string): number {
  let tab = originTabs.get(origin);
  if (tab === undefined) { tab = originTabs.size + 1; originTabs.set(origin, tab); }
  return tab;
}
const DETOUR_WINDOW = 90_000;
export function cluster(moments: readonly Moment[]): Block[] {
  const sorted = [...moments].sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id))
    .filter(m => Number.isFinite(m.ts) && safeOrigin(m.origin));
  // SegmentClusterer classifies short Comms/Media origin switches as detours
  // of the surrounding work. Persisted group/segment keys still own block
  // boundaries, so renames, pins and splits survive intact.
  const detourIds = new Set(clusterVisits(sorted.map((m, i) => ({
    id: m.id,
    at: m.ts,
    day: dayKey(m.ts),
    dwellMs: i + 1 < sorted.length ? Math.max(0, sorted[i + 1]!.ts - m.ts) : 0,
    tabId: originTab(m.origin),
    url: m.origin,
    title: m.title ?? hostnameOf(m.origin),
  }))).flatMap(segment => segment.detours.map(visit => visit.id)));
  const blocks: Block[] = [];
  const indexed = new Map<string, Block>();
  for (const m of sorted) {
    if (!Number.isFinite(m.ts) || !safeOrigin(m.origin)) continue;
    const key = m.group ? 'group:' + m.group + ':' + dayKey(m.ts) + ':' + m.origin : m.segment ? 'segment:' + m.segment + ':' + dayKey(m.ts) + ':' + m.origin : undefined;
    const parent = blocks.at(-1);
    if (detourIds.has(m.id) && parent && parent.origin !== m.origin && m.ts - parent.end <= DETOUR_WINDOW) {
      parent.detours.push(m);
      parent.end = m.ts;
      continue;
    }
    const last = key ? indexed.get(key) : parent;
    if (last && m.origin === last.origin && (m.group || m.segment === last.segment) && (m.group || m.segment || (m.ts - last.end <= 480000 &&
        m.ts - last.start <= 2700000)) && dayKey(m.ts) === dayKey(last.start)) {
      last.moments.push(m); last.end = m.ts;
    } else {
      const b: Block = { id: key ?? m.id, origin: m.origin, start: m.ts, end: m.ts, moments: [m], detours: [], ...(m.segment ? {segment:m.segment} : {}) };
      blocks.push(b);
      if (key) indexed.set(key, b);
    }
  }
  return blocks;
}
