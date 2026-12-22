import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clusterVisits, SegmentClusterer, SegmentEditor, TopicOrganizer, tokenize } from '../src/chaptering.ts';
import { SearchIndex, queryMonthRange } from '../src/search.ts';
import { sampleTrace, visit } from '../fixtures/segment-trace.ts';

test('500-event ping-pong trace absorbs detours and splits sustained unrelated search', context => {
  const events = sampleTrace();
  assert.equal(events.length, 500);
  const engine = new SegmentClusterer();
  const timings: number[] = [];
  for (const event of events) {
    const start = performance.now();
    engine.consume(event);
    timings.push(performance.now() - start);
  }
  const segments = engine.segments();
  assert.equal(segments.length, 2);
  assert.equal(segments[0].detours.length, 50);
  assert.ok(segments[0].frames.some(frame => frame.tabId === 3));
  assert.equal(segments[1].frames[0].title, 'Holiday flight search');
  assert.deepEqual(clusterVisits([...events].reverse()), segments);
  const p95 = timings.sort((a, b) => a - b)[Math.floor(timings.length * 0.95)];
  context.diagnostic('Clustering p95: ' + p95.toFixed(3) + ' ms per event');
  assert.ok(p95 < 10);
});

test('idle, local day rollover and segment cap take precedence over detours', () => {
  assert.equal(clusterVisits([visit('a', 0), visit('b', 500_000)]).length, 1);
  assert.equal(clusterVisits([visit('a', 0), visit('b', 500_001)]).length, 2);
  assert.equal(clusterVisits([visit('a', 0), visit('b', 1, { day: '2026-12-18' })]).length, 2);
  assert.equal(clusterVisits([visit('a', 0, { dwellMs: 3_000_000 }), visit('b', 2_700_000)]).length, 2);
  assert.equal(clusterVisits([visit('a', 0), visit('b', 1, { tabId: 2, url: 'https://slack.com/', dwellMs: 90_000 })])[0].detours.length, 0);
});

test('duplicate or unsorted event inputs fail without swallowing future events', () => {
  const engine = new SegmentClusterer();
  engine.consume(visit('a', 20));
  assert.throws(() => engine.consume(visit('b', 0)), /order/);
  assert.throws(() => engine.consume(visit('a', 21)), /unique/);
  engine.consume(visit('b', 21));
  assert.deepEqual(engine.segments()[0].frames.map(frame => frame.id), ['a', 'b']);
});

test('related segments from separate days group into topic lanes', () => {
  const segments = clusterVisits([
    visit('a', 0), visit('b', 600_000, { day: '2026-12-18' }),
    visit('c', 1_200_000, { day: '2026-12-18', title: 'Figma design system', url: 'https://figma.com/' }),
  ]);
  assert.deepEqual(new TopicOrganizer().organize(segments).map(lane => [lane.bucket, lane.segments.length]), [
    ['Coding & Docs', 2], ['Design', 1],
  ]);
});

test('merge/split/rename/pin preserve frame ownership, privacy hiding is non-destructive', () => {
  const frames = sampleTrace();
  const editor = new SegmentEditor(clusterVisits(frames));
  const [a, b] = editor.segments();
  editor.pinSegment(b.id);
  editor.mergeSegments(a.id, b.id);
  editor.renameSegment(a.id, 'Project Earlier');
  editor.splitSegmentAtFrame(a.id, b.frames[0].id);
  const segments = editor.segments();
  assert.equal(segments[0].title, 'Project Earlier');
  assert.ok(segments.every(segment => segment.pinned));
  const stored = segments.flatMap(segment => [...segment.frames, ...segment.detours]).map(frame => frame.id).sort();
  assert.deepEqual(stored, frames.map(frame => frame.id).sort());
  editor.hideDomainFromOverview('flight.example');
  assert.equal(editor.overview().length, 1);
  assert.equal(editor.segments().length, 2);
});

test('BM25 title boost, prefix, operators, script bigrams, and shard hydration', () => {
  const index = new SearchIndex();
  const rows = [
    { id: 'a', day: '2026-12-17', title: 'Renderer guard', url: 'https://docs.example.com/', pinned: true, bucket: 'Coding & Docs' },
    { id: 'b', day: '2026-12-08', title: 'Review', url: 'https://example.com/', visibleText: 'Renderer guide' },
    { id: 'c', day: '2026-11-19', title: '東京旅行', url: 'https://example.jp/' },
    { id: 'd', day: '2026-12-19', title: 'नमस्तेभारत', url: 'https://example.in/' },
  ];
  for (const row of rows) index.upsert(row);
  assert.deepEqual(index.search('renderer').map(hit => hit.id), ['a', 'b']);
  assert.deepEqual(index.search('rend pinned:true domain:example.com after:2026-12-16 before:2026-12-18 bucket:"Coding & Docs"').map(hit => hit.id), ['a']);
  assert.deepEqual(index.search('東京').map(hit => hit.id), ['c']);
  assert.ok(tokenize('नमस्तेभारत').length > 1);
  assert.deepEqual(index.search('भारत').map(hit => hit.id), ['d']);
  assert.deepEqual(index.search('東京', { month: '2026-12' }), []);
  assert.equal(index.search('renderer')[1].snippet, 'Renderer guide');
  index.upsert({ ...rows[0], day: '2026-11-19', title: 'Moved to November' });
  assert.equal(index.search('renderer', { month: '2026-12' }).length, 1);
  const hydrated = new SearchIndex();
  hydrated.importMonth('2026-11', index.exportMonth('2026-11'));
  assert.deepEqual(hydrated.search('東京'), index.search('東京', { month: '2026-11' }));
  assert.throws(() => hydrated.importMonth('2026-11', rows), /invalid/i);
  assert.deepEqual(hydrated.search('東京').map(hit => hit.id), ['c']);
  hydrated.remove('c');
  assert.deepEqual(hydrated.search('東京'), []);
});

test('ranked prefix search meets 60 ms budget on a 10,000-frame synthetic benchmark', context => {
  const index = new SearchIndex();
  for (let i = 0; i < 10_000; i++) index.upsert({
    id: String(i), day: '2026-12-17', title: i % 200 === 0 ? 'renderer reference' : 'Documentation ' + i,
    url: 'https://docs.example/', visibleText: 'Browser workflow for book and example',
  });
  const start = performance.now();
  const found = index.search('rend', { month: '2026-12' });
  const elapsed = performance.now() - start;
  assert.equal(found.length, 20);
  assert.match(found[0].snippet, /renderer/);
  assert.ok(elapsed < 60, 'search took ' + elapsed + ' ms');
  context.diagnostic('Cold prefix search over 10,000 frames: ' + elapsed.toFixed(2) + ' ms');
});

test('matches NFKC text in the visible snippet as well as the index', () => {
  const idx = new SearchIndex();
  idx.upsert({id:'nfkc', day:'2026-12-18', url:'https://example.org', title:'Fallback title',
    visibleText:'Useful search context: Ｆｕｌｌｗｉｄｔｈ text and a ﬂag.'});
  const [result] = idx.search('fullwidth flag domain:www.example.org.');
  assert.equal(result?.id,'nfkc');
  assert.match(result?.snippet ?? '',/Fullwidth text and a flag/);
});

test('hits carry their day and title, and month ranges parse from after:/before:', () => {
  const idx = new SearchIndex();
  idx.upsert({id:'dayhit', day:'2026-11-20', url:'https://example.org', title:'November label'});
  const [hit] = idx.search('november');
  assert.deepEqual(hit, {id:'dayhit', day:'2026-11-20', score:hit?.score, snippet:hit?.snippet, title:'November label'});
  assert.deepEqual(queryMonthRange('label after:2026-12-01 before:2026-12-31 pinned:true'),
    {after:'2026-12-01', before:'2026-12-31'});
  assert.deepEqual(queryMonthRange('plain terms domain:example.org'), {});
  assert.deepEqual(queryMonthRange('after:not-a-date'), {});
});
