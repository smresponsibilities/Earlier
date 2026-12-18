import { describe, expect, it } from 'vitest';
import { IMPORT_LIMIT, parseImport, siteMonogram } from '../entrypoints/popup/import';

describe('T‑10 local site recovery imports', () => {
  it('imports only origins, rejects credentials/unsafe URLs, counts duplicates', () => {
    const x = parseImport('https://example.test/path?q=secret | Private\nhttps://example.test/#foo | Again\nfile:///tmp/cookie | Bad\nhttps://secret:p@example.test | Bad\n', 'onetab');
    expect(x).toEqual({sites:['https://example.test'], ignored:3});
  });
  it('accepts documented Session Buddy JSON and quoted CSV', () => {
    expect(parseImport(JSON.stringify({collections:[{folders:[{links:[{url:'https://example.test/a',favIconUrl:'https://ignored.test'}]}]}]}),'session-json').sites).toEqual(['https://example.test']);
    const csv='Collection,Folder,Title,URL\r\n"Team, A",Docs,"Title ""escaped""",https://example.test/path\r\nTeam,Docs,"line\nbreak",http://loop.test:87/a';
    expect(parseImport(csv,'session-csv').sites).toEqual(['https://example.test','http://loop.test:87']);
    expect(()=>parseImport('Title\nNo url','session-csv')).toThrow('URL column');
    expect(()=>parseImport('URL\n"unfinished','session-csv')).toThrow('quote');
  });
  it('accepts Toby collection cards, ignores unrelated URLs and bounds depth and size', () => {
    const x=parseImport(JSON.stringify({lists:[{cards:[{url:'https://example.test/card',img:'https://ignored.test'}]}],arbitrary:{url:'https://ignored.test'}}),'toby');
    expect(x.sites).toEqual(['https://example.test']);
    expect(()=>parseImport('é'.repeat(IMPORT_LIMIT),'onetab')).toThrow('256 KiB');
    expect(()=>parseImport('['.repeat(15)+'{}'+']'.repeat(15),'toby')).toThrow('structure budget');
    expect(parseImport(Array.from({length:102},(_,i)=>'https://host'+i+'.test').join('\n'),'onetab')).toMatchObject({ignored:2});
  });
});

describe('T-14 offline recovery-site monograms', () => {
  it('uses the visible hostname only and remains deterministic across URL variants', () => {
    expect(siteMonogram('https://WWW.Example.test./path?secret#private')).toBe('EX');
    expect(siteMonogram('http://example.test:8000/')).toBe('EX');
    expect(siteMonogram('http://localhost:3000')).toBe('LO');
    expect(siteMonogram('http://127.0.0.1:3000')).toBe('IP');
    expect(siteMonogram('http://[::1]')).toBe('IP');
    expect(siteMonogram('https://例え.test/')).toBe('ID');
  });
  it('does not admit userinfo, markup, arbitrary objects or non-web URLs as icons', () => {
    for (const input of ['file:///private', 'data:image/svg+xml,<svg/>', 'https://private@example.test', '<img>', {favicon:'https://example.test/icon.png'}]) {
      expect(siteMonogram(input)).toBe('–');
    }
    const result = parseImport(JSON.stringify({tabs:[{url:'https://example.test/path',favIconUrl:'https://unrelated.test/pixel'}]}), 'session-json');
    expect(result.sites.map(siteMonogram)).toEqual(['EX']);
    expect(JSON.stringify(result)).not.toContain('unrelated.test');
  });
});
