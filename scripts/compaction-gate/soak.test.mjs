import test from 'node:test';
import assert from 'node:assert/strict';
import { heapTrend } from './soak.mjs';

test('measures bytes per frame and net growth independently per isolate',()=>{
  const rows=[{frames:0,renderer:50,worker:80},{frames:100,renderer:650,worker:80},{frames:200,renderer:1250,worker:80}];
  assert.deepEqual(heapTrend(rows,'renderer'),{bytesPerFrame:6,growth:1200});
  assert.deepEqual(heapTrend(rows,'worker'),{bytesPerFrame:0,growth:0});
});
test('missing or insufficient heap samples are errors, never a fake zero',()=>{
  assert.throws(()=>heapTrend([{frames:0,worker:40},{frames:100}],'worker'),/Invalid heap/);
  assert.throws(()=>heapTrend([{frames:0,worker:40},{frames:0,worker:100}],'worker'),/distinct frame/);
});
