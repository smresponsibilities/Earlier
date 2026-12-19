import { PolicyEngine } from '../../packages/core/src/policy.ts';
import { computeDHash64, hammingDistance64 } from '../../packages/core/src/dhash.ts';
import { decodeJpeg, imageDimensions } from '../../packages/media/src/image.ts';
import { VaultClient, DIRECTORY } from '../../packages/storage/src/index.ts';

const {origin, otherOrigin, fixtureKey}=globalThis.spikeConfig;
const api=globalThis.browser;
const broad={origins:['<all_urls>']};
const policy=new PolicyEngine({block:['localhost']});
const client=new VaultClient(new Worker(new URL('vault-worker.js',location.href),{type:'module'}));
let active=false, expiry=0, generation=0, navigation=0, watching, release, pending=false, last=-Infinity, previous, count=0;
const totals={attempted:0,acquired:0,duplicates:0};
function fixture(raw) {
  try {
    const u=new URL(raw);
    return (u.origin===origin||u.origin===otherOrigin)&&u.searchParams.get('fixture')===fixtureKey&&
      ['/article','/diagram','/login','/checkout'].includes(u.pathname) ? u : null;
  } catch { return null; }
}
async function current() {
  const w=await api.windows.getLastFocused({windowTypes:['normal']});
  if(!w?.focused||w.incognito!==false||w.state==='minimized')return null;
  const [t]=await api.tabs.query({active:true,windowId:w.id});
  if(!fixture(t?.url)||t.incognito!==false||!Number.isInteger(t.id))return null;
  return {url:t.url,tabId:t.id,windowId:w.id,now:Date.now(),navigationGeneration:navigation,
    consentGeneration:generation,incognito:false,focused:true,idleState:'active',foregroundGesture:true,captureEnabled:true};
}
const permitted=()=>api.permissions.contains(broad);
async function stop() {
  generation++;active=false;
  await api.action.setBadgeText({text:''});
}
api.tabs.onActivated.addListener(e=>{if(watching?.windowId===e.windowId&&watching.tabId!==e.tabId) navigation++;});
api.tabs.onUpdated.addListener((id,change)=>{if(watching?.tabId===id&&(change.url||change.status==='loading')) navigation++;});
api.tabs.onRemoved.addListener(id=>{if(watching?.tabId===id)navigation++;});
api.windows.onFocusChanged.addListener(id=>{if(watching&&id!==watching.windowId)navigation++;});
api.permissions.onRemoved.addListener(()=>void stop());
async function authorized(before) {
  if(!active||!await permitted())return false;
  const after=await current();
  return !!after&&generation===before.consentGeneration&&policy.verifyAfterCapture(before,after);
}
function pixels(img) {
  const canvas=new OffscreenCanvas(128,96), ctx=canvas.getContext('2d',{willReadFrequently:true});
  ctx.drawImage(img,0,0,128,96);
  const rgba=ctx.getImageData(0,0,128,96).data;
  let m=0;
  for(let i=0;i<rgba.length;i+=4)if(rgba[i]>=200&&rgba[i+1]<=60&&rgba[i+2]>=200)m++;
  return {magenta:m>rgba.length/4*.01,hash:computeDHash64(rgba,128,96)};
}
async function inspect() {
  const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY).catch(e=>{
    if(e.name==='NotFoundError')return null;
    throw e;
  });
  let files=0, magentaPersistedToDisk=0;
  if(dir)for await(const [n,h] of dir.entries()){
    if(h.kind!=='file'||!n.startsWith('frame-'))continue;
    files++;
    const image=await createImageBitmap(await h.getFile());
    try{if(pixels(image).magenta)magentaPersistedToDisk++;}finally{image.close();}
  }
  let rows=[];
  if((await indexedDB.databases()).some(db=>db.name===DIRECTORY))rows=await new Promise((resolve,reject)=>{
    const request=indexedDB.open(DIRECTORY);
    request.onerror=()=>reject(request.error);
    request.onsuccess=()=>{
      const db=request.result, q=db.transaction('frames').objectStore('frames').getAll();
      q.onerror=()=>{db.close();reject(q.error);};
      q.onsuccess=()=>{db.close();resolve(q.result);};
    };
  });
  return {files,rows:rows.length,magentaPersistedToDisk,groups:new Set(rows.map(row=>row.segment)).size,
    originOnly:rows.every(row=>row.url===origin+'/')};
}
function date(ts) {
  const d=new Date(ts);
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
}
function rendezvous() {
  return new Promise(resolve=>{
    const timer=setTimeout(()=>{release=null;resolve(false);},4500);
    release=()=>{clearTimeout(timer);release=null;resolve(true);};
  });
}
async function attempt(mode) {
  if(!active||pending||count>=30||Date.now()>=expiry||!await permitted())return {reason:'off'};
  const before=await current();
  if(!before||!policy.shouldCapture(before))return {reason:'policy'};
  if(performance.now()-last<1500)return {reason:'rate'};
  last=performance.now();totals.attempted++;
  pending=true;watching=before;
  try {
    if(mode==='race'&&!await rendezvous())return {reason:'rendezvous-expired'};
    // Never acquire outside the nonce-scoped disposable fixture, even when
    // deliberately testing a stale pre-check against another synthetic route.
    if(!await current()||!active||!await permitted())return {reason:'fixture-or-consent-changed'};
    const tick=performance.now();
    const jpeg=await api.tabs.captureVisibleTab(before.windowId,{format:'jpeg',quality:85});
    const image=await createImageBitmap(decodeJpeg(jpeg));
    try {
      const {magenta,hash}=pixels(image);
      const millis=Math.round(performance.now()-tick);
      totals.acquired++;
      const sampled={magenta,millis};
      if(mode==='calibration')return {...sampled,reason:'calibration-no-write'};
      if(mode==='pre-commit'&&!await rendezvous())return {...sampled,reason:'rendezvous-expired'};
      if(!await authorized(before))return {...sampled,reason:'post-denied'};
      if(previous!==undefined&&hammingDistance64(previous,hash)<=4){
        totals.duplicates++;return {...sampled,reason:'duplicate'};
      }
      const {width,height}=imageDimensions(image.width,image.height);
      const c=new OffscreenCanvas(width,height);
      c.getContext('2d').drawImage(image,0,0,width,height);
      const blob=await c.convertToBlob({type:'image/webp',quality:.72});
      if(blob.type!=='image/webp'||!blob.size)return {...sampled,reason:'encoding-unavailable'};
      const id=crypto.randomUUID(), ts=Date.now(), u=new URL(before.url);
      await client.guardedPut({id,ts,day:date(ts),segment:id,domain:u.hostname,url:u.origin+'/',manualBurst:true},
        await blob.arrayBuffer(),()=>authorized(before));
      count++;previous=hash;
      return {...sampled,reason:'kept'};
    } finally {image.close();}
  } catch {return {reason:'capture-or-vault-api-error'};}
  finally {pending=false;watching=null;release=null;}
}
async function dispatch(op,arg) {
  switch(op) {
    case 'attempt': return attempt(arg);
    case 'inspect': return inspect();
    case 'held': return !!release;
    case 'release': release?.();return true;
    case 'stop': await stop();return true;
    case 'state': return {active,hostGrant:await permitted(),visibleTabApi:typeof api.tabs.captureVisibleTab==='function',...totals};
    case 'start': {
      const pinned=await current();
      if(!pinned||!policy.shouldCapture(pinned)||!await permitted()||pending)return false;
      generation++;active=true;expiry=Date.now()+600000;last=-Infinity;previous=undefined;count=0;
      const token=generation;
      setTimeout(()=>{if(token===generation)void stop();},600000);
      await api.action.setBadgeBackgroundColor({color:'#b45309'});
      await api.action.setBadgeText({text:'ON'});
      return true;
    }
    default: return null;
  }
}
api.runtime.onMessage.addListener((m,s)=>{
  if(m?.key!==fixtureKey||s.id!==api.runtime.id||s.url!==api.runtime.getURL('consent.html'))return false;
  return dispatch(m.op,m.arg);
});
