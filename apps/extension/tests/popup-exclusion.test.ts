import { describe, expect, it } from 'vitest';
import { exclusionHost } from '../entrypoints/popup/exclusion';

describe('popup capture exclusion', () => {
  it('keeps only the normalized exact host', () => {
    expect(exclusionHost('https://Docs.Example./page?secret=yes#fragment')).toBe('docs.example');
    expect(exclusionHost('https://bücher.example/path')).toBe('xn--bcher-kva.example');
    expect(exclusionHost('http://localhost:5173/docs')).toBe('localhost');
    expect(exclusionHost('http://[::1]:5173/docs')).toBe('[::1]');
  });
  it.each(['chrome://extensions', 'https://user:secret@site.example/', 'https:///site.example/'])(
    'does not persist unsupported policy rules: %s', url => {
      expect(() => exclusionHost(url)).toThrow();
    },
  );
});
