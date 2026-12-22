import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
const recovery = process.env.EARLIER_RECOVERY_GATE === '1';
const { chromium } = recovery
 ? await import(new URL('../../.test-tools/node_modules/playwright/index.mjs', import.meta.url).href)
 : await import('playwright');
import { instrumentCrashFixture, instrumentSoakTiming } from './crash-fixture.mjs';
import { runVaultSoak } from './soak.mjs';
import { runPruneCrash } from './prune-crash.mjs';
const repo=new URL('../../',import.meta.url);
const routes = new Map([
 ['/compaction.ts','packages/media/src/compaction.ts'],
 ['/core/src/dhash.ts','packages/core/src/dhash.ts'],
 ...['index','client','vault','vault-worker','reel-redact','search-storage','search-sync','maintenance','compaction-vault','compaction-vault-worker'].map(name=>['/storage/'+name+'.ts','packages/storage/src/'+name+'.ts']),
 ...['search','chaptering'].map(name=>['/core/src/'+name+'.ts','packages/core/src/'+name+'.ts']),
 ['/media/src/compaction.ts','packages/media/src/compaction.ts'],
 ['/mediabunny.mjs',recovery ? 'packages/media/node_modules/mediabunny/dist/bundles/mediabunny.mjs' : 'node_modules/mediabunny/dist/bundles/mediabunny.mjs'],
]);
const server=createServer(async(req,res)=>{
 const url=new URL(req.url,'http://localhost');
 const path=url.pathname;
 try {
  if(path==='/') {res.setHeader('Content-Type','text/html');return res.end('<script type="importmap">{"imports":{"mediabunny":"/mediabunny.mjs"}}</script>');}
  const name=routes.get(path);
  if(!name){res.writeHead(404);return res.end();}
  let source=await readFile(new URL(name,repo),'utf8');
  if(recovery && url.searchParams.has('crash'))source=instrumentCrashFixture(path,url.searchParams.get('crash'),source);
  if(recovery && path==='/storage/vault-worker.ts' && url.searchParams.get('soak')==='1') source=instrumentSoakTiming(source);
  if(path.endsWith('.ts'))source=stripTypeScriptTypes(source.replaceAll('../../core/src/','/core/src/')
    // Dedicated workers cannot use import maps: rewrite the bare specifier
    // for worker-reachable copies of the media compaction module.
    .replaceAll("'mediabunny'","'/mediabunny.mjs'"),{mode:'transform'});
  res.setHeader('Content-Type','text/javascript');res.end(source);
 }catch(error){res.writeHead(500);res.end(String(error));}
});
await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
let browser;
try {
 browser=await chromium.launch({args:['--disable-gpu'],...(process.env.T06_CHROMIUM?{executablePath:process.env.T06_CHROMIUM}: {})});
 const page=await browser.newPage();
 await page.goto('http://127.0.0.1:'+server.address().port);
 const pass=await page.evaluate(async(recovery)=>{
  const {compactMoments}=await import('/compaction.ts');
  const {ALL_FORMATS,BlobSource,Input,VideoSampleSink}=await import('/mediabunny.mjs');
  const source=new OffscreenCanvas(320,600);
  const ctx=source.getContext('2d');
  const background=ctx.createLinearGradient(0,0,320,0);
  background.addColorStop(0,'#f0e8d8');background.addColorStop(.68,'#baad90');background.addColorStop(1,'#f3ece0');
  ctx.fillStyle=background;ctx.fillRect(0,0,320,600);
  let seed=753;
  for(let i=0;i<8000;i++){
   seed=(1664525*seed+1013904223)>>>0;
   ctx.fillStyle=['#d3c6ab','#eae6cf','#c8bea8'][seed%3];
   ctx.fillRect(seed%320,(seed>>>12)%600,2,2);
  }
  for(let i=0;i<30;i++){
   ctx.fillStyle=i%2?'#234640':'#624932';
   ctx.fillRect(14+(i%4)*7,i*21,220-(i%8)*17,8);
  }
  const frame=new OffscreenCanvas(320,192), fc=frame.getContext('2d');
  const items=[];
  for(let i=0;i<60;i++){
   fc.drawImage(source,0,i*5,320,192,0,0,320,192);
   if(i===0){fc.fillStyle='#ff00ff';fc.fillRect(80,64,64,64);}
   items.push({id:String(i),webp:await frame.convertToBlob({type:'image/webp',quality:.9})});
  }
  const abort=new AbortController();
  const permit={signal:abort.signal,stillIdle:()=>true};
  let denied=false;
  try { await compactMoments(items,{...permit,stillIdle:()=>false}); } catch(e){denied=e.name==='AbortError';}
  if(!denied)throw new Error('Idle gate did not abort');
  const attempts=[];
  const result=await compactMoments(items,permit,false,value=>attempts.push(value));
  const NativeEncoder=globalThis.VideoEncoder;
  let forced=0;
  globalThis.VideoEncoder=class extends NativeEncoder {
    configure(config) {
      if(config.hardwareAcceleration!=='prefer-software'){forced++;throw new Error('synthetic encoder configure failure');}
      return super.configure(config);
    }
  };
  let retry;
  try { retry=await compactMoments(items.slice(0,16),permit); }
  finally { globalThis.VideoEncoder=NativeEncoder; }
  if(!forced || (retry.kind==='verified'&&!retry.softwareRetry)) throw new Error('Software retry not exercised');
  if(result.codec==='vp9' && retry.kind!=='verified') throw new Error('Software VP9 retry failed on supported runner');
  globalThis.VideoEncoder=undefined;
  try {
    const native=await compactMoments(items,permit);
    if(native.kind!=='native'||native.reason!=='webcodecs-unavailable'||items.length!==60)throw new Error('Unsupported codec did not keep native frames');
  } finally { globalThis.VideoEncoder=NativeEncoder; }
  if(result.kind!=='verified') throw new Error('No verified browser compaction: '+result.reason+' '+JSON.stringify(attempts));
  // Prove the marker test is sensitive to pixels in BOTH derived formats.
  const canvasMarker=new OffscreenCanvas(320,192);
  const markerCtx=canvasMarker.getContext('2d',{willReadFrequently:true});
  const markerPixels=(ctx,w,h)=>{
    const pixels=ctx.getImageData(0,0,w,h).data;
    let count=0;
    for(let i=0;i<pixels.length;i+=4) if(pixels[i]>170&&pixels[i+1]<90&&pixels[i+2]>170)count++;
    return count>256;
  };
  const scanDerived=async (derived,n)=>{
    const bitmap=await createImageBitmap(derived.sprite);
    let strip;
    try{
      const canvas=new OffscreenCanvas(bitmap.width,bitmap.height);
      const ctx=canvas.getContext('2d',{willReadFrequently:true});
      ctx.drawImage(bitmap,0,0);
      strip=markerPixels(ctx,bitmap.width,bitmap.height);
    }finally{bitmap.close();}
    const input=new Input({source:new BlobSource(derived.media),formats:ALL_FORMATS});
    let reel=false;
    try{
      const sink=new VideoSampleSink(await input.getPrimaryVideoTrack());
      for(let i=0;i<n;i++){
        const sample=await sink.getSample(i/4);
        if(!sample||Math.abs(sample.timestamp-i/4)>.001)throw new Error('Canary scan skipped a frame');
        try{
          markerCtx.clearRect(0,0,320,192);
          sample.draw(markerCtx,0,0,320,192);
          reel=markerPixels(markerCtx,320,192)||reel;
        }finally{sample.close();}
      }
    }finally{input.dispose();}
    return {strip,reel};
  };
  const withCanary=await scanDerived(result,items.length);
  if(!withCanary.strip||!withCanary.reel)throw new Error('Positive control: reel and strip must both contain canary');
  const { VaultClient, openVault, DIRECTORY, readFrame }=await import('/storage/index.ts');
  const vault=new VaultClient();
  const id='synthetic-reel';
  await vault.request({kind:'segment',segment:{id,day:'2026-12-18',start:0,status:'ready',pinned:true}});
  const draft=(moment,i,buffer)=>({frame:{id:moment.id,segment:id,day:'2026-12-18',ts:i,domain:'example.org',url:'https://example.org/'},buffer});
  for(let start=0;start<items.length;start+=20){
    const batch=await Promise.all(items.slice(start,start+20).map(async (moment,index)=>draft(moment,start+index,await moment.webp.arrayBuffer())));
    await vault.request({kind:'putBatch',frames:batch});
  }
  const make=(point='')=>new Worker('/storage/compaction-vault-worker.ts'+(point?'?crash='+point:''),{type:'module'});
  const crashResults=[];
  const ask=(worker,request,transfer=[])=>new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('Compaction vault worker timed out: '+request.kind)),12_000);
    worker.onmessage=({data})=>{
      clearTimeout(timer);
      if(data.error)reject(new Error(data.error));
      else resolve(data.result);
    };
    worker.onerror=()=>{
      clearTimeout(timer);
      reject(new Error('Compaction vault worker failed'));
    };
    worker.postMessage({id:1,request},transfer);
  });
  let worker=make();
  try {
    const snapshot=await ask(worker,{kind:'snapshot',segmentId:id});
    const candidate=async (expected=snapshot,derived=result)=>{
      const [reel,strip]=await Promise.all([derived.media.arrayBuffer(),derived.sprite.arrayBuffer()]);
      return {snapshot:expected,codec:derived.codec,reel,strip,deltas:derived.deltas,offsets:derived.offsets,spriteFrames:derived.spriteFrames};
    };
    const request=async (expected=snapshot,derived=result)=>{
      const parcel=await candidate(expected,derived);
      const {reel,strip}=parcel;
      const published=await ask(worker,{kind:'publish',candidate:parcel},[reel,strip]);
      if(reel.byteLength||strip.byteLength)throw new Error('Compaction bytes were not transferred');
      return published;
    };
    const committed=await request();
    worker.terminate(); worker=make();
    const restored=await ask(worker,{kind:'inspect',segmentId:id});
    if(restored?.video.sha256!==committed.video.sha256)throw new Error('Compaction pointer did not survive worker restart');
    const raw=await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY);
    const db=await openVault();
    try {
      const encode = async blob=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()))).join(',');
      const sourceHashes=await Promise.all(items.map(moment=>encode(moment.webp)));
      const assertRaw=async()=>{
        for(const [i,moment] of items.entries()){
          const file=await readFrame(db,raw,moment.id);
          if(!file||await encode(file)!==sourceHashes[i]) throw new Error('Compaction crash changed a raw frame');
        }
      };
      await assertRaw();
      const media=await raw.getDirectoryHandle('compactions');
      const files=async()=>{
        const seen=[];
        for await(const file of media.keys())seen.push(file);
        return seen.sort();
      };
      const crash=async point=>{
        const interrupted=make(point);
        try {
          const parcel=await candidate();
          await new Promise((resolve,reject)=>{
            const timer=setTimeout(()=>reject(new Error('Crash checkpoint timed out: '+point)),12_000);
            const finish=(err)=>{clearTimeout(timer);if(err)reject(err);else resolve();};
            interrupted.onmessage=({data})=>finish(data?.crashPoint===point ? undefined :
              new Error('Expected crash checkpoint '+point+', received '+(data?.error ?? 'another message')));
            interrupted.onerror=(event)=>finish(new Error('Crash fixture worker failed: '+event.message));
            interrupted.postMessage({id:1,request:{kind:'publish',candidate:parcel}},[parcel.reel,parcel.strip]);
          });
        } finally {interrupted.terminate();}
      };
      for(const point of recovery ? ['before-commit','after-commit'] : []){
        await crash(point);
        // Acquiring the same vault lock in a new worker confirms the dead
        // publisher no longer holds the lock before any cleanup or retry.
        worker.terminate();worker=make();
        const visible=await ask(worker,{kind:'inspect',segmentId:id});
        if(!visible||visible.video.sha256!==committed.video.sha256||visible.sprite.sha256!==committed.sprite.sha256)
          throw new Error('Crash lost the live derived content: '+point);
        const changed=visible.video.id!==committed.video.id&&visible.sprite.id!==committed.sprite.id;
        if(changed!==(point==='after-commit'))throw new Error('Incorrect live generation after '+point);
        const liveIds=[visible.video.id,visible.sprite.id].sort();
        const priorIds=[committed.video.id,committed.sprite.id];
        const atCrash=await files();
        if(atCrash.length!==4||priorIds.some(file=>!atCrash.includes(file))||liveIds.some(file=>!atCrash.includes(file)))
          throw new Error('Crash did not leave exactly one live and one detached generation pair');
        await assertRaw(); // Before either maintenance or retry.
        const repaired=await vault.request({kind:'repair'});
        if(repaired.reelsPruned!==2||JSON.stringify(await files())!==JSON.stringify(liveIds))
          throw new Error('Repair did not remove exactly the detached generations: '+point);
        const afterRepair=await ask(worker,{kind:'inspect',segmentId:id});
        if(afterRepair?.video.id!==visible.video.id||afterRepair?.sprite.id!==visible.sprite.id)
          throw new Error('Repair replaced the surviving committed generation');
        await assertRaw();
        crashResults.push({point,rawUnchanged:items.length,orphansRemoved:repaired.reelsPruned,commitVisible:changed});
      }
      const current=await ask(worker,{kind:'inspect',segmentId:id});
      await media.removeEntry(current.video.id);
      if(await ask(worker,{kind:'inspect',segmentId:id}))throw new Error('Recovery exposed a missing reel');
      const fresh=await request();
      await vault.request({kind:'put',...draft(items[0],0,await items[0].webp.arrayBuffer())});
      const orphan=await media.getFileHandle(fresh.sprite.id).then(()=>true,()=>false);
      if(orphan||await ask(worker,{kind:'inspect',segmentId:id}))throw new Error('Replacement retained old derived files');
      const beforeRepair=await vault.request({kind:'repair'});
      if(beforeRepair.reelsPruned<1)throw new Error('Restart cleanup did not reclaim an old derived generation');
      let stale=false;
      try{await request();}catch(error){stale=String(error).includes('generation mapping changed');}
      if(!stale || !(await readFrame(db,raw,items[0].id)))throw new Error('Stale same-logical-ID source not rejected');
      const next=await ask(worker,{kind:'snapshot',segmentId:id});
      const forForget=await request(next);
      await vault.request({kind:'forget',day:'2026-12-18',after:0,before:0});
      if(await readFrame(db,raw,items[0].id)||!(await readFrame(db,raw,items[1].id))||
        await ask(worker,{kind:'inspect',segmentId:id})||
        await media.getFileHandle(forForget.video.id).then(()=>true,()=>false)||
        await media.getFileHandle(forForget.sprite.id).then(()=>true,()=>false))throw new Error('Forget retained derived pixels or removed neighbor raw frame');
      const survivors=await Promise.all(items.slice(1).map(async ({id})=>{
        const file=await readFrame(db,raw,id);
        if(!file)throw new Error('Survivor raw frame missing');
        // OPFS generation filenames are opaque; File.type can be empty.
        const header=new Uint8Array(await file.slice(0,12).arrayBuffer());
        const ascii=(a,b)=>String.fromCharCode(...header.slice(a,b));
        if(ascii(0,4)!=='RIFF'||ascii(8,12)!=='WEBP')throw new Error('Survivor has no WebP container');
        return {id,webp:file.slice(0,file.size,'image/webp')};
      }));
      const repacked=await compactMoments(survivors,permit);
      if(repacked.kind!=='verified')throw new Error('Canary repack not verified: '+repacked.reason);
      const forDelete=await request(await ask(worker,{kind:'snapshot',segmentId:id}),repacked);
      const readPublished=async meta=>await (await media.getFileHandle(meta.id)).getFile();
      const withoutCanary=await scanDerived({media:await readPublished(forDelete.video),sprite:await readPublished(forDelete.sprite)},survivors.length);
      if(withoutCanary.reel||withoutCanary.strip)throw new Error('Canary survived in a newly published artifact');
      await vault.request({kind:'delete',segment:id});
      if(await readFrame(db,raw,items[1].id)||await ask(worker,{kind:'inspect',segmentId:id})||
        await media.getFileHandle(forDelete.sprite.id).then(()=>true,()=>false)||
        await media.getFileHandle(forDelete.video.id).then(()=>true,()=>false))throw new Error('Delete retained raw or derived files');
    }finally{db.close();}
  }finally{worker.terminate();vault.close();}
  const input=new Input({source:new BlobSource(result.media),formats:ALL_FORMATS});
  let seekP95;
  let diff;
  try {
   const track=await input.getPrimaryVideoTrack();
   const sink=new VideoSampleSink(track);
   const ms=[];
   for(const idx of [59,0,27,2,50,9,30,8,38,11]){
    const start=performance.now();const sample=await sink.getSample(idx/4);
    if(!sample||Math.abs(sample.timestamp-idx/4)>.001)throw new Error('Seek failed');
    ms.push(performance.now()-start);sample.close();
   }
   seekP95=ms.sort((a,b)=>a-b).at(-1);
   const sample=await sink.getSample(7.5), original=await createImageBitmap(items[30].webp);
   const canvas=new OffscreenCanvas(960,192), proof=canvas.getContext('2d',{willReadFrequently:true});
   try{
    proof.drawImage(original,0,0,320,192);sample.draw(proof,320,0,320,192);
    const a=proof.getImageData(0,0,320,192),b=proof.getImageData(320,0,320,192);
    for(let i=0;i<a.data.length;i+=4)for(let channel=0;channel<3;channel++)a.data[i+channel]=Math.min(255,Math.abs(a.data[i+channel]-b.data[i+channel])*5);
    proof.putImageData(a,640,0);
   } finally {original.close();sample?.close();}
   diff=Array.from(new Uint8Array(await (await canvas.convertToBlob({type:'image/png'})).arrayBuffer()));
  }finally{input.dispose();}
  const sprite=await createImageBitmap(result.sprite);
  const dimensions=[sprite.width,sprite.height];sprite.close();
  const sourceBytes=items.reduce((n,x)=>n+x.webp.size,0);
  return {crashResults,forcedSoftwareFailures:forced,retryKind:retry.kind,codec:result.codec,softwareRetry:result.softwareRetry,deltas:result.deltas,dimensions,
    reduction:1-(result.media.size+result.sprite.size)/sourceBytes,seekP95,sourceBytes,reelBytes:result.media.size,
    spriteBytes:result.sprite.size, sprite:Array.from(new Uint8Array(await result.sprite.arrayBuffer())),diff};
 }, recovery);
 const {sprite,diff,...summary}=pass;
 console.log(JSON.stringify({...summary,reductionTargetMet:pass.reduction>=.60,seekTargetMet:pass.seekP95<50}));
 if(recovery) assert.deepEqual(pass.crashResults,[
  {point:'before-commit',rawUnchanged:60,orphansRemoved:2,commitVisible:false},
  {point:'after-commit',rawUnchanged:60,orphansRemoved:2,commitVisible:true},
 ]);
 assert.deepEqual(pass.dimensions,[5120,200]);
 assert.equal(pass.deltas.length,3);
 assert.ok(pass.deltas.every(x=>x<=6));
 assert.ok(pass.reduction>=.60,'reduction '+pass.reduction+' below .60');
 assert.ok(pass.seekP95<50,'seek p95 '+pass.seekP95+' ms');
 await mkdir('tests/artifacts/compaction',{recursive:true});
 await writeFile('tests/artifacts/compaction/metrics.json',JSON.stringify(summary,null,2));
 await writeFile('tests/artifacts/compaction/sprite.webp',Uint8Array.from(sprite));
 await writeFile('tests/artifacts/compaction/compaction-diff.png',Uint8Array.from(diff));
 await page.close();
 const target='http://127.0.0.1:'+server.address().port;
 if (recovery) {
 const pruneCrash=await runPruneCrash(browser,target);
 const soak=await runVaultSoak(browser,target);
 await writeFile('tests/artifacts/compaction/recovery-and-soak.json',JSON.stringify({pruneCrash,soak},null,2));
 }
}finally{await browser?.close();server.close();}
