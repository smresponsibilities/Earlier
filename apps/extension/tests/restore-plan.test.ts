import { describe, expect, it } from 'vitest';
import { dedupeSites, mergeShelf, planRestore, planSweep, type SweepTab } from '../entrypoints/popup/restore-plan';

describe('tab restore planning', () => {
  it('deduplicates origins in first-seen order and drops non-web URLs', () => {
    expect(dedupeSites([
      'https://a.example/page?query=1', 'https://a.example/other', 'http://b.example:8080/x',
      'chrome://settings', 'javascript:alert(1)', 'https://user:pass@c.example/', undefined, null, '',
    ])).toEqual(['https://a.example', 'http://b.example:8080']);
  });
  it('marks restores above twelve tabs for confirmation', () => {
    const twelve = Array.from({length: 12}, (_, i) => `https://site${i}.example/`);
    expect(planRestore(['https://a.example/x', 'https://a.example/y', 'https://b.example']).needsConfirm).toBe(false);
    expect(planRestore([...twelve, 'https://z.example/']).needsConfirm).toBe(true);
    const plan = planRestore(['https://a.example/x', 'https://a.example/y']);
    expect(plan.sites).toEqual(['https://a.example']);
  });
});

describe('confirmed tab sweep planning', () => {
  const tabs: SweepTab[] = [
    {id: 1, pinned: true, url: 'https://pinned.example/a'},
    {id: 2, url: 'https://docs.example/page?x=1'},
    {id: 3, url: 'https://docs.example/other'},
    {id: 4, url: 'chrome://settings'},
    {id: 5},
    {id: 6, pinned: false, url: 'https://keep.example/'},
  ];
  it('closes only unpinned readable web tabs and preserves pinned, active and uncertain tabs', () => {
    const plan = planSweep(tabs, 6);
    expect(plan.closeIds).toEqual([2, 3]);
    expect(plan.recordSites).toEqual(['https://docs.example']);
    expect(plan.preserved.map(entry => entry.id)).toEqual([1, 4, 5, 6]);
    expect(plan.preserved.find(entry => entry.id === 1)?.pinned).toBe(true);
  });
  it('keeps the active tab even when it is a readable web page', () => {
    const plan = planSweep([{id: 9, url: 'https://active.example/'}], 9);
    expect(plan.closeIds).toEqual([]);
    expect(plan.recordSites).toEqual([]);
  });
  it('merges swept origins into the shelf and refuses overflow', () => {
    expect(mergeShelf(['https://a.example/x'], ['https://a.example/y', 'https://b.example/z'])).toEqual(['https://a.example', 'https://b.example']);
    expect(() => mergeShelf(Array.from({length: 100}, (_, i) => `https://s${i}.example/`), ['https://more.example/'])).toThrow('shelf-full');
  });
});