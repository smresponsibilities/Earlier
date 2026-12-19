import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BoundedCaptureSession, SESSION_LIMITS, type SessionObservation } from '../src/bounded-capture-session.ts';

const c=(wall=1000,mono=100)=>({wall,mono});
const at=(ms:number)=>c(1000+ms,100+ms);
const baseline:SessionObservation={binding:{tabId:1,windowId:2,url:'https://safe.example/article?view=compact#intro',documentId:'signal-generation-1'},permitted:true,
  focused:true,incognito:false,captureEnabled:true,idleState:'active'};

test('fresh invocation, no implicit start, checks whole URL and real policy',()=>{
  const s=new BoundedCaptureSession();
  assert.equal(s.start(baseline,at(0),false),null);
  for(const url of ['https://safe.example/login','https://safe.example/a?password=secret','https://safe.example/#/checkout','chrome://settings']) {
    assert.equal(s.start({...baseline,binding:{...baseline.binding,url}},at(0),true),null,url);
  }
  assert.equal(s.start({...baseline,policy:{block:['safe.example']}},at(0),true),null);
  assert.equal(s.start({...baseline,policy:{pauseUntil:2000}},at(0),true),null);
  assert.equal(s.start({...baseline,permitted:false},at(0),true),null);
  assert(s.start(baseline,at(0),true));
  assert.equal(s.start(baseline,at(0),true),null);
});

test('wall and monotonic clocks both enforce cadence and either caps duration',()=>{
  for(const now of [c(1000+SESSION_LIMITS.durationMs,101),c(1001,100+SESSION_LIMITS.durationMs)]){
    const s=new BoundedCaptureSession();
    const t=s.start(baseline,at(0),true)!;
    assert.equal(s.authorize(t,baseline,now),false);
  }
  for(const now of [c(7000,200),c(2000,6100)]){
    const s=new BoundedCaptureSession();
    const t=s.start(baseline,at(0),true)!;
    assert.equal(s.sample(t,baseline,now),null);
  }
  const s=new BoundedCaptureSession();
  const t=s.start(baseline,at(0),true)!;
  assert(s.sample(t,baseline,at(SESSION_LIMITS.intervalMs)));
  assert.equal(s.authorize(t,baseline,c(6000,5099)),false);
});

test('one attempt in flight, tickets cannot be forged/replayed, hard 30 samples',()=>{
  let stopCount=0;
  const s=new BoundedCaptureSession(()=>{stopCount++;});
  const t=s.start(baseline,at(0),true)!;
  for(let i=1;i<=SESSION_LIMITS.frames;i++){
    const now=at(i*SESSION_LIMITS.intervalMs), ticket=s.sample(t,baseline,now)!;
    assert(ticket);
    assert.equal(s.sample(t,baseline,now),null);
    assert.equal(s.commit(t,{kind:'sample'},baseline,now),false);
    assert.equal(s.commit(t,ticket,baseline,now),true);
    assert.equal(s.commit(t,ticket,baseline,now),false);
    assert.equal(s.finish(t,ticket),true);
  }
  assert.equal(stopCount,1);
  assert.equal(s.sample(t,baseline,at(200000)),null);
});

test('revocation or binding drift invalidates in-flight attempt and no restart or stale token reuse',()=>{
  for(const next of [
    {...baseline,permitted:false}, {...baseline,focused:false}, {...baseline,captureEnabled:false},
    {...baseline,idleState:'locked' as const}, {...baseline,incognito:true},
    {...baseline,binding:{...baseline.binding,documentId:'signal-generation-2'}},
    {...baseline,binding:{...baseline.binding,tabId:5}},
    {...baseline,binding:{...baseline.binding,url:'https://safe.example/article#changed'}},
    {...baseline,policy:{block:['safe.example']}},
  ]){
    const stopped:object[]=[];
    const s=new BoundedCaptureSession(t=>stopped.push(t));
    const first=s.start(baseline,at(0),true)!;
    const ticket=s.sample(first,baseline,at(5000))!;
    assert.equal(s.commit(first,ticket,next,at(5001)),false);
    assert.deepEqual(stopped,[first]);
    assert.equal(s.authorize(first,baseline,at(5002)),false);
    assert.equal(s.start(baseline,at(5002),false),null);
    const current=s.start(baseline,at(5002),true)!;
    assert.notEqual(current,first);
    assert.equal(s.stop(first),false);
    assert.equal(s.commit(current,ticket,baseline,at(5003)),false);
    assert.equal(s.authorize(current,baseline,at(5003)),true);
  }
});
