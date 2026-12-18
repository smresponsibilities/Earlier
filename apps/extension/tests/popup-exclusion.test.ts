import { describe, expect, it } from 'vitest';
import { exclusionHost } from '../entrypoints/popup/exclusion';

describe('popup capture exclusion', () => {
  it('keeps only the normalized exact host', () => {
    expect(exclusionHost('https://Docs.Example./page?secret=yes#fragment')).toBe('docs.example');
    expect(exclusionHost('https://bücher.example/path')).toBe('xn--bcher-kva.example');
  });
  it.each(['chrome://extensions', 'https://localhost/', 'https://[::1]/', 'https://user:secret@site.example/', 'https:///site.example/'])(
    'does not persist unsupported policy rules: %s', url => {
      expect(() => exclusionHost(url)).toThrow();
    },
  );
});
