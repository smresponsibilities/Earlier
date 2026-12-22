export interface Moment { id: string; ts: number; origin: string; frame?: string; segment?: string; group?: string; title?: string }
export interface Block { id: string; moments: Moment[]; origin: string; start: number; end: number; segment?: string }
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
export function cluster(moments: readonly Moment[]): Block[] {
  const blocks: Block[] = [];
  const indexed = new Map<string, Block>();
  for (const m of [...moments].sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id))) {
    if (!Number.isFinite(m.ts) || !safeOrigin(m.origin)) continue;
    const key = m.group ? 'group:' + m.group + ':' + dayKey(m.ts) + ':' + m.origin : m.segment ? 'segment:' + m.segment + ':' + dayKey(m.ts) + ':' + m.origin : undefined;
    const last = key ? indexed.get(key) : blocks.at(-1);
    if (last && m.origin === last.origin && (m.group || m.segment === last.segment) && (m.group || m.segment || (m.ts - last.end <= 480000 &&
        m.ts - last.start <= 2700000)) && dayKey(m.ts) === dayKey(last.start)) {
      last.moments.push(m); last.end = m.ts;
    } else {
      const b: Block = { id: key ?? m.id, origin: m.origin, start: m.ts, end: m.ts, moments: [m], ...(m.segment ? {segment:m.segment} : {}) };
      blocks.push(b);
      if (key) indexed.set(key, b);
    }
  }
  return blocks;
}
