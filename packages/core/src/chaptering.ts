/** One foreground visit. Callers supply finalized dwell and its local civil day. */
export interface Visit {
  readonly id: string;
  readonly at: number;
  readonly day: string;
  readonly dwellMs: number;
  readonly tabId: number;
  readonly openerTabId?: number;
  readonly url: string;
  readonly title: string;
  readonly headings?: readonly string[];
  readonly visibleText?: string;
}
export type Bucket = 'Coding & Docs' | 'Research' | 'Design' | 'Shopping' | 'Comms' | 'Media';
export interface Segment {
  readonly id: string;
  readonly title: string;
  readonly frames: readonly Visit[];
  readonly detours: readonly Visit[];
  readonly pinned: boolean;
}
const MINUTE = 60_000;
const MAX_IDLE = 8 * MINUTE;
const MAX_SEGMENT = 45 * MINUTE;
const DETOUR_MAX = 90_000;
const NO_SPACE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Devanagari}]/u;
const WORD = /[\p{L}\p{N}\p{M}]+/gu;
const STOP = new Set(['the', 'and', 'for', 'from', 'this', 'that', 'with']);
export function tokenize(input: string): string[] {
  const terms: string[] = [];
  for (const word of input.normalize('NFKC').toLowerCase().match(WORD) ?? []) {
    if (STOP.has(word)) continue;
    if (NO_SPACE.test(word)) {
      const units = word.match(/[\p{L}\p{N}]\p{M}*/gu) ?? [];
      if (units.length < 2) terms.push(word);
      else {
        let previous: string | undefined;
        for (const unit of units) {
          if (previous !== undefined) terms.push(previous + unit);
          previous = unit;
        }
      }
    } else terms.push(word);
  }
  return terms;
}
export function hostname(url: string): string {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
}
function hostIs(host: string, domain: string): boolean {
  return host === domain || host.endsWith('.' + domain);
}
const COMM = ['slack.com', 'mail.google.com', 'outlook.live.com', 'discord.com'];
const MEDIA = ['spotify.com', 'youtube.com', 'youtu.be', 'x.com', 'twitch.tv'];
const DESIGN = ['figma.com', 'behance.net', 'dribbble.com', 'canva.com'];
const SHOP = ['amazon.com', 'amazon.in', 'ebay.com', 'etsy.com', 'flipkart.com'];
const CODE = ['github.com', 'gitlab.com', 'stackoverflow.com', 'developer.mozilla.org', 'docs.python.org'];
const belongs = (host: string, list: readonly string[]): boolean => list.some(domain => hostIs(host, domain));
export function classify(frame: Visit): Bucket {
  const host = hostname(frame.url);
  if (belongs(host, COMM)) return 'Comms';
  if (belongs(host, MEDIA)) return 'Media';
  if (belongs(host, DESIGN)) return 'Design';
  if (belongs(host, SHOP)) return 'Shopping';
  if (belongs(host, CODE)) return 'Coding & Docs';
  return 'Research';
}
type Vector = Map<string, number>;
const vector = (text: string): Vector => {
  const result: Vector = new Map();
  for (const term of tokenize(text)) result.set(term, (result.get(term) ?? 0) + 1);
  return result;
};
const describe = (frame: Visit): string => [hostname(frame.url), frame.title, ...(frame.headings ?? [])].join(' ');
function overlap(a: Vector, b: Vector, weight: (term: string) => number): number {
  let dot = 0, normA = 0, normB = 0;
  for (const [term, count] of a) {
    const w = weight(term) ** 2;
    normA += count ** 2 * w;
    dot += count * (b.get(term) ?? 0) * w;
  }
  for (const [term, count] of b) normB += count ** 2 * weight(term) ** 2;
  return normA && normB ? dot / Math.sqrt(normA * normB) : 0;
}
type MutableSegment = { id: string; title: string; frames: Visit[]; detours: Visit[]; pinned: boolean };
function compareFrames(a: Visit, b: Visit): number { return a.at - b.at || (a.id < b.id ? -1 : a.id === b.id ? 0 : 1); }
function firstFrame(segment: Segment): Visit {
  const frame = segment.frames[0];
  if (!frame) throw new Error('Expected a nonempty segment: ' + segment.id);
  return frame;
}
const snapshot = (s: MutableSegment): Segment => ({ ...s, frames: [...s.frames], detours: [...s.detours] });

/** Incremental deterministic segmentation with active-document frequency statistics. */
export class SegmentClusterer {
  private readonly timeline: MutableSegment[] = [];
  private readonly documentFrequency: Vector = new Map();
  private readonly parents = new Map<number, number>();
  private readonly ids = new Set<string>();
  private activeTerms: Vector = new Map();
  private last: Visit | undefined;
  private activeTabs = new Set<number>();
  private seen = 0;

  consume(frame: Visit): void {
    if (!frame.id || this.ids.has(frame.id)) throw new Error('Visit IDs must be unique and nonempty');
    if (!Number.isFinite(frame.at) || !Number.isFinite(frame.dwellMs) || frame.dwellMs < 0 ||
      !/^\d{4}-\d\d-\d\d$/.test(frame.day) || (this.last && compareFrames(frame, this.last) < 0)) {
      throw new Error('Expected valid visits in timestamp/ID order');
    }
    this.ids.add(frame.id);
    if (frame.openerTabId !== undefined) this.parents.set(frame.tabId, frame.openerTabId);
    const terms = vector(describe(frame));
    let active = this.timeline.at(-1);
    const previous = this.last;
    const boundary = !active || !previous || previous.day !== frame.day ||
      frame.at - (previous.at + previous.dwellMs) > MAX_IDLE ||
      frame.at - firstFrame(active).at >= MAX_SEGMENT;
    const lastMain = active?.frames.at(-1);
    const detour = !boundary && lastMain && lastMain.tabId !== frame.tabId && frame.dwellMs < DETOUR_MAX &&
      (classify(frame) === 'Comms' || classify(frame) === 'Media');
    const novelty = !boundary && lastMain && frame.tabId !== lastMain.tabId &&
      !this.sameLineage(frame.tabId) && frame.dwellMs > DETOUR_MAX &&
      overlap(terms, this.activeTerms, term => 1 + Math.log((this.seen + 1) / ((this.documentFrequency.get(term) ?? 0) + 1))) < 0.12;
    if (!active || boundary || novelty) {
      active = { id: frame.id, title: frame.title || hostname(frame.url), frames: [], detours: [], pinned: false };
      this.timeline.push(active);
      this.activeTerms = new Map();
      this.activeTabs = new Set();
    }
    if (detour) active.detours.push(frame);
    else {
      active.frames.push(frame);
      this.activeTabs.add(frame.tabId);
      for (const [term, count] of terms) this.activeTerms.set(term, (this.activeTerms.get(term) ?? 0) + count);
      for (const term of terms.keys()) this.documentFrequency.set(term, (this.documentFrequency.get(term) ?? 0) + 1);
      this.seen++;
    }
    this.last = frame;
  }

  private sameLineage(tabId: number): boolean {
    // Bound traversal defensively even where malformed input reports cycles.
    const seen = new Set<number>();
    let tab: number | undefined = tabId;
    while (tab !== undefined && !seen.has(tab)) {
      if (this.activeTabs.has(tab)) return true;
      seen.add(tab);
      tab = this.parents.get(tab);
    }
    return false;
  }

  segments(): Segment[] { return this.timeline.map(snapshot); }
}
export function clusterVisits(frames: readonly Visit[]): Segment[] {
  const clusterer = new SegmentClusterer();
  for (const frame of [...frames].sort(compareFrames)) clusterer.consume(frame);
  return clusterer.segments();
}
export interface TopicLane { readonly id: string; readonly bucket: Bucket; readonly segments: readonly Segment[] }
export class TopicOrganizer {
  organize(segments: readonly Segment[]): TopicLane[] {
    const lanes: { id: string; bucket: Bucket; segments: Segment[]; terms: Set<string> }[] = [];
    for (const segment of [...segments].sort((a, b) => compareFrames(firstFrame(a), firstFrame(b)))) {
      const counts = new Map<Bucket, number>();
      for (const frame of segment.frames) {
        const bucket = classify(frame);
        counts.set(bucket, (counts.get(bucket) ?? 0) + Math.max(frame.dwellMs, 1));
      }
      const bucket = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
      if (!bucket) throw new Error('Expected a nonempty segment: ' + segment.id);
      const terms = new Set(tokenize([segment.title, ...segment.frames.map(describe)].join(' ')));
      let best: typeof lanes[number] | undefined;
      let score = 0.15;
      for (const lane of lanes) {
        if (lane.bucket !== bucket) continue;
        let common = 0;
        for (const term of terms) if (lane.terms.has(term)) common++;
        const similarity = common / (terms.size + lane.terms.size - common || 1);
        if (similarity >= score && (!best || similarity > score)) { best = lane; score = similarity; }
      }
      if (best) {
        best.segments.push(segment);
        for (const term of terms) best.terms.add(term);
      } else lanes.push({ id: segment.id, bucket, segments: [segment], terms });
    }
    return lanes.map(({id, bucket, segments: members}) => ({ id, bucket, segments: members }));
  }
}

/** Edit in-memory metadata only; persistence is owned by a later ticket. */
export class SegmentEditor {
  private items: Segment[];
  private readonly hidden = new Set<string>();
  constructor(segments: readonly Segment[]) { this.items = [...segments]; }
  private get(id: string): Segment {
    const segment = this.items.find(item => item.id === id);
    if (!segment) throw new Error('Unknown segment: ' + id);
    return segment;
  }
  private replace(id: string, next: Segment): void {
    this.items = this.items.map(item => item.id === id ? next : item);
  }
  renameSegment(id: string, title: string): void {
    if (!title.trim()) throw new Error('Title cannot be empty');
    this.replace(id, { ...this.get(id), title: title.trim() });
  }
  pinSegment(id: string, pinned = true): void { this.replace(id, { ...this.get(id), pinned }); }
  mergeSegments(idA: string, idB: string): void {
    if (idA === idB) throw new Error('Cannot merge a segment with itself');
    const a = this.get(idA), b = this.get(idB);
    this.replace(idA, {
      ...a, pinned: a.pinned || b.pinned, frames: [...a.frames, ...b.frames].sort(compareFrames),
      detours: [...a.detours, ...b.detours].sort(compareFrames)
    });
    this.items = this.items.filter(item => item.id !== idB);
  }
  splitSegmentAtFrame(id: string, frameId: string): string {
    const a = this.get(id);
    const index = a.frames.findIndex(frame => frame.id === frameId);
    const point = a.frames[index];
    if (index < 1 || !point) throw new Error('Split must leave a frame on both sides');
    let newId = id + ':' + point.id;
    while (this.items.some(item => item.id === newId)) newId += ':split';
    this.replace(id, { ...a, frames: a.frames.slice(0, index), detours: a.detours.filter(frame => compareFrames(frame, point) < 0) });
    this.items.push({ ...a, id: newId, frames: a.frames.slice(index), detours: a.detours.filter(frame => compareFrames(frame, point) >= 0) });
    return newId;
  }
  hideDomainFromOverview(domain: string, hidden = true): void {
    const host = hostname('https://' + domain);
    if (!host) throw new Error('Invalid domain');
    if (hidden) this.hidden.add(host);
    else this.hidden.delete(host);
  }
  segments(): Segment[] {
    return [...this.items].sort((a, b) => compareFrames(firstFrame(a), firstFrame(b))).map(item => ({
      ...item, frames: [...item.frames], detours: [...item.detours]
    }));
  }
  overview(): Segment[] {
    const hidden = [...this.hidden];
    const keeps = (frame: Visit): boolean => !hidden.some(domain => hostIs(hostname(frame.url), domain));
    return this.segments().flatMap(item => {
      const frames = item.frames.filter(keeps);
      const firstVisible = frames[0];
      if (!firstVisible) return [];
      const title = keeps(firstFrame(item)) ? item.title : firstVisible.title || hostname(firstVisible.url);
      return [{ ...item, title, frames, detours: item.detours.filter(keeps) }];
    });
  }
}
