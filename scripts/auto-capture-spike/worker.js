import { PolicyEngine } from '../../packages/core/src/policy.ts';
import { computeDHash64, hammingDistance64 } from '../../packages/core/src/dhash.ts';
import { decodeJpeg } from '../../packages/media/src/image.ts';

const { variant, origin, otherOrigin, fixtureKey, fixturePregranted } = globalThis.spikeConfig;
const api = globalThis.browser ?? globalThis.chrome;
const isA = variant === 'option-a-all-urls';
const broad = { origins: ['<all_urls>'] };
const localHosts = { origins: ['http://127.0.0.1/*', 'http://localhost/*'] };
const policy = new PolicyEngine({ block: ['localhost'] });
const state = { active: false, setup: null, events: [], attempted: 0, kept: 0, duplicates: 0, acquired: 0, magenta: 0, blocked: 0 };
let navigation = 0;
let generation = 0, pinned, expiry, previous, lastAt, pending, timer, building, offscreenOpen = false;
let autoArmed=false, autoTimer;
const approval = new Map();
const caps = isA ? 1500 : 5000;
const emit = (reason, bytes=0) => { state.events.push({ reason, bytes }); if (state.events.length > 50) state.events.shift(); };
const send = (method, payload={}) => api.runtime.sendMessage({ spike: 'offscreen', method, key:fixtureKey, ...payload });

function fixture(url) {
  try {
    const u = new URL(url);
    return (u.origin === origin || u.origin === otherOrigin) && u.searchParams.get('fixture') === fixtureKey &&
      ['/article','/diagram','/login','/checkout'].includes(u.pathname) ? u : null;
  } catch { return null; }
}
async function current() {
  const w = await api.windows.getLastFocused({windowTypes:['normal']});
  if (!w?.focused || w.incognito !== false || w.state === 'minimized') return null;
  const [tab] = await api.tabs.query({active:true,windowId:w.id});
  if (!fixture(tab?.url) || tab.incognito !== false || !Number.isInteger(tab.id)) return null;
  return {url:tab.url,tabId:tab.id,windowId:w.id,now:Date.now(),navigationGeneration:navigation,
    consentGeneration:generation,incognito:false,focused:true,idleState:'active',foregroundGesture:true,captureEnabled:true};
}
async function permitted() {
  return !isA || await api.permissions.contains(fixturePregranted?localHosts:broad);
}
async function ensureOffscreen() {
  if (offscreenOpen) return;
  if (!building) building = (async()=>{
    const existing=await api.runtime.getContexts?.({contextTypes:['OFFSCREEN_DOCUMENT'],documentUrls:[api.runtime.getURL('offscreen.html')]});
    if(!existing?.length) await api.offscreen.createDocument({url:'offscreen.html',reasons:isA?['WORKERS']:['USER_MEDIA','WORKERS'],
      justification:'Disposable synthetic loopback fixture only; bounded local vault and numeric canary evidence'});
  })();
  try { await building; offscreenOpen = true; } finally { building = null; }
}
async function stop(reason='stop') {
  const token = ++generation;
  state.active = false;
  pinned = null;
  clearTimeout(timer);
  clearTimeout(autoTimer);
  autoArmed=false;
  approval.clear();
  emit(reason);
  await api.action.setBadgeText({text:''}).catch(()=>{});
  if (token === generation && offscreenOpen && !isA) await send('stop').catch(()=>{});
}
async function start(tab) {
  if (!fixture(tab.url) || !policy.shouldCapture({url:tab.url,tabId:tab.id,windowId:tab.windowId,now:Date.now(),
    navigationGeneration:generation,consentGeneration:generation,incognito:tab.incognito,focused:true,
    idleState:'active',foregroundGesture:true,captureEnabled:true})) return;
  if (state.active || state.setup === 'pending') return;
  state.setup = 'pending';
  const setupStarted=performance.now();
  try {
    const initial = await current();
    if (initial?.url !== tab.url || initial?.tabId !== tab.id) throw new Error('foreground-not-bound');
    if (isA && !(await permitted())) {
      state.setup = 'need-consent';
      return;
    }
    const token = ++generation;
    const id = isA ? null : await api.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    await ensureOffscreen();
    if (id) {
      const result = await send('start',{streamId:id});
      if (!result?.live) throw new Error('stream-not-live');
    }
    if (token !== generation || (await current())?.tabId !== tab.id) throw new Error('capture-start-changed');
    state.active = true;
    state.setup = 'ready';
    pinned = {tabId:tab.id,windowId:tab.windowId,url:tab.url};
    expiry = performance.now()+600000;
    state.setupMs=Math.round(performance.now()-setupStarted);
    lastAt = -Infinity;
    previous = null;
    await api.action.setBadgeBackgroundColor({color:'#b45309'});
    await api.action.setBadgeText({text:'ON'});
    timer = setTimeout(()=>void stop('expired'),600000);
  } catch(e) {
    state.setup = String(e?.message).includes('activeTab') ? 'active-tab-unavailable' : 'setup-error';
    await stop('setup-error');
  }
}
function queueOneScheduledSample() {
  if(!autoArmed||!state.active)return;
  clearTimeout(autoTimer);
  // The deterministic fixture arms exactly one positive scheduling trial.
  // Race/kill probes use their own rendezvous and cannot overlap this timer.
  const settle=isA?900:5000;
  autoTimer=setTimeout(async()=>{
    if(!autoArmed||!state.active)return;
    autoArmed=false;
    state.automaticResult=await attempt();
  },settle);
}
api.action.onClicked.addListener(tab=>void start(tab));
api.tabs.onRemoved.addListener(id=>{ if (pinned?.tabId === id && !isA) void stop('tab-closed'); if (pinned?.tabId === id || watched?.tabId===id) navigation++; });
api.tabs.onActivated.addListener(info=>{ if (watched?.windowId===info.windowId && watched.tabId!==info.tabId) navigation++; if (!isA && pinned?.windowId === info.windowId && pinned.tabId !== info.tabId) void stop('tab-switched'); if(isA)queueOneScheduledSample(); });
api.tabs.onUpdated.addListener((id,change)=>{ if(watched?.tabId===id&&(change.url||change.status==='loading')) navigation++; if (!isA && pinned?.tabId === id && change.url && change.url !== pinned.url) void stop('tab-navigated'); if(isA&&change.status==='complete')queueOneScheduledSample(); });
api.windows.onFocusChanged.addListener(id=>{ if(watched && id!==watched.windowId) navigation++; if (!isA && pinned && id !== pinned.windowId) void stop('window-blurred'); if(isA)queueOneScheduledSample(); });
api.permissions.onRemoved.addListener(()=>{ if(isA) void stop('permission-removed'); });
void api.action.setBadgeText({text:''}).catch(()=>{});

async function canWrite(before) {
  if (!state.active || !await permitted()) return false;
  const after = await current();
  return !!after && generation === before.consentGeneration && policy.verifyAfterCapture(before,after);
}
function date(ts) {
  const d = new Date(ts);
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
}

// No runtime message can start an attempt. Only the isolated CI service-worker
// execution context can place the bounded rendezvous around the real browser API.
let release, watched;
async function rendezvous() {
  await new Promise(resolve => {
    const timeout=setTimeout(()=>{ release=null; resolve(); },5500);
    release=()=>{ clearTimeout(timeout); release=null; resolve(); };
  });
}
async function attempt(mode='normal') {
  if (!state.active || pending || performance.now()>=expiry || state.kept>=30 || !(await permitted())) return { reason:'off' };
  const before = await current();
  if (!before || !policy.shouldCapture(before) || (!isA && pinned.tabId !== before.tabId)) {
    state.blocked++;
    return { reason:'policy' };
  }
  if (performance.now()-lastAt < caps) return { reason:'rate' };
  lastAt = performance.now();
  state.attempted++;
  let result;
  try {
    pending=true;
    watched=before;
    if (mode==='pre-call-race') await rendezvous();
    // Any delayed call still belongs to the same window and synthetic nonce scope.
    let sampled;
    // Absolute boundary even for the intentional stale-snapshot experiment.
    if (isA && mode==='pre-call-race' && (await current())?.windowId!==before.windowId) return {reason:'fixture-boundary'};
    const started=performance.now();
    if (isA) {
      let jpeg;
      try { jpeg=await api.tabs.captureVisibleTab(before.windowId,{format:'jpeg',quality:85}); }
      catch(e){
        const m=String(e?.message??'');
        if(fixturePregranted&&/missing.*activeTab|activeTab.*permission|all_urls|permission.*required/i.test(m)){
          emit('browser-denied-loopback-capture');
          return {reason:'browser-denied-loopback-capture'};
        }
        throw e;
      }
      const decoded=await createImageBitmap(decodeJpeg(jpeg));
      try {
        const canvas=new OffscreenCanvas(128,96);
        const ctx=canvas.getContext('2d',{willReadFrequently:true});
        ctx.drawImage(decoded,0,0,128,96);
        const rgba=ctx.getImageData(0,0,128,96).data;
        sampled={...metrics(rgba),jpeg};
      } finally { decoded.close(); }
    } else {
      sampled=await send('sample');
      if(!sampled?.hash) return { reason:'stream-ended' };
    }
    state.acquired++;
    if (sampled.magenta) state.magenta++;
    result={ reason:'sampled',magenta:sampled.magenta, millis:Math.round(performance.now()-started) };
    if (mode==='post-sample-race') await rendezvous();
    if (mode==='calibration') return {...result,reason:'calibration-no-write'};
    if (fixturePregranted) return {...result,reason:'loopback-observed-no-write'};
    if (!await canWrite(before)) { emit('post-denied'); return {...result,reason:'post-denied'}; }
    if (previous && hammingDistance64(BigInt('0x'+previous),BigInt('0x'+sampled.hash))<=4) {
      state.duplicates++;
      emit('duplicate');
      return {...result,reason:'duplicate'};
    }
    const id=crypto.randomUUID(), ts=Date.now(), u=new URL(before.url);
    approval.set(id,before);
    try {
      const write=await send('commit',{id,sampleId:sampled.sampleId,jpeg:sampled.jpeg,frame:{id,ts,day:date(ts),segment:id,
        domain:u.hostname,url:u.origin+'/',manualBurst:true}});
      if (!write?.wrote) return {...result,reason:'vault-denied'};
      state.kept++;
      previous=sampled.hash;
      emit('kept',write.bytes);
      return {...result,reason:'kept'};
    } finally {
      approval.delete(id);
    }
  } catch {
    emit('acquisition-or-persistence-error');
    return {reason:'api-error'};
  } finally {
    if (!isA && offscreenOpen) await send('release-sample').catch(()=>{});
    pending=false;
    watched=null;
  }
}
function metrics(rgba) {
  let magenta=0;
  for(let i=0;i<rgba.length;i+=4) if(rgba[i]>=200&&rgba[i+1]<=60&&rgba[i+2]>=200) magenta++;
  return {magenta:magenta>rgba.length/4*.01,hash:computeDHash64(rgba,128,96).toString(16).padStart(16,'0')};
}
api.runtime.onMessage.addListener((m,s,reply)=>{
  if (m?.spike!=='authorize' || m.key!==fixtureKey || s.id!==api.runtime.id || s.url!==api.runtime.getURL('offscreen.html')) return false;
  const before=approval.get(m.id);
  Promise.resolve(before ? canWrite(before) : false).then(reply,()=>reply(false));
  return true;
});
globalThis.spike = {
  attempt, stop, state:()=>({...state,armed:!!release,badgeActive:state.active}),
  release:()=>release?.(), inspect:()=>send('inspect'), permit:permitted,
  hasBroad:()=>api.permissions.contains(broad),
  streamLive:()=>offscreenOpen?send('status'):false,
  armScheduledSample:()=>{if(!state.active)return false;state.automaticResult=null;autoArmed=true;queueOneScheduledSample();return true;},
  held:()=>!!release, ensureOffscreen
};
