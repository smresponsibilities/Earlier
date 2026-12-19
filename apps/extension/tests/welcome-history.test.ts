import { describe, expect, it } from 'vitest';
import { dayMs, groupDays, prepareHistory, validExclusion } from '../entrypoints/welcome/history';

const now = Date.UTC(2026, 11, 18, 12);
describe('welcome history filtering', () => {
  it('keeps only origins and visit times, with most recent first', () => {
    const result = prepareHistory([
      { url: 'https://docs.example.org/secret-account-identifier', lastVisitTime: now - 10 },
      { url: 'https://news.example.org/guides', lastVisitTime: now },
    ], now, []);
    expect(result).toEqual([
      { origin: 'https://news.example.org', ts: now },
      { origin: 'https://docs.example.org', ts: now - 10 },
    ]);
    expect(groupDays(result)[0]?.[1]).toBe(2);
  });
  it('filters sensitive, blocked, stale and token URLs', () => {
    const values = ['https://domain.org/oauth', 'https://safe.example/?token=secret',
      'https://safe.example/#secret=abc', 'https://private.test/notes', 'file:///home/archive',
      'https://1password.com/example', 'https://addons.mozilla.org/example'];
    expect(prepareHistory(values.map(url => ({ url, lastVisitTime: now })).concat([
      { url: 'https://docs.example.org/', lastVisitTime: now - 8 * dayMs },
      { url: 'https://future.example.org/', lastVisitTime: now + 1 },
    ]), now, ['private.test'])).toEqual([]);
  });
  it('keeps benign query and anchor visits without persisting details or duplicate rows', () => {
    expect(prepareHistory([
      { url: 'https://docs.example.org/guide?q=private-words#paragraph-2', lastVisitTime: now },
      { url: 'https://docs.example.org/different?section=42', lastVisitTime: now },
      { url: 'https://docs.example.org/#/oauth?code=not-for-storage', lastVisitTime: now - 1 },
    ], now, [])).toEqual([{ origin: 'https://docs.example.org', ts: now }]);
  });
  it('caps imports and only accepts safe hostname rules', () => {
    expect(prepareHistory(Array.from({ length: 2004 }, (_, i) => ({
      url: 'https://domain.org/post-' + i, lastVisitTime: now - i,
    })), now, [])).toHaveLength(2000);
    expect(validExclusion(' *.EXAMPLE.ORG ')).toBe('*.example.org');
    expect(() => validExclusion('https://example.org/private')).toThrow();
  });
});
