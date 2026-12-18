import { describe, expect, it } from 'vitest';
import { IMPORT_LIMIT, parseImport } from '../entrypoints/popup/import';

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
