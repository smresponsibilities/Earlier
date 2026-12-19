import { VaultClient, DIRECTORY } from '../../packages/storage/src/index.ts';
import { computeDHash64 } from '../../packages/core/src/dhash.ts';
import { isPackageSender } from '../../apps/extension/media/sender.ts';
import { decodeJpeg, imageDimensions } from '../../packages/media/src/image.ts';

const api=globalThis.browser??globalThis.chrome;
const client=new VaultClient(new Worker(new URL('vault-worker.js',location.href),{type:'module'}));
let stream, sample, streamGeneration=0;
const video=document.createElement('video');
video.muted=true;
video.playsInline=true;
if(document.body)document.body.append(video);
else document.addEventListener('DOMContentLoaded',()=>document.body.append(video),{once:true});
function live() { return !!stream?.getVideoTracks().some(t=>t.readyState==='live'); }
function stop() {
  streamGeneration++;
  stream?.getTracks().forEach(t=>t.stop());
  stream=null;
  video.srcObject=null;
  sample=null;
  return {live:live()};
}
function magenta(rgba) {
  let count=0;
  for(let i=0;i<rgba.length;i+=4) if(rgba[i]>=200&&rgba[i+1]<=60&&rgba[i+2]>=200) count++;
  return count>rgba.length/4*.01;
}
function lowRes(source) {
  const c=new OffscreenCanvas(128,96), cx=c.getContext('2d',{willReadFrequently:true});
  cx.drawImage(source,0,0,128,96);
  return cx.getImageData(0,0,128,96).data;
}
async function inspect() {
  const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY).catch(()=>null);
  let files=0,persistedMagenta=0;
  if (dir) for await(const [name,h] of dir.entries()) {
    if(h.kind!=='file'||!name.startsWith('frame-')) continue;
    files++;
    const image=await createImageBitmap(await h.getFile());
    try { if(magenta(lowRes(image))) persistedMagenta++; } finally {image.close();}
  }
  const names=await indexedDB.databases();
  const vault=names.find(x=>x.name==='earlier-vault-v1');
  if (!vault && files>0) throw new Error('OPFS exists without expected IDB vault');
  let frames=[];
  if (vault) frames=await new Promise((ok,err)=>{
    const r=indexedDB.open(vault.name);
    r.onerror=()=>err(r.error);
    r.onsuccess=()=>{
      const db=r.result, q=db.transaction('frames').objectStore('frames').getAll();
      q.onsuccess=()=>{db.close();ok(q.result);};
      q.onerror=()=>{db.close();err(q.error);};
    };
  });
  return {files,rows:frames.length,magentaPersistedToDisk:persistedMagenta,
    originOnly:frames.every(x=>new URL(x.url).origin+'/'===x.url),
    groups:new Set(frames.map(x=>x.segment)).size,live:live()};
}
async function dispatch(m) {
  switch(m.method) {
    case 'status': return {live:live()};
    case 'stop': return stop();
    case 'release-sample': sample=null; return {};
    case 'start': {
      stop();
      const token=streamGeneration;
      const next=await navigator.mediaDevices.getUserMedia({audio:false,video:{mandatory:{
        chromeMediaSource:'tab',chromeMediaSourceId:m.streamId,maxWidth:1280,maxHeight:720,maxFrameRate:12}}});
      if (streamGeneration!==token) {next.getTracks().forEach(t=>t.stop()); return {live:false};}
      stream=next;
      video.srcObject=stream;
      await video.play();
      return {live:live()};
    }
    case 'sample': {
      if(!live()||video.readyState<2||!video.videoWidth) return {live:false};
      const {width,height}=imageDimensions(video.videoWidth,video.videoHeight);
      const canvas=new OffscreenCanvas(width,height);
      canvas.getContext('2d').drawImage(video,0,0,width,height);
      const rgba=lowRes(canvas), sampleId=crypto.randomUUID();
      sample={canvas,id:sampleId};
      return {sampleId,magenta:magenta(rgba),hash:computeDHash64(rgba,128,96).toString(16).padStart(16,'0')};
    }
    case 'commit': {
      let canvas=sample&&sample.id===m.sampleId?sample.canvas:null;
      sample=null;
      if (!canvas && typeof m.jpeg==='string') {
        const img=await createImageBitmap(decodeJpeg(m.jpeg));
        const {width,height}=imageDimensions(img.width,img.height);
        canvas=new OffscreenCanvas(width,height);
        try {canvas.getContext('2d').drawImage(img,0,0,width,height);} finally {img.close();}
      }
      if(!canvas)return {wrote:false};
      const blob=await canvas.convertToBlob({type:'image/webp',quality:.72});
      if (blob.type!=='image/webp'||!blob.size) return {wrote:false};
      await client.guardedPut(m.frame,await blob.arrayBuffer(),()=>api.runtime.sendMessage({spike:'authorize',key:globalThis.spikeConfig.fixtureKey,id:m.id}));
      return {wrote:true,bytes:blob.size};
    }
    case 'inspect': return await inspect();
    default: throw new Error('unsupported-offscreen-operation');
  }
}
api.runtime.onMessage.addListener((m,s,reply)=>{
  if(m?.spike!=='offscreen'||m.key!==globalThis.spikeConfig.fixtureKey||!isPackageSender(s,api.runtime.id,api.runtime.getURL(''),'background')||
    (s.url!==undefined&&s.url!==api.runtime.getURL('worker.js')&&s.url!==api.runtime.getURL('')))return false;
  dispatch(m).then(reply,()=>reply(null));
  return true;
});
