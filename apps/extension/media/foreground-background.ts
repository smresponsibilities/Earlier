import {browser} from 'wxt/browser';
import {BoundedCaptureSession,SESSION_LIMITS,type SessionObservation,type SessionToken,type SampleTicket} from '../../../packages/core/src/bounded-capture-session.ts';
import {isExactRecord} from './sender';
import {safeTitle} from './session';
import {verifyPopupDocument,type PopupSender as Sender} from './foreground-popup-proof';
import {FOREGROUND_OFFSCREEN,FOREGROUND_PERMISSION,FOREGROUND_POPUP,PRIVACY_KEY,type ForegroundReason,type ForegroundStartStage,type ForegroundStatus} from './foreground-protocol';

type API={
  runtime?:{getContexts(filter:{contextTypes:['POPUP'];documentUrls:string[]}):Promise<{documentId?:string;documentUrl?:string;windowId?:number;tabId?:number;incognito?:boolean}[]>};
  tabCapture?:{getMediaStreamId(input:{targetTabId:number}):Promise<string>};
};
type Active={id:string;tabId:number;windowId:number;popup?:{sender:Sender;documentId:string;until:number};focusEpoch:number;sampleEpoch?:number;focusPendingUntil:number;focusTimer?:ReturnType<typeof setTimeout>;sampled:boolean;token?:SessionToken;ticket?:SampleTicket;frames:number;
  attempts:number;expiresAt:number;ready:boolean;initiated:boolean;mediaRequested?:boolean;marking?:Promise<void>;timer?:ReturnType<typeof setTimeout>};
const CRASH_MARKER='earlier-tab-session-crash-v1';
const POPUP_LEASE_MS=650;
const FOCUS_GRACE_MS=450;
const clock=()=>({wall:Date.now(),mono:performance.now()});
const senderAt=(sender:Sender,page:string)=>sender.id===browser.runtime.id &&
  sender.url===new URL(page,browser.runtime.getURL('/')).href && sender.tab===undefined && (sender.frameId===undefined || sender.frameId===0);

export function registerForegroundCapture(ensureDocument:()=>Promise<void>,closeIdleDocument:()=>Promise<void>) {
  const api=(globalThis as unknown as {chrome?:API}).chrome;
  if (!api?.runtime?.getContexts) return;
  const runtime=api.runtime;
  let active:Active|undefined, draining:Promise<void>|undefined, reason:ForegroundReason|undefined;
  let drainBlocked=false, sampled=0;
  let startStage:ForegroundStartStage|undefined;
  const gate=new BoundedCaptureSession(()=>{
    if(active)void stop(active,active.attempts>=SESSION_LIMITS.frames?'limit':'context-changed');
  });
  const status=():ForegroundStatus=>active ?
    {status:active.ready?'running':'starting',expiresAt:active.expiresAt,frames:active.frames,sampled,...(startStage?{startStage}:{})}:
    {status:draining?'stopping':'off',sampled,...(reason?{reason}:{}),...(startStage?{startStage}:{})};
  const send=(kind:string,s:Active,fields:Record<string,unknown>={})=>
    browser.runtime.sendMessage({kind:'foreground-offscreen/'+kind,id:s.id,...fields});
  async function revoke() {
    try {await browser.permissions.remove(FOREGROUND_PERMISSION);return !await browser.permissions.contains(FOREGROUND_PERMISSION);}
    catch {return false;}
  }
  const startup=(async()=>{
    const stored=await browser.storage.local.get(CRASH_MARKER);
    if(stored[CRASH_MARKER]!==true)return true; // a dormant consent grant belongs to the next explicit Start
    if(!await revoke())return false;
    await browser.storage.local.remove(CRASH_MARKER);
    return true;
  })().catch(()=>false);
  function stop(s:Active,why:ForegroundReason,keepDormantPermission=false) {
    if(active!==s)return draining??Promise.resolve();
    active=undefined;reason=why;clearTimeout(s.timer);clearTimeout(s.focusTimer);
    if(s.token)gate.stop(s.token);
    draining=(async()=>{
      const clear=browser.action.setBadgeText({text:''}).catch(()=>{});
      const removed=(async()=>{
        await s.marking?.catch(()=>{});
        return keepDormantPermission || revoke();
      })();
      const quiet=!s.initiated || await send('stop',s).catch(()=>false)===true;
      await clear;
      const revoked=await removed;
      if(!quiet||!revoked){reason='capture-error';drainBlocked=true;}
      else if(s.marking)await browser.storage.local.remove(CRASH_MARKER).catch(()=>{
        reason='capture-error';drainBlocked=true;
      });
      if(s.mediaRequested&&quiet)await closeIdleDocument().catch(()=>{});
    })().finally(()=>{draining=undefined;});
    return draining;
  }
  const stopTab=(id:number)=>{if(active?.tabId===id)void stop(active,'context-changed');};
  browser.tabs.onUpdated.addListener((id,info)=>{if(info.url!==undefined||info.status==='loading'||info.discarded===true)stopTab(id);});
  browser.tabs.onActivated.addListener(({windowId})=>{if(active?.windowId===windowId)void stop(active,'context-changed');});
  browser.tabs.onRemoved.addListener(stopTab);
  browser.tabs.onDetached.addListener(stopTab);
  browser.tabs.onReplaced?.addListener((_next,old)=>stopTab(old));
  browser.windows.onRemoved.addListener(id=>{if(active?.windowId===id)void stop(active,'context-changed');});
  browser.windows.onFocusChanged.addListener(id=>{
    const s=active;
    if(!s)return;
    const epoch=++s.focusEpoch; // invalidate preexisting tickets synchronously, before any focus lookup
    clearTimeout(s.focusTimer);
    s.focusPendingUntil=0;
    if(id===s.windowId)return;
    if(id!==browser.windows.WINDOW_ID_NONE){void stop(s,'context-changed');return;}
    s.focusPendingUntil=performance.now()+FOCUS_GRACE_MS;
    s.focusTimer=setTimeout(()=>{
      void observe(s,true).then(value=>{
        if(active===s&&s.focusEpoch===epoch&&!value?.focused)void stop(s,'context-changed');
      },()=>{if(active===s&&s.focusEpoch===epoch)void stop(s,'context-changed');});
    },FOCUS_GRACE_MS);
  });
  browser.storage.onChanged.addListener((changes,area)=>{if(active&&area==='local'&&Object.hasOwn(changes,PRIVACY_KEY))void stop(active,'context-changed');});
  browser.commands.onCommand.addListener(command=>{if(command==='stop-session'&&active)void stop(active,'explicit');});
  browser.permissions.onRemoved.addListener(({permissions})=>{if(active&&permissions?.includes('tabCapture'))void stop(active,'permission-required');});
  const popupProof=(sender:Sender,documentId:unknown)=>verifyPopupDocument(runtime,sender,browser.runtime.id,
    browser.runtime.getURL(`/${FOREGROUND_POPUP}`),documentId);
  async function observe(s:Active,allowOwnPopup=false):Promise<SessionObservation|null> {
    if(active!==s)return null;
    const [win,tabs,permitted,stored]=await Promise.all([
      browser.windows.get(s.windowId),browser.tabs.query({active:true,windowId:s.windowId}),
      browser.permissions.contains(FOREGROUND_PERMISSION),browser.storage.local.get(PRIVACY_KEY),
    ]);
    const tab=tabs.length===1?tabs[0]:undefined;
    const native=win.focused===true;
    const proof=allowOwnPopup?s.popup:undefined;
    let ownPopup=false;
    if(!native&&proof&&performance.now()<proof.until&&await popupProof(proof.sender,proof.documentId)){
      const last=await browser.windows.getLastFocused({windowTypes:['normal']});
      ownPopup=last.id===s.windowId&&last.type==='normal'&&last.incognito===false&&!!last.state&&last.state!=='minimized'&&
        performance.now()<proof.until;
    }
    const focused=native||ownPopup;
    if(active!==s||win.id!==s.windowId||win.type!=='normal'||!win.state||win.state==='minimized'||win.incognito!==false||
        !tab?.url||tab.pendingUrl||tab.id!==s.tabId||tab.windowId!==s.windowId||!tab.active||tab.discarded||tab.status!=='complete')return null;
    const raw=stored[PRIVACY_KEY] as {pauseUntil?:number;excludedDomains?:string[]}|undefined;
    return {binding:{tabId:s.tabId,windowId:s.windowId,url:tab.url,documentId:s.id},permitted,focused,
      incognito:tab.incognito!==false,captureEnabled:true,idleState:'active',policy:{pauseUntil:raw?.pauseUntil,block:raw?.excludedDomains}};
  }
  async function launch(s:Active,sender:Sender,documentId:string):Promise<ForegroundStatus> {
    try {
      startStage='popup-sender-context';
      if(!await popupProof(sender,documentId))throw new Error('popup');
      s.popup={sender,documentId,until:performance.now()+POPUP_LEASE_MS};
      startStage='foreground';
      const before=await observe(s,true);
      if(!before||!before.focused){void stop(s,'not-foreground');return status();}
      startStage='permission-check';
      if(!before.permitted){void stop(s,'permission-required');return status();}
      startStage='policy';
      const token=gate.start(before,clock(),true);
      if(!token){void stop(s,'restricted');return status();}
      s.token=token;
      startStage='recovery-marker';
      s.marking=browser.storage.local.set({[CRASH_MARKER]:true});
      await s.marking;
      if(active!==s)return status();
      s.mediaRequested=true;
      startStage='offscreen';
      await ensureDocument();
      startStage='recheck';
      const latest=await observe(s,true);
      if(!latest||!gate.authorize(token,latest,clock()))throw new Error('binding');
      startStage='stream-id';
      let streamId:string|undefined;
      try{
        streamId=await api?.tabCapture?.getMediaStreamId({targetTabId:s.tabId});
      }catch(error){
        // activeTab may have been granted before optional tabCapture was granted.
        // Chromium does not upgrade an existing per-tab grant via another toolbar
        // invocation. It must mint a fresh per-tab grant; never obtain a stream
        // from another tab or navigate the user's current tab on their behalf.
        if(error instanceof Error&&/^Extension has not been invoked for the current page[ .(]/i.test(error.message)&&active===s){
          await stop(s,'fresh-toolbar-tab',true);
          return status();
        }
        throw error;
      }
      startStage='stream-recheck';
      const after=await observe(s,true);
      if(!streamId||!after||!gate.authorize(token,after,clock()))throw new Error('binding');
      startStage='badge';
      await browser.action.setBadgeBackgroundColor({color:'#E86A2C'});
      if(active!==s)throw new Error('ended');
      await browser.action.setBadgeText({text:'REC'});
      if(active!==s){await browser.action.setBadgeText({text:''});throw new Error('ended');}
      startStage='media';
      s.initiated=true;
      // A bounded session owns one segment for its whole life. The vault
      // creates it atomically with the first frame; renaming the live segment
      // in Overview cannot fracture the session afterwards.
      const segmentId=crypto.randomUUID();
      const [zoom,tabRow]=await Promise.all([
        browser.tabs.getZoom(s.tabId).catch(()=>undefined),
        browser.tabs.get(s.tabId).catch(()=>undefined),
      ]);
      if(active!==s)throw new Error('ended');
      const title=safeTitle(tabRow?.title,before.binding.url);
      if(await send('begin',s,{streamId,origin:new URL(before.binding.url).origin,expiresAt:s.expiresAt,
          segmentId,zoomFactor:typeof zoom==='number'&&Number.isFinite(zoom)&&zoom>0?zoom:1,
          ...(title?{title}:{})})!==true||active!==s)
        throw new Error('media');
      startStage='ready';
      s.ready=true;
      return status();
    } catch {if(active===s)void stop(s,'capture-error');return status();}
  }
  async function offscreen(kind:string,m:Record<string,unknown>) {
    const s=active;
    if(!s?.token||!s.initiated||s.id!==m.id){
      if(kind==='ended'&&!s&&!draining)void closeIdleDocument().catch(()=>{});
      return false;
    }
    const token=s.token;
    if(kind==='ended'){void stop(s,'worker-lost');return true;}
    if(kind==='finish'){
      if(!s.ticket||m.number!==s.attempts)return false;
      const ticket=s.ticket;s.ticket=undefined;
      if(m.stored===true)s.frames++;
      return gate.finish(token,ticket);
    }
    const focusEpoch=s.focusEpoch;
    const observed=await observe(s,kind==='lease').catch(()=>null);
    if(active!==s||focusEpoch!==s.focusEpoch)return kind==='lease'&&active===s&&performance.now()<s.focusPendingUntil;
    if(!observed){void stop(s,'context-changed');return false;}
    if(kind==='lease'){
      if(!observed.focused&&performance.now()<s.focusPendingUntil)return true;
      return gate.authorize(token,observed,clock());
    }
    // A popup lease can keep the track alive, but cannot authorize an app sample,
    // pre-stage, or commit. Never revive a ticket issued before any focus event.
    if(!observed.focused||performance.now()<s.focusPendingUntil||
        (s.popup&&performance.now()<s.popup.until))return false;
    if(kind==='sample'){
      const ticket=gate.sample(token,observed,clock());
      if(!ticket)return false;
      s.ticket=ticket;s.sampled=false;s.sampleEpoch=s.focusEpoch;return ++s.attempts;
    }
    if(m.number!==s.attempts||!s.ticket||s.sampleEpoch!==s.focusEpoch)return false;
    if(kind==='sampling'){
      if(s.sampled||!gate.authorize(token,observed,clock()))return false;
      s.sampled=true;sampled++;return true;
    }
    if(kind==='prepare')return gate.authorize(token,observed,clock());
    return kind==='commit'&&gate.commit(token,s.ticket,observed,clock());
  }
  browser.runtime.onConnect.addListener(port=>{
    const sender=port.sender;
    const s=active;
    if(!s?.initiated||!sender||!senderAt(sender,FOREGROUND_OFFSCREEN)||port.name!=='foreground-lease/'+s.id){
      if(port.name.startsWith('foreground-lease/'))port.disconnect();
      return;
    }
    port.onDisconnect.addListener(()=>{if(active===s)void stop(s,'worker-lost');});
    // A per-generation channel detects a worker restart; timer/lease still cover disconnect delivery delay.
    port.postMessage({ready:true});
  });
  browser.runtime.onMessage.addListener((m,sender,reply)=>{
    if(isExactRecord(m,['kind','id'],['number','stored'])&&typeof m.kind==='string'&&
        m.kind.startsWith('foreground-worker/')&&senderAt(sender,FOREGROUND_OFFSCREEN)){
      void offscreen(m.kind.slice('foreground-worker/'.length),m).then(reply,()=>reply(false));return true;
    }
    if(!senderAt(sender,FOREGROUND_POPUP)||!isExactRecord(m,['kind'],['tabId','windowId','popupFocused','popupDocumentId'])||
        typeof m.kind!=='string'||!m.kind.startsWith('foreground-session/'))return;
    const failure=(stage:ForegroundStartStage):ForegroundStatus=>({status:'off',reason:'unavailable',startStage:stage});
    let requestStage:ForegroundStartStage='popup-sender-context';
    void(async()=>{
      const documentId=m.popupDocumentId;
      if(typeof documentId!=='string'||!await popupProof(sender,documentId))return failure(requestStage);
      requestStage='recovery-marker';
      const reset=await startup;
      if(!reset){drainBlocked=true;reason='capture-error';}
      requestStage='popup-request';
      if(m.kind==='foreground-session/status'){
        const s=active;
        if(s&&m.popupFocused===true&&m.tabId===s.tabId&&m.windowId===s.windowId){
          // Chromium's popup has its own document, not a windowId. The packaged
          // popup verifies visibility and focus, then the worker verifies exact
          // document, normal-window focus history, and active tab before every lease.
          s.popup={sender,documentId,until:performance.now()+POPUP_LEASE_MS};
        }
        return status();
      }
      if(m.kind==='foreground-session/stop'){
        if(active)await stop(active,'explicit');
        else if(draining)await draining;
        else reason=await revoke()?'explicit':'capture-error';
        return status();
      }
      if(drainBlocked)return failure('recovery-marker');
      if(m.kind!=='foreground-session/start'||!Number.isSafeInteger(m.tabId)||!Number.isSafeInteger(m.windowId))
        return failure(requestStage);
      if(active||draining)return status();
      const s:Active={id:crypto.randomUUID(),tabId:m.tabId as number,windowId:m.windowId as number,
        expiresAt:Date.now()+SESSION_LIMITS.durationMs,frames:0,attempts:0,ready:false,initiated:false,focusEpoch:0,focusPendingUntil:0,sampled:false};
      active=s;
      s.timer=setTimeout(()=>void stop(s,'expired'),SESSION_LIMITS.durationMs);
      return launch(s,sender,documentId);
    })().then(reply,()=>reply(failure(requestStage)));
    return true;
  });
  // No resurrection after restart. The older media document independently expires if its lease is lost.
  void browser.action.setBadgeText({text:''}).catch(()=>{});
}
