import { hostname, tokenize } from './chaptering.ts';

export interface SearchFrame {
  id: string;
  day: string;
  title: string;
  url: string;
  headings?: readonly string[];
  visibleText?: string;
  pinned?: boolean;
  bucket?: string;
}
export interface SearchHit { id: string; day: string; score: number; snippet: string; title: string }
type Posting = Map<string, number>;
interface StoredFrame { value: SearchFrame; length: number; terms: Posting }
const compare = (a: string, b: string): number => a < b ? -1 : a === b ? 0 : 1;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;

interface Filters { domain?: string; after?: string; before?: string; pinned?: boolean; bucket?: string }
export function queryMonthRange(query: string): { after?: string; before?: string } {
  const { filters } = parse(query);
  return filters.after !== undefined || filters.before !== undefined
    ? { ...(filters.after === undefined ? {} : { after: filters.after }), ...(filters.before === undefined ? {} : { before: filters.before }) }
    : {};
}
function parse(query: string): { terms: string[]; filters: Filters } {
  const filters: Filters = {};
  const text = query.replace(/(^|\s)(domain|after|before|pinned|bucket):(?:"([^"]+)"|([^\s"]+))/gi,
    (_full: string, _space: string, key: string, quoted?: string, bare?: string) => {
      const value = (quoted ?? bare ?? '').toLowerCase();
      switch (key.toLowerCase()) {
        case 'domain': filters.domain = value.replace(/^www\./, '').replace(/\.$/, ''); break;
        case 'after': if (DATE.test(value)) filters.after = value; break;
        case 'before': if (DATE.test(value)) filters.before = value; break;
        case 'pinned': if (value === 'true' || value === 'false') filters.pinned = value === 'true'; break;
        case 'bucket': filters.bucket = value; break;
      }
      return ' ';
    });
  return { terms: [...new Set(tokenize(text))], filters };
}
function matches(frame: SearchFrame, filters: Filters): boolean {
  const host = filters.domain === undefined ? '' : hostname(frame.url);
  return (filters.domain === undefined || (host === filters.domain || host.endsWith('.' + filters.domain))) &&
    (filters.after === undefined || frame.day >= filters.after) &&
    (filters.before === undefined || frame.day <= filters.before) &&
    (filters.pinned === undefined || Boolean(frame.pinned) === filters.pinned) &&
    (filters.bucket === undefined || frame.bucket?.toLowerCase() === filters.bucket);
}
function snippet(frame: SearchFrame, terms: readonly string[]): string {
  for (const raw of [frame.visibleText, ...(frame.headings ?? []), frame.title]) {
    if (!raw) continue;
    const normalized = raw.normalize('NFKC').replace(/\s+/g, ' ').trim();
    const lower = normalized.toLowerCase();
    const indexes = terms.map(term => lower.indexOf(term)).filter(index => index >= 0);
    if (!indexes.length) continue;
    const start = Math.max(0, Math.min(...indexes) - 45);
    return (start ? '…' : '') + normalized.slice(start, start + 160) + (normalized.length > start + 160 ? '…' : '');
  }
  return frame.title.slice(0, 160);
}

class Shard {
  readonly postings = new Map<string, Posting>();
  readonly frames = new Map<string, StoredFrame>();
  private sortedTerms: string[] | undefined;
  totalLength = 0;
  remove(id: string): void {
    const frame = this.frames.get(id);
    if (!frame) return;
    this.frames.delete(id);
    this.totalLength -= frame.length;
    for (const term of frame.terms.keys()) {
      const postings = this.postings.get(term);
      postings?.delete(id);
      if (postings?.size === 0) {
        this.postings.delete(term);
        this.sortedTerms = undefined;
      }
    }
  }
  upsert(value: SearchFrame): void {
    this.remove(value.id);
    const terms: Posting = new Map();
    let length = 0;
    const fields: [string, number][] = [
      [value.title, 3], [(value.headings ?? []).join(' '), 2],
      [value.url, 1.8], [value.visibleText ?? '', 1],
    ];
    for (const [field, boost] of fields) for (const token of tokenize(field)) {
      terms.set(token, (terms.get(token) ?? 0) + boost);
      length++;
    }
    for (const [term, weight] of terms) {
      let posting = this.postings.get(term);
      if (!posting) { posting = new Map(); this.postings.set(term, posting); this.sortedTerms = undefined; }
      posting.set(value.id, weight);
    }
    this.totalLength += length;
    this.frames.set(value.id, { value, terms, length });
  }
  expand(prefix: string): string[] {
    if (this.postings.has(prefix) && prefix.length < 2) return [prefix];
    const terms = this.sortedTerms ??= [...this.postings.keys()].sort(compare);
    let low = 0, high = terms.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      // middle is strictly below terms.length while low < high.
      if (terms[middle]! < prefix) low = middle + 1; else high = middle;
    }
    const result: string[] = this.postings.has(prefix) ? [prefix] : [];
    for (; result.length < 48; low++) {
      const candidate = terms[low];
      if (!candidate?.startsWith(prefix)) break;
      if (candidate !== prefix) result.push(candidate);
    }
    return result;
  }
}

/** Offline BM25 over addressable calendar-month shards; no storage I/O in core. */
export class SearchIndex {
  private readonly months = new Map<string, Shard>();
  private readonly frameMonths = new Map<string, string>();
  upsert(frame: SearchFrame): void {
    if (!DATE.test(frame.day) || !frame.id) throw new Error('Search frame requires day and ID');
    this.remove(frame.id);
    const month = frame.day.slice(0, 7);
    const shard = this.months.get(month) ?? new Shard();
    shard.upsert({ ...frame, headings: frame.headings ? [...frame.headings] : undefined });
    this.months.set(month, shard);
    this.frameMonths.set(frame.id, month);
  }
  remove(id: string): void {
    const month = this.frameMonths.get(id);
    if (!month) return;
    const shard = this.months.get(month);
    shard?.remove(id);
    if (shard?.frames.size === 0) this.months.delete(month);
    this.frameMonths.delete(id);
  }
  /** A serializable boundary for future IDB integration. */
  exportMonth(month: string): SearchFrame[] {
    return [...(this.months.get(month)?.frames.values() ?? [])].map(({ value }) =>
      ({ ...value, headings: value.headings ? [...value.headings] : undefined }));
  }
  importMonth(month: string, frames: readonly SearchFrame[]): void {
    if (!MONTH.test(month) || frames.some(frame => !frame.id || !DATE.test(frame.day) || !frame.day.startsWith(month + '-')) ||
      new Set(frames.map(frame => frame.id)).size !== frames.length) throw new Error('Invalid search shard');
    for (const id of this.months.get(month)?.frames.keys() ?? []) this.remove(id);
    for (const frame of frames) this.upsert(frame);
  }
  search(query: string, options: { month?: string; limit?: number } = {}): SearchHit[] {
    const { terms, filters } = parse(query);
    const limit = options.limit ?? 20;
    if (!Number.isInteger(limit) || limit < 0) throw new Error('Invalid result limit');
    const selected = [...this.months.entries()].filter(([key]) =>
      (options.month === undefined || key === options.month) &&
      (filters.after === undefined || key >= filters.after.slice(0, 7)) &&
      (filters.before === undefined || key <= filters.before.slice(0, 7))).map(([, shard]) => shard);
    let count = 0, totalLength = 0;
    for (const shard of selected) { count += shard.frames.size; totalLength += shard.totalLength; }
    const meanLength = totalLength / count || 1;
    const scores = new Map<StoredFrame, number>();
    if (!terms.length) {
      for (const shard of selected) for (const doc of shard.frames.values()) scores.set(doc, 0);
    }
    for (const term of terms) {
      const expansions = new Set(selected.flatMap(shard => shard.expand(term)));
      const best = new Map<StoredFrame, number>();
      for (const expanded of expansions) {
        const postings = selected.flatMap(shard => {
          const posting = shard.postings.get(expanded);
          return posting ? [{ shard, posting }] : [];
        });
        const df = postings.reduce((sum, { posting }) => sum + posting.size, 0);
        const idf = Math.log(1 + (count - df + 0.5) / (df + 0.5));
        for (const { shard, posting } of postings) for (const [id, tf] of posting) {
          const doc = shard.frames.get(id)!;
          const score = idf * (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * doc.length / meanLength)) *
            (expanded === term ? 1 : 0.7);
          if (score > (best.get(doc) ?? 0)) best.set(doc, score);
        }
      }
      for (const [doc, score] of best) scores.set(doc, (scores.get(doc) ?? 0) + score);
    }
    return [...scores].filter(([doc]) => matches(doc.value, filters))
      .sort(([a, sa], [b, sb]) => sb - sa || compare(b.value.day, a.value.day) || compare(a.value.id, b.value.id))
      .slice(0, limit).map(([doc, score]) => ({ id: doc.value.id, day: doc.value.day, score, snippet: snippet(doc.value, terms), title: doc.value.title }));
  }
}
