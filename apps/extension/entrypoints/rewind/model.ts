export interface Moment { id: string; ts: number; origin: string; frame?: string }
export interface Block { id: string; moments: Moment[]; origin: string; start: number; end: number }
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
  for (const m of [...moments].sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id))) {
    if (!Number.isFinite(m.ts) || !safeOrigin(m.origin)) continue;
    const last = blocks.at(-1);
    if (last && m.origin === last.origin && m.ts - last.end <= 480000 &&
        m.ts - last.start <= 2700000 && dayKey(m.ts) === dayKey(last.start)) {
      last.moments.push(m); last.end = m.ts;
    } else blocks.push({ id: m.id, origin: m.origin, start: m.ts, end: m.ts, moments: [m] });
  }
  return blocks;
}
