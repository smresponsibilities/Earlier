import assert from 'node:assert/strict';

const limit = 500;
const sampleEvery = 100;
const slopeLimit = 32 * 1024; // bytes per appended frame, deliberately broad
const growthLimit = 12 * 1024 * 1024;
const settle = ms => new Promise(resolve => setTimeout(resolve,ms));

function heapBytes(result) {
  assert(Number.isFinite(result.usedSize),'Runtime did not return a heap measurement');
  assert(Number.isFinite(result.backingStorageSize),'Runtime did not return backing storage');
  return result.usedSize + result.backingStorageSize;
}

// A page-level metric alone misses dedicated worker isolates. Route the
// worker through its own DevTools session; fail rather than report a fake 0.
async function workerSession(browser, suffix) {
  const main=await browser.newBrowserCDPSession();
  let id;
  for(let attempt=0;attempt<80&&!id;attempt++){
    const {targetInfos}=await main.send('Target.getTargets');
    const matches=targetInfos.filter(t=>t.type==='worker'&&t.url.endsWith(suffix));
    assert(matches.length<=1,'Expected exactly one synthetic vault worker');
    id=matches[0]?.targetId;
    if(!id)await settle(100);
  }
  assert(id,'Dedicated vault worker is not visible to the heap profiler');
  const {sessionId}=await main.send('Target.attachToTarget',{targetId:id,flatten:false});
  let seq=0;
  const pending=new Map();
  main.on('Target.receivedMessageFromTarget', event=>{
    if(event.sessionId!==sessionId)return;
    const reply=JSON.parse(event.message);
    const match=pending.get(reply.id);
    if(!match)return;
    pending.delete(reply.id);
    clearTimeout(match.timer);
    if(reply.error)match.reject(new Error(reply.error.message));
    else match.resolve(reply.result);
  });
  return {
    async send(method) {
      const cmd=++seq;
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>{
          pending.delete(cmd);
          reject(new Error('Worker heap probe timed out: '+method));
        },8_000);
        pending.set(cmd,{resolve,reject,timer});
        main.send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({id:cmd,method})}).catch(error=>{
          const match=pending.get(cmd);
          if(!match)return;
          pending.delete(cmd);
          clearTimeout(timer);
          reject(error);
        });
      });
    },
    async close() {
      try { await main.send('Target.detachFromTarget',{sessionId}); }
      finally { await main.detach(); }
    },
  };
}
const sample=async(cdp)=>{
  await cdp.send('HeapProfiler.collectGarbage');
  return heapBytes(await cdp.send('Runtime.getHeapUsage'));
};
export function heapTrend(samples, key) {
  const xs=samples.map(row=>row.frames);
  const ys=samples.map(row=>row[key]);
  assert(xs.length>1&&xs.every(Number.isFinite)&&ys.every(Number.isFinite),'Invalid heap samples');
  const mean=a=>a.reduce((sum,v)=>sum+v,0)/a.length;
  const x=mean(xs),y=mean(ys);
  const width=xs.reduce((sum,v)=>sum+(v-x)**2,0);
  assert(width>0,'Heap slope needs distinct frame counts');
  return {bytesPerFrame:xs.reduce((sum,v,i)=>sum+(v-x)*(ys[i]-y),0)/width,growth:ys.at(-1)-ys[0]};
}

export async function runVaultSoak(browser, url) {
  const page=await browser.newPage();
  const renderer=await page.context().newCDPSession(page);
  let worker;
  try {
    await page.goto(url);
    await page.evaluate(async()=>{
      const {VaultClient}=await import('/storage/index.ts');
      // Explicit unique worker URL isolates this probe from unrelated targets.
      const raw=new Worker('/storage/vault-worker.ts?soak=1',{type:'module'});
      const timings=[];
      raw.addEventListener('message',({data})=>{
        if(Number.isFinite(data?.fixtureLockMs)) timings.push([data.operation,data.fixtureLockMs]);
      });
      const client=new VaultClient(raw);
      const canvas=new OffscreenCanvas(320,192);
      const ctx=canvas.getContext('2d');
      const image=ctx.createImageData(320,192);
      let seed=7141;
      for(let i=0;i<image.data.length;i+=4){
        seed=(1664525*seed+1013904223)>>>0;
        image.data[i]=seed>>>24;
        image.data[i+1]=(seed>>>16)&255;
        image.data[i+2]=(seed>>>8)&255;
        image.data[i+3]=255;
      }
      ctx.putImageData(image,0,0);
      const webp=await (await canvas.convertToBlob({type:'image/webp',quality:.9})).arrayBuffer();
      const ts=Date.now()-40*86400000;
      const day=new Date(ts).toISOString().slice(0,10);
      await client.request({kind:'estimate'}); // ensure the dedicated worker is live
      globalThis.soak={client,webp,ts,day,timings};
    });
    worker=await workerSession(browser,'/storage/vault-worker.ts?soak=1');
    const beforeNegative=await sample(renderer);
    await page.evaluate(()=>{globalThis.heapProbeNegative=Array.from({length:1_500_000},()=>17);});
    const retained=await sample(renderer);
    assert(retained-beforeNegative>2*1024*1024,'Renderer heap negative control did not register retained data');
    await page.evaluate(()=>{delete globalThis.heapProbeNegative;});
    const snapshots=[{frames:0,renderer:await sample(renderer),worker:await sample(worker)}];
    for(let end=sampleEvery;end<=limit;end+=sampleEvery){
      await page.evaluate(async({start,end})=>{
        const {client,webp,ts,day}=globalThis.soak;
        for(let from=start;from<end;from+=25){
          const segment='soak-'+from;
          await client.request({kind:'segment',segment:{id:segment,day,start:ts+from,status:'ready',pinned:false}});
          const frames=Array.from({length:25},(_,i)=>({frame:{id:'frame'+(from+i),ts:ts+from+i,day,segment,
            domain:'fixture.example',url:'https://fixture.example/',title:'Deterministic soak'},buffer:webp.slice(0)}));
          if (from < 250) {
            await client.request({kind:'putBatch',frames});
          } else {
            for (const {frame,buffer} of frames) await client.guardedPut(frame,buffer,async()=>true);
          }
        }
      },{start:end-sampleEvery,end});
      snapshots.push({frames:end,renderer:await sample(renderer),worker:await sample(worker)});
    }
    const result=await page.evaluate(async()=>{
      const {client,webp,day,timings}=globalThis.soak;
      const {openVault,DIRECTORY,framesOnDay,readFrame,readRequest,searchMonth}=await import('/storage/index.ts');
      const db=await openVault();
      const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY);
      try {
        const rows=await framesOnDay(db,day);
        if(rows.length!==500)throw new Error('500-frame soak did not persist every row');
        if(!(await searchMonth(db,day.slice(0,7),'Deterministic')).length)
          throw new Error('Soak did not seed searchable metadata for its cleanup check');
        const expected=new Uint8Array(await crypto.subtle.digest('SHA-256',webp)).toString();
        for(const row of rows){
          const file=await readFrame(db,dir,row.id);
          if(!file||new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())).toString()!==expected)
            throw new Error('500-frame soak stored unreadable or changed payloads');
        }
        const deltas=await readRequest(db.transaction('search_deltas').objectStore('search_deltas').index('by_month').count(day.slice(0,7)));
        if(!(deltas>=0 && deltas<=50)) throw new Error('Search delta budget exceeded: '+deltas);
        const populatedRepair=await client.request({kind:'repair'});
        if(populatedRepair.missing.length||populatedRepair.pruned||populatedRepair.reelsPruned||
          (await framesOnDay(db,day)).length!==rows.length)
          throw new Error('Pre-prune repair changed a clean populated vault');
        const cleanup=[];
        for(let batch=0;batch<4;batch++)
          cleanup.push((await client.request({kind:'maintenance',retentionDays:7})).segmentsPruned);
        if((await framesOnDay(db,day)).length||(await searchMonth(db,day.slice(0,7),'Deterministic')).length)throw new Error('Soak cleanup left IndexedDB, search or OPFS data');
        let generations=0;
        for await(const file of dir.keys())if(file.startsWith('frame-'))generations++;
        if(generations)throw new Error('Soak cleanup left frame generation files');
        return {verifiedFrames:rows.length,repairFrames:rows.length,cleanup,deltas,timings};
      } finally {db.close();}
    });
    assert.equal(result.verifiedFrames,limit);
    assert.deepEqual(result.cleanup,[5,5,5,5]);
    const trends=Object.fromEntries(['renderer','worker'].map(key=>[key,heapTrend(snapshots,key)]));
    const postPrune={renderer:await sample(renderer),worker:await sample(worker)};
    for(const [key,trend] of Object.entries(trends)) {
      assert(trend.bytesPerFrame<=slopeLimit,key+' heap slope exceeds guard: '+JSON.stringify(trend));
      assert(trend.growth<=growthLimit,key+' retained heap growth exceeds guard: '+JSON.stringify(trend));
      assert(postPrune[key]-snapshots[0][key]<=growthLimit,key+' retained heap after pruning exceeds guard');
    }
    const {timings,...results}=result;
    const lockMetrics={};
    for(const [kind,expected] of [['putBatch',10],['guardedPut',250],['maintenance',4],['repair',1]]) {
      const values=timings.filter(([op])=>op===kind).map(([,ms])=>ms).sort((a,b)=>a-b);
      assert.equal(values.length,expected,'Unexpected timing sample count for '+kind);
      lockMetrics[kind]={samples:values.length,p50Ms:values[Math.ceil(values.length*.5)-1],p95Ms:values[Math.ceil(values.length*.95)-1]};
    }
    const soak={...results,lockMetrics,rendererProbeNegative:retained-beforeNegative,snapshots,trends,postPrune,slopeLimit,growthLimit};
    console.log(JSON.stringify({soak}));
    return soak;
  } finally {
    await worker?.close().catch(()=>{});
    await renderer.detach().catch(()=>{});
    await page.close();
  }
}
