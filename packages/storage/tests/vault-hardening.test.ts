import assert from 'node:assert/strict';
import test from 'node:test';
import { recentDayKeys } from '../src/vault.ts';
import { unlinkCompactionFiles } from '../src/compaction-vault.ts';

test('Forget Recent probes the written civil day at IST midnight and across UTC midnight', () => {
  const midnightIST = Date.parse('2026-12-19T00:05:00+05:30');
  assert.deepEqual(recentDayKeys(midnightIST - 600_000, midnightIST), ['2026-12-17','2026-12-18','2026-12-19']);
  assert.deepEqual(recentDayKeys(Date.parse('2026-12-18T23:55:00Z'), Date.parse('2026-12-19T00:10:00Z')),
    ['2026-12-17','2026-12-18','2026-12-19','2026-12-20']);
  assert.throws(() => recentDayKeys(midnightIST - 900_001, midnightIST), /Invalid recent/);
  assert.throws(() => recentDayKeys(midnightIST + 1, midnightIST), /Invalid recent/);
  assert.throws(() => recentDayKeys(NaN, midnightIST), /Invalid recent/);
});

test('compaction unlink ignores missing directory, sync and async per-file errors, and continues', async () => {
  const ids = ['reel-11111111-1111-1111-1111-111111111111','strip-22222222-2222-2222-2222-222222222222','reel-33333333-3333-3333-3333-333333333333'];
  const attempts: string[] = [];
  const vault = { async getDirectoryHandle() { return { removeEntry(id: string) {
    attempts.push(id);
    if (id === ids[0]) throw new TypeError('Synthetic synchronous cleanup error');
    if (id === ids[1]) return Promise.reject(new DOMException('Busy', 'NoModificationAllowedError'));
    return Promise.resolve();
  } }; } } as unknown as FileSystemDirectoryHandle;
  await unlinkCompactionFiles(vault, [...ids, 'invalid-file']);
  assert.deepEqual(attempts, ids);
  const missing = { getDirectoryHandle() { throw new DOMException('Missing', 'NotFoundError'); } } as unknown as FileSystemDirectoryHandle;
  await unlinkCompactionFiles(missing, ids);
});
