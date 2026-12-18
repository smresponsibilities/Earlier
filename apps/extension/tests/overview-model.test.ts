import { describe, expect, it } from 'vitest';
import { cluster, dayKey, safeOrigin } from '../entrypoints/rewind/model';
describe('overview privacy and organization', () => {
  it('accepts only bare HTTP(S) origins', () => {
    expect(safeOrigin('https://example.test:5500/')).toBe('https://example.test:5500');
    for (const u of ['javascript:0', 'file:///tmp/x', 'https://u:p@example.test', 'https://example.test/a', 'https://example.test/?token=x', 'https://example.test/#x']) expect(safeOrigin(u)).toBeUndefined();
  });
  it('splits on different origin, long idle gap, and midnight', () => {
    const t = +new Date(2026, 11, 18, 23, 58);
    const m = (id: string, min: number, origin = 'https://a.test') => ({id, ts: t + min * 60000, origin});
    expect(cluster([m('d', 3), m('a', 0), m('b', 1), m('c', 1.5, 'https://b.test'), m('e', 15)]).map(x => x.moments.map(y => y.id))).toEqual([['a','b'],['c'],['d'],['e']]);
    expect(dayKey(t)).toBe('2026-12-18');
  });
});
