import test from 'node:test';
import assert from 'node:assert/strict';
import { publishVerifiedCompaction } from '../../packages/media/src/compaction-journal.ts';
const args=()=>({
 segmentId:'segment',revision:'r1',expectedFrameIds:['a','b','c'],
 permit:{signal:new AbortController().signal,stillIdle:()=>true},
 outcome:{kind:'verified',codec:'vp9',media:new Blob(['media'],{type:'video/webm'}),sprite:new Blob(['sprite'],{type:'image/webp'}),
 frameIds:['a','b','c'],offsets:[0,250,500],spriteFrames:[0,1,2],deltas:[0,0,0],softwareRetry:false}
});
function fake(mode) {
 const files=new Map(),discarded=[],commits=[];
 return {files,discarded,commits,
  async stage(blob){const id='g'+files.size;files.set(id,blob);return id;},
  async read(id){return mode==='bad-read'?new Blob(['wrong']):files.get(id);},
  async compareAndSwap(row){commits.push(row);if(mode==='ambiguous')throw new Error('transport lost');return mode!=='stale';},
  async discard(id){discarded.push(id);files.delete(id);}
 };
}
test('confirms readback, row revision and all frame mappings before publishing',async()=>{
 const journal=fake(), result=await publishVerifiedCompaction({...args(),journal});
 assert.equal(result.reel.bytes,5);
 assert.equal(result.reel.sha256.length,64);
 assert.deepEqual(result.frameIds,['a','b','c']);
 assert.equal(journal.commits.length,1);
 assert.deepEqual(journal.discarded,[]);
});
test('integrity failure and stale revision clear only staged generations',async()=>{
 for (const [mode,match,count] of [['bad-read',/integrity/,1],['stale',/revision/,2]]) {
  const journal=fake(mode);
  await assert.rejects(publishVerifiedCompaction({...args(),journal}),match);
  assert.equal(journal.discarded.length,count);
  assert.equal(journal.files.size,0);
 }
});
test('ambiguous publish failures preserve both generations for recovery',async()=>{
 const journal=fake('ambiguous');
 await assert.rejects(publishVerifiedCompaction({...args(),journal}),/transport/);
 assert.equal(journal.files.size,2);
 assert.equal(journal.discarded.length,0);
});
test('pause or metadata mismatch never publishes or stages',async()=>{
 const original=args(),journal=fake();
 await assert.rejects(publishVerifiedCompaction({...original,journal,expectedFrameIds:['b','c','a']}),/proof/);
 await assert.rejects(publishVerifiedCompaction({...original,journal,permit:{...original.permit,stillIdle:()=>false}}),{name:'AbortError'});
 assert.equal(journal.files.size,0);
});
