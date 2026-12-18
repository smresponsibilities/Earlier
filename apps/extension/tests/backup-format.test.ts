import { describe, expect, it, vi } from 'vitest';
import { MAX_BACKUP_BYTES, parseBackup, readBackup } from '../entrypoints/rewind/backup-format';

const frameId = '12345678-1234-4123-a123-123456789abc';
const clean = {version:1, exclusions:['https://example.com'], labels:[{frameId,title:'My label'}], pins:[frameId]};
const parse = (v: unknown) => parseBackup(JSON.stringify(v));
describe('metadata backup v1', () => {
  it('round trips hostname and IPv6 loopback exclusions', async () => {
    const backup = {...clean, exclusions: ['https://example.com', 'https://localhost', 'https://[::1]']};
    expect(parse(backup)).toEqual(backup);
    await expect(readBackup({size:JSON.stringify(backup).length,text:async () => JSON.stringify(backup)})).resolves.toEqual(backup);
  });
  it('round trips only the explicit schema', () => expect(parse(clean)).toEqual(clean));
  it.each(['history','screenshot','permission','__proto__'])('rejects unexpected %s keys', key => {
    expect(() => parse({...clean,[key]:[]})).toThrow();
    expect(() => parse({...clean,labels:[{frameId,title:'x',[key]:[]}]})).toThrow();
  });
  it.each(['http://example.com','https://EXAMPLE.com','https://example.com/','https://x:y@example.com',
           'https://example.com/path','https://example.com?x=1','https://example.com#x','file:///tmp/x',
           'https://example.com:444','https://example.com\\foo','https://example.com.'])('rejects %s', x => {
    expect(() => parse({...clean,exclusions:[x]})).toThrow();
  });
  it('rejects duplicates, invalid IDs, unknown versions and oversized titles', () => {
    expect(() => parse({...clean,pins:[frameId,frameId]})).toThrow();
    expect(() => parse({...clean,pins:['constructor']})).toThrow();
    expect(() => parse({...clean,version:2})).toThrow();
    expect(() => parse({...clean,labels:[{frameId,title:'a'.repeat(101)}]})).toThrow();
  });
  it('caps size before file read', async () => {
    const text = vi.fn(async () => JSON.stringify(clean));
    await expect(readBackup({size:MAX_BACKUP_BYTES+1,text})).rejects.toThrow(/10 MiB/);
    expect(text).not.toHaveBeenCalled();
    await expect(readBackup({size:MAX_BACKUP_BYTES,text})).resolves.toEqual(clean);
  });
});
