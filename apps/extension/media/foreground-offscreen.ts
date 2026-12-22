import {browser} from 'wxt/browser';
import {canonicalCaptureHost,computeDHash64,hammingDistance64} from '@earlier/core';
import {imageDimensions} from '../../../packages/media/src/image.ts';
import {dayKey} from '../entrypoints/rewind/model';
import {makeVaultClient} from './vault-client';
import {isExactRecord} from './sender';
import {FOREGROUND_LEASE_MS} from './foreground-protocol';
import {SESSION_LIMITS} from '../../../packages/core/src/bounded-capture-session.ts';

type Media={id:string;origin:string;expiresAt:number;lastWall:number;deadline:number;lease:number;video:HTMLVideoElement;
  port?:ReturnType<typeof browser.runtime.connect>;stream?:MediaStream;opening?:Promise<boolean>;task?:Promise<void>;stopped:boolean;lastHash?:bigint;
  lastAttempt:number;watch?:ReturnType<typeof setInterval>;tick?:ReturnType<typeof setInterval>;leasePending:boolean;
  segmentId:string;zoomFactor:number;title?:string};
const MAX_PIXELS=32*1024*1024;
const MAX_WEBP=12*1024*1024;

export function registerForegroundOffscreen() {
  let current:Media|undefined;
  const canceled=new Set<string>();
  const tell=(s:Media,kind:string,fields:Record<string,unknown>={})=>
    browser.runtime.sendMessage({kind:'foreground-worker/'+kind,id:s.id,...fields});
  function usable(s:Media) {
    const now=Date.now(),mono=performance.now();
    if(current!==s||s.stopped||now<s.lastWall||now>=s.expiresAt||mono>=s.deadline||mono>=s.lease)return false;
    s.lastWall=now;
    return true;
  }
  function stopMedia(s:Media) {
    if(s.stopped)return;
    s.stopped=true;
    s.port?.disconnect();s.port=undefined;
    clearInterval(s.watch);clearInterval(s.tick);
    s.stream?.getTracks().forEach(track=>track.stop());
    s.video.pause();s.video.srcObject=null;s.video.remove();
  }
  function end(s:Media) {
    if(s.stopped)return;
    stopMedia(s);
    void tell(s,'ended').catch(()=>{});
    // On worker loss the document does not adopt or retain a live stream.
    void Promise.allSettled([s.opening,s.task]).then(()=>{if(current===s)current=undefined;});
  }
  async function sample(s:Media,number:number) {
    let stored=false,client:ReturnType<typeof makeVaultClient>|undefined;
    const tiny=new OffscreenCanvas(9,8);
    let full:OffscreenCanvas|undefined, frame:VideoFrame|undefined;
    try {
      if(!usable(s)||s.video.readyState<2||s.stream?.getVideoTracks().length!==1||
          s.stream.getVideoTracks()[0]?.readyState!=='live')return;
      const w=s.video.videoWidth,h=s.video.videoHeight;
      if(!w||!h||w*h>MAX_PIXELS||w>8192||h>8192)return;
      const small=tiny.getContext('2d',{willReadFrequently:true});
      if(!small)return;
      if(await tell(s,'sampling',{number})!==true||!usable(s))return;
      frame=new VideoFrame(s.video,{timestamp:Math.trunc(performance.now()*1000)});
      small.drawImage(frame,0,0,9,8);
      const pixels=small.getImageData(0,0,9,8);
      const hash=computeDHash64(pixels.data,9,8);
      pixels.data.fill(0);
      if(s.lastHash!==undefined&&hammingDistance64(hash,s.lastHash)<=4)return;
      const {width,height}=imageDimensions(w,h);
      full=new OffscreenCanvas(width,height);
      const output=full.getContext('2d');
      if(!output)return;
      if(!usable(s)||await tell(s,'prepare',{number})!==true||!usable(s))return;
      output.drawImage(frame,0,0,width,height);
      const webp=await full.convertToBlob({type:'image/webp',quality:0.72});
      full.width=full.height=16;
      if(!usable(s)||webp.type!=='image/webp'||!webp.size||webp.size>MAX_WEBP)return;
      const bytes=await webp.arrayBuffer();
      try {
        if(!usable(s)||await tell(s,'prepare',{number})!==true||!usable(s))return;
        const ts=Date.now(),id=crypto.randomUUID(),url=new URL(s.origin);
        client=makeVaultClient();
        // Session frames join the session's own segment; the first frame
        // creates it atomically (ensureSegment). No manual-burst piggyback.
        await client.guardedPut({id,segment:s.segmentId,ts,day:dayKey(ts),url:s.origin+'/',domain:canonicalCaptureHost(url),
          dpr:window.devicePixelRatio,zoomFactor:s.zoomFactor,...(s.title?{title:s.title}:{})},bytes,
          async()=>usable(s)&&await tell(s,'commit',{number}).catch(()=>false)===true&&usable(s),
          {beforeStage:async()=>usable(s)&&await tell(s,'prepare',{number}).catch(()=>false)===true&&usable(s),
            ensureSegment:{id:s.segmentId,day:dayKey(ts),start:ts}});
        stored=true;s.lastHash=hash;
      } finally {if(bytes.byteLength) new Uint8Array(bytes).fill(0);}
    } catch {
      // Storage denial is expected after an invalidation. Other failures end the session.
      if(usable(s))end(s);
    } finally {
      frame?.close();
      tiny.width=tiny.height=1;
      if(full)full.width=full.height=16;
      client?.close();
      // Avoid awaiting the last finish reply from the synchronous Stop responder.
      void tell(s,'finish',{number,stored}).catch(()=>{});
    }
  }
  async function sampleThenTrack(s:Media) {
    if(!usable(s)||s.task||s.leasePending||performance.now()-s.lastAttempt<SESSION_LIMITS.intervalMs)return;
    s.lastAttempt=performance.now();
    s.task=(async()=>{
      const number=await tell(s,'sample').catch(()=>false);
      if(Number.isSafeInteger(number))await sample(s,number as number);
    })().finally(()=>{s.task=undefined;});
    await s.task;
  }
  async function open(s:Media,streamId:string) {
    try {
      const stream=await navigator.mediaDevices.getUserMedia({
        audio:false,video:{mandatory:{chromeMediaSource:'tab',chromeMediaSourceId:streamId}} as MediaTrackConstraints,
      });
      if(!usable(s)||stream.getTracks().length!==1||stream.getVideoTracks().length!==1){
        stream.getTracks().forEach(track=>track.stop());return false;
      }
      s.stream=stream;
      stream.getVideoTracks()[0]?.addEventListener('ended',()=>end(s),{once:true});
      s.video.srcObject=stream;
      await s.video.play();
      if(!usable(s))return false;
      s.tick=setInterval(()=>void sampleThenTrack(s),250);
      return true;
    } catch {return false;}
  }
  browser.runtime.onMessage.addListener((m,sender,reply)=>{
    if(sender.id!==browser.runtime.id||sender.tab||(sender.frameId!==undefined&&sender.frameId!==0)||
        sender.url!==undefined&&sender.url!==new URL('background.js',browser.runtime.getURL('/')).href||
        // segmentId/zoomFactor/title accompany begin since sessions own their
        // segment and frames carry real page metadata.
        !isExactRecord(m,['kind','id'],['streamId','origin','expiresAt','segmentId','zoomFactor','title'])||typeof m.id!=='string'||
        !/^[0-9a-f-]{36}$/.test(m.id))return;
    if(m.kind==='foreground-offscreen/stop'){
      if(canceled.size>=64)canceled.delete(canceled.values().next().value!);
      canceled.add(m.id);
      if(!current||current.id!==m.id){reply(true);return;}
      const s=current;
      stopMedia(s);
      void Promise.allSettled([s.opening,s.task]).then(()=>{
        if(current===s)current=undefined;
        reply(true);
      });
      return true;
    }
    if(m.kind!=='foreground-offscreen/begin'||typeof m.streamId!=='string'||m.streamId.length>2048||
        typeof m.origin!=='string'||typeof m.expiresAt!=='number'||typeof m.segmentId!=='string'||
        !/^[0-9a-f-]{36}$/.test(m.segmentId)||typeof m.zoomFactor!=='number'||!Number.isFinite(m.zoomFactor)||m.zoomFactor<=0||
        current||canceled.has(m.id))return;
    try {
      const parsed=new URL(m.origin);
      if(!['http:','https:'].includes(parsed.protocol)||parsed.origin!==m.origin)return;
    } catch {return;}
    const wall=Date.now(),mono=performance.now(),remaining=m.expiresAt-wall;
    if(!Number.isFinite(remaining)||remaining<=0||remaining>SESSION_LIMITS.durationMs)return;
    const video=document.createElement('video');video.muted=true;video.playsInline=true;video.hidden=true;document.body.append(video);
    const s:Media={id:m.id,origin:m.origin,expiresAt:m.expiresAt,lastWall:wall,deadline:mono+remaining,
      lease:mono+FOREGROUND_LEASE_MS,video,stopped:false,lastAttempt:mono,leasePending:false,
      segmentId:m.segmentId,zoomFactor:m.zoomFactor,...(typeof m.title==='string'&&m.title?{title:m.title.slice(0,512)}:{})};
    current=s;
    const port=browser.runtime.connect({name:'foreground-lease/'+s.id});
    s.port=port;
    port.onDisconnect.addListener(()=>end(s));
    s.watch=setInterval(()=>{
      if(!usable(s)){end(s);return;}
      if(s.leasePending)return;
      s.leasePending=true;
      const issued=performance.now();
      void tell(s,'lease').then(ok=>{
        if(ok!==true||!usable(s))end(s);
        else s.lease=issued+FOREGROUND_LEASE_MS;
      },()=>end(s)).finally(()=>{s.leasePending=false;});
    },500);
    const streamId=m.streamId;
    s.opening=new Promise<boolean>(resolve=>{
      let opening=false;
      const timeout=setTimeout(()=>resolve(false),1000);
      port.onDisconnect.addListener(()=>{clearTimeout(timeout);if(!opening)resolve(false);});
      port.onMessage.addListener((value:unknown)=>{
        if(opening||!isExactRecord(value,['ready'])||value.ready!==true)return;
        clearTimeout(timeout);
        if(!usable(s)){resolve(false);return;}
        opening=true;void open(s,streamId).then(resolve);
      });
    });
    void s.opening.then(ok=>{if(!ok)end(s);reply(ok);});
    return true;
  });
}
