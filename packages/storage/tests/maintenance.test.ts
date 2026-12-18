import test from 'node:test';
import assert from 'node:assert/strict';
import {selectRetentionBatch} from '../src/maintenance.ts';

const row = (id:string, latest:number, bytes=10, pinned=false) => ({id,latest,bytes,pinned});
test('uses the newest frame timestamp and preserves the cutoff boundary', () => {
  assert.deepEqual(selectRetentionBatch([row('old',4),row('boundary',5),row('pinned',2,10,true)],5,100),['old']);
});
test('size pressure evicts oldest eligible media first and counts pinned bytes', () => {
  assert.deepEqual(selectRetentionBatch([row('b',4),row('p',1,40,true),row('a',4),row('c',5),row('empty',0,0)], 0, 50),['a','b']);
});
test('limits one pass to five and never evicts pinned data to meet the target', () => {
  const old = Array.from({length:9}, (_, n) => row(String(n),n));
  assert.deepEqual(selectRetentionBatch([row('p',-1,40,true), ...old], 99, 1),['0','1','2','3','4']);
  assert.deepEqual(selectRetentionBatch([row('p',-1,40,true)], 99, 1),[]);
});
test('7, 14 and 30 day cutoffs apply distinct retention while preserving pins', () => {
  const day = 86_400_000, now = 100 * day;
  const rows = [row('40d',now-40*day),row('20d',now-20*day),row('10d',now-10*day),row('7d',now-7*day),row('pin',now-60*day,10,true)];
  assert.deepEqual(selectRetentionBatch(rows, now-7*day, 100), ['40d','20d','10d']);
  assert.deepEqual(selectRetentionBatch(rows, now-14*day, 100), ['40d','20d']);
  assert.deepEqual(selectRetentionBatch(rows, now-30*day, 100), ['40d']);
});

test('rejects unsafe byte accounting even when the corrupt segment is pinned', () => {
  for (const bytes of [-1, NaN, Infinity, 0.5, Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => selectRetentionBatch([row('bad',1,bytes,true),row('old',2)],5,100), /Invalid vault byte accounting/);
  assert.throws(() => selectRetentionBatch([row('huge',1,Number.MAX_SAFE_INTEGER,true),row('old',2)],5,100), /Invalid vault byte accounting/);
});
