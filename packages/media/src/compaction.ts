import { ALL_FORMATS, BlobSource, BufferTarget, EncodedPacket, EncodedVideoPacketSource, Input, Mp4OutputFormat, Output, VideoSampleSink, WebMOutputFormat } from 'mediabunny';
import { computeDHash64, hammingDistance64 } from '../../core/src/dhash.ts';

export type RawMoment = { id: string; webp: Blob };
export type Compaction = { kind:'native'; reason: string } | { kind:'verified'; media: Blob; sprite: Blob; offsets: readonly number[]; frameIds: readonly string[]; spriteFrames: readonly number[]; deltas: readonly number[]; codec: 'vp9' | 'avc'; softwareRetry: boolean };
const INTERVAL = 250_000;
const PICKS = [
  { codec:'vp9' as const, full:'vp09.00.40.08', type:'video/webm' },
  { codec:'avc' as const, full:'avc1.4d0028', type:'video/mp4' },
];
type Pick = typeof PICKS[number];
type Preference = 'no-preference' | 'prefer-software';
export interface IdlePermit { signal: AbortSignal; stillIdle(): boolean }
function assertIdle(permit: IdlePermit) {
  if (permit.signal.aborted || !permit.stillIdle()) throw new DOMException('Compaction paused', 'AbortError');
}
const yieldTurn = () => new Promise<void>(resolve => setTimeout(resolve, 0));
function context(w:number,h:number) {
  const cvs=new OffscreenCanvas(w,h);
  const ctx=cvs.getContext('2d',{willReadFrequently:true});
  if (!ctx) throw new Error('2D canvas unavailable');
  return {cvs,ctx};
}
function digest(image: CanvasImageSource) {
  const sample=context(9,8);
  sample.ctx.imageSmoothingQuality='high';
  sample.ctx.drawImage(image,0,0,9,8);
  return computeDHash64(sample.ctx.getImageData(0,0,9,8).data,9,8);
}
async function produce(moments: readonly RawMoment[], pick: Pick, preference: Preference, w:number,h:number, permit:IdlePermit) {
  const config:VideoEncoderConfig={codec:pick.full,width:w,height:h,bitrate:Math.max(80_000,Math.round(w*h*1.45)),framerate:4,
    latencyMode:'realtime',hardwareAcceleration:preference,...(pick.codec==='avc'?{avc:{format:'avc' as const}}:{})};
  const encode=await VideoEncoder.isConfigSupported(config);
  const decode=await VideoDecoder.isConfigSupported({codec:pick.full,codedWidth:w,codedHeight:h});
  if (!encode.supported || !decode.supported) throw new Error('Codec unsupported');
  assertIdle(permit);
  const video=context(w,h);
  const target=new BufferTarget();
  const output=new Output({format:pick.codec==='vp9'?new WebMOutputFormat():new Mp4OutputFormat({fastStart:'in-memory'}),target});
  const source=new EncodedVideoPacketSource(pick.codec);
  output.addVideoTrack(source,{frameRate:4});
  let error: unknown;
  let pending=Promise.resolve();
  let waiting=0;
  let encoder: VideoEncoder | undefined;
  try {
    await output.start();
    const active = new VideoEncoder({error(e){error=e;},output(chunk,metadata){
    waiting++;
    pending=pending.then(()=>source.add(EncodedPacket.fromEncodedChunk(chunk),metadata)).catch(e=>{error??=e;}).finally(()=>{waiting--;});
    }});
    encoder=active;
    encoder.configure(config);
    for (const [i,moment] of moments.entries()) {
      assertIdle(permit);
      if (error) throw error;
      const bitmap=await createImageBitmap(moment.webp);
      try {
        if (bitmap.width < 16 || bitmap.height < 16) throw new Error('Frame too small');
        video.ctx.drawImage(bitmap,0,0,w,h);
      } finally{ bitmap.close(); }
      assertIdle(permit);
      if(encoder.encodeQueueSize+waiting>=4) { await encoder.flush(); await pending; }
      if(error) throw error;
      assertIdle(permit);
      const frame=new VideoFrame(video.cvs,{timestamp:i*INTERVAL,duration:INTERVAL});
      try {encoder.encode(frame,{keyFrame:i%8===0});} finally{frame.close();}
      if(i%8===7) await yieldTurn();
    }
    await encoder.flush();
    await pending;
    if(error) throw error;
    assertIdle(permit);
    await output.finalize();
    if(!target.buffer?.byteLength) throw new Error('Empty reel');
    return new Blob([target.buffer],{type:pick.type});
  } catch(error) {
    if(encoder && encoder.state!=='closed') encoder.close();
    await pending;
    await output.cancel().catch(()=>{});
    throw error;
  } finally {if(encoder && encoder.state!=='closed') encoder.close();}
}
async function verify(blob:Blob,moments:readonly RawMoment[],w:number,h:number,permit:IdlePermit,allFrames=false) {
  const input=new Input({source:new BlobSource(blob),formats:ALL_FORMATS});
  try {
    const track=await input.getPrimaryVideoTrack();
    if(!track) throw new Error('No video track');
    const sink=new VideoSampleSink(track);
    const indexes=allFrames ? moments.map((_, i) => i) : [0,Math.floor(moments.length/2),moments.length-1];
    const distances:number[]=[];
    for(const i of indexes) {
      assertIdle(permit);
      const frame=await sink.getSample(i/4);
      if(!frame) throw new Error('Missing decoded frame');
      try {
        if(Math.abs(frame.timestamp-i/4)>0.001) throw new Error('Decoded frame timestamp mismatch');
        const src=await createImageBitmap(moments[i]!.webp);
        try {
          const preview=context(w,h), reference=context(w,h);
          frame.draw(preview.ctx,0,0,w,h);
          reference.ctx.drawImage(src,0,0,w,h);
          const distance=hammingDistance64(digest(reference.cvs),digest(preview.cvs));
          if(distance>6) throw new Error('Decoded dHash exceeds tolerance: '+distance+' at '+i);
          distances.push(distance);
        } finally {src.close();}
      } finally {frame.close();}
    }
    return distances;
  } finally {input.dispose();}
}
async function strip(moments:readonly RawMoment[],permit:IdlePermit) {
  const sampleCount=Math.min(16,moments.length);
  const spriteFrames=Array.from({length:sampleCount},(_,i)=>Math.round(i*(moments.length-1)/(sampleCount-1)));
  const sprite=context(320*sampleCount,200);
  for(const [tile,i] of spriteFrames.entries()) {
    assertIdle(permit);
    const bitmap=await createImageBitmap(moments[i]!.webp);
    try{sprite.ctx.drawImage(bitmap,tile*320,0,320,200);}finally{bitmap.close();}
  }
  for (const quality of [0.42,0.32,0.22]) {
    assertIdle(permit);
    const image=await sprite.cvs.convertToBlob({type:'image/webp',quality});
    if(image.type==='image/webp' && image.size<=80*1024) return {sprite:image,spriteFrames};
  }
  throw new Error('Verified WebP sprite exceeded budget');
}
export async function compactMoments(moments:readonly RawMoment[],permit:IdlePermit,preferSoftware=false,onAttempt?: (attempt:{ codec:Pick['codec']; preference:Preference; result:string })=>void):Promise<Compaction> {
  if(moments.length<12 || moments.length>120 || new Set(moments.map(x=>x.id)).size!==moments.length ||
    moments.some(x=>x.webp.type!=='image/webp'|| !x.webp.size || x.webp.size>2_000_000)) return {kind:'native',reason:'invalid-input'};
  assertIdle(permit);
  if(typeof VideoEncoder==='undefined'||typeof VideoDecoder==='undefined') return {kind:'native',reason:'webcodecs-unavailable'};
  let first: ImageBitmap;
  try { first=await createImageBitmap(moments[0]!.webp); }
  catch { assertIdle(permit); return {kind:'native',reason:'invalid-webp'}; }
  const scale=Math.min(1,1280/first.width,720/first.height);
  const w=Math.max(16,Math.floor(first.width*scale/16)*16),h=Math.max(16,Math.floor(first.height*scale/16)*16);
  first.close();
  let noSavings=false;
  for(const pick of PICKS) for(const preference of (preferSoftware?['prefer-software']:['no-preference','prefer-software']) as Preference[]) {
    try {
      const media=await produce(moments,pick,preference,w,h,permit);
      const deltas=await verify(media,moments,w,h,permit);
      const {sprite,spriteFrames}=await strip(moments,permit);
      if(media.size+sprite.size>=moments.reduce((sum,moment)=>sum+moment.webp.size,0)) {noSavings=true;onAttempt?.({codec:pick.codec,preference,result:'no-savings'});continue;}
      assertIdle(permit);
      return {kind:'verified',media,sprite,deltas,spriteFrames,codec:pick.codec,softwareRetry:preference==='prefer-software',
        offsets:moments.map((_,i)=>i*INTERVAL/1000),frameIds:moments.map(m=>m.id)};
    } catch (error) {
      if (permit.signal.aborted||!permit.stillIdle()||(error instanceof DOMException&&error.name==='AbortError')) throw error;
      onAttempt?.({codec:pick.codec,preference,result:String(error)});
    }
  }
  return {kind:'native',reason:noSavings?'no-savings':'no-verified-codec'};
}

/** Explicit export is separate from vault compaction: no sprite, publish or savings claim. */
export async function encodeWebmReel(moments: readonly RawMoment[], permit: IdlePermit): Promise<Blob> {
  if (moments.length < 2 || moments.length > 120 || new Set(moments.map(x => x.id)).size !== moments.length ||
      moments.some(x => x.webp.type !== 'image/webp' || !x.webp.size || x.webp.size > 2_000_000) ||
      moments.reduce((bytes, x) => bytes + x.webp.size, 0) > 64 * 1024 * 1024) {
    throw new Error('Reel input exceeds the supported bounds');
  }
  assertIdle(permit);
  if (typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined') throw new Error('WebM encoding unavailable');
  const first = await createImageBitmap(moments[0]!.webp);
  const scale = Math.min(1, 1280 / first.width, 720 / first.height);
  const w = Math.max(16, Math.floor(first.width * scale / 16) * 16);
  const h = Math.max(16, Math.floor(first.height * scale / 16) * 16);
  first.close();
  for (const preference of ['no-preference', 'prefer-software'] as const) {
    try {
      const media = await produce(moments, PICKS[0]!, preference, w, h, permit);
      if (!media.size || media.size > 32 * 1024 * 1024 || media.type !== 'video/webm') throw new Error('WebM output exceeds bounds');
      await verify(media, moments, w, h, permit, true);
      assertIdle(permit);
      return media;
    } catch (error) {
      assertIdle(permit);
      if (error instanceof DOMException && error.name === 'AbortError') throw error;
    }
  }
  throw new Error('Could not encode and verify a VP9 WebM in this browser');
}

/**
 * Safe redaction support: decode kept reel samples back into WebP stills so a
 * compacted, raw-reclaimed segment can be rebuilt without the forgotten
 * frames' pixels. Offsets are the compaction row's per-source reel offsets.
 */
export async function decodeReelMoments(
  reel: Blob, sourceIds: readonly string[], offsetsSeconds: readonly number[], permit: IdlePermit,
): Promise<RawMoment[]> {
  if (sourceIds.length !== offsetsSeconds.length || !sourceIds.length) throw new Error('Invalid reel redaction request');
  if (typeof VideoDecoder === 'undefined') throw new Error('WebCodecs unavailable');
  const input = new Input({ source: new BlobSource(reel), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('No video track in reel');
    const sink = new VideoSampleSink(track);
    const moments: RawMoment[] = [];
    for (const [index, id] of sourceIds.entries()) {
      assertIdle(permit);
      const at = offsetsSeconds[index]!;
      if (!Number.isFinite(at) || at < 0) throw new Error('Invalid reel offset');
      const frame = await sink.getSample(at);
      if (!frame) throw new Error('Missing decoded reel sample');
      try {
        if (Math.abs(frame.timestamp - at) > 0.001) throw new Error('Reel sample timestamp mismatch');
        const cvs = new OffscreenCanvas(Math.max(16, frame.displayWidth), Math.max(16, frame.displayHeight));
        const ctx = cvs.getContext('2d');
        if (!ctx) throw new Error('2D canvas unavailable');
        frame.draw(ctx, 0, 0);
        const webp = await cvs.convertToBlob({ type: 'image/webp', quality: 0.9 });
        if (webp.type !== 'image/webp' || !webp.size || webp.size > 2_000_000) throw new Error('Redacted still exceeds bounds');
        moments.push({ id, webp });
      } finally { frame.close(); }
    }
    return moments;
  } finally { input.dispose(); }
}
