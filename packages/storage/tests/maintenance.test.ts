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
