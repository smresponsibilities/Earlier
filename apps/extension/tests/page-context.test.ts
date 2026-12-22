import { describe, expect, it } from 'vitest';
import { parsePageContextResult, pageContextScript } from '../media/page-context';
import { stripTrackingQuery } from '../../../packages/core/src/policy';

describe('opt-in page context extraction (T-33)', () => {
  it('keeps the injected helper small and self-contained', () => {
    const source = pageContextScript.toString();
    expect(source.length).toBeLessThan(4096);
    expect(source).not.toMatch(/\bimport\b/);
    expect(source).not.toMatch(/fetch|XMLHttpRequest|localStorage/);
  });

  it('bounds and sanitizes extractor results, rejecting malformed payloads', () => {
    expect(parsePageContextResult(null)).toBeUndefined();
    expect(parsePageContextResult({ text: 'no scroll' })).toBeUndefined();
    expect(parsePageContextResult({ scrollRatio: 4 })).toBeUndefined();
    const parsed = parsePageContextResult({
      title: '  Article  ',
      headings: ['First', '   ', 'Second'.repeat(100)],
      text: '  visible words  '.repeat(200),
      scrollRatio: 0.55,
      anchor: 'target-section',
    });
    expect(parsed?.title).toBe('Article');
    expect(parsed?.headings).toHaveLength(2);
    expect(parsed?.headings[1]!.length).toBeLessThanOrEqual(200);
    expect(parsed?.text!.length).toBeLessThanOrEqual(1200);
    expect(parsed?.scrollRatio).toBe(0.55);
    expect(parsed?.anchor).toBe('target-section');
  });

  it('strips tracking parameters and keeps meaningful queries', () => {
    expect(stripTrackingQuery('https://example.test/post?utm_source=x&id=7#frag'))
      .toBe('https://example.test/post?id=7');
    expect(stripTrackingQuery('https://example.test/?fbclid=1&gclid=2')).toBe('https://example.test/');
    expect(stripTrackingQuery('https://example.test/login')).toBe('https://example.test/login');
    expect(stripTrackingQuery('not a url')).toBeUndefined();
  });
});
