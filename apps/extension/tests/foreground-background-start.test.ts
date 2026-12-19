import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';
import {verifyPopupDocument} from '../media/foreground-popup-proof';

const mock=vi.hoisted(()=>({browser:{} as Record<string,unknown>}));
vi.mock('wxt/browser',()=>mock);
import {registerForegroundCapture} from '../media/foreground-background';

const root='chrome-extension://test/';
const popup=root+'popup.html';
const documentId='native-popup-document';
const sender={id:'test',url:popup};
const marker='earlier-tab-session-crash-v1';
const nativeRow={documentId,documentUrl:popup,tabId:-1,windowId:-1,incognito:false};
const getContexts=async()=>[nativeRow];
afterEach(()=>vi.unstubAllGlobals());

test('tabless native popup is document-bound even when Chromium omits MessageSender.documentId', async () => {
  assert.equal(await verifyPopupDocument({getContexts},sender,'test',popup,documentId),true);
  assert.equal(await verifyPopupDocument({getContexts},{...sender,documentId},'test',popup,documentId),true);
  for(const wrong of [{...sender,tab:{id:2}}, {...sender,documentId:'different'}, {...sender,frameId:3},
    {...sender,url:root+'rewind.html'}, {...sender,id:'other'}]){
    assert.equal(await verifyPopupDocument({getContexts},wrong,'test',popup,documentId),false);
  }
  assert.equal(await verifyPopupDocument({getContexts:async()=>[nativeRow,nativeRow]},sender,'test',popup,documentId),false);
  assert.equal(await verifyPopupDocument({getContexts:async()=>[{...nativeRow,incognito:true}]},sender,'test',popup,documentId),false);
  assert.equal(await verifyPopupDocument({getContexts},sender,'test',popup,'stale'),false);
});

function worker(dirty=false,streamError='test transport error'){
  const win={id:3,type:'normal',state:'normal',focused:true,incognito:false};
  let data:Record<string,unknown>=dirty?{[marker]:true}:{};
  let hasPermission=true;
  type Handler=(m:unknown,s:unknown,reply:(value:unknown)=>void)=>void;
  let listener:Handler|undefined;
  const event={addListener:vi.fn()};
  const remove=vi.fn(async()=>{hasPermission=false;return true;});
  const getMediaStreamId=vi.fn(async()=>{assert.equal(data[marker],true);throw new Error(streamError);});
  Object.assign(mock.browser,{
    runtime:{id:'test',getURL:(path:string)=>new URL(path.replace(/^\//,''),root).href,onMessage:{addListener:(fn:Handler)=>{listener=fn;}},
      onConnect:event},
    tabs:{onUpdated:event,onActivated:event,onDetached:event,onRemoved:event,
      query:async()=>[{id:4,windowId:3,url:'https://example.org/?x=2#top',status:'complete',incognito:false,active:true}]},
    windows:{get:async()=>win,getLastFocused:async()=>win,onRemoved:event,onFocusChanged:event},
    commands:{onCommand:event},
    permissions:{remove,contains:async()=>hasPermission,onRemoved:event},
    storage:{local:{get:async()=>data,set:async(value:Record<string,unknown>)=>{data={...data,...value};},
      remove:async(key:string)=>{delete data[key];}},onChanged:event},
    action:{setBadgeText:async()=>{}},
  });
  vi.stubGlobal('chrome',{runtime:{getContexts},tabCapture:{getMediaStreamId}});
  registerForegroundCapture(async()=>{},async()=>{});
  const send=(kind:string,proof=documentId)=>new Promise<Record<string,unknown>>(resolve=>{
    assert(listener);listener({kind:'foreground-session/'+kind,popupDocumentId:proof,tabId:4,windowId:3},sender,
      value=>resolve(value as Record<string,unknown>));
  });
  return {send,remove,getMediaStreamId};
}

test('cold worker retains dormant consent and rejects stale popup without revoking', async () => {
  const w=worker();
  assert.equal((await w.send('status')).status,'off');
  assert.deepEqual(await w.send('start','stale'),{status:'off',reason:'unavailable',startStage:'popup-sender-context'});
  assert.equal(w.remove.mock.calls.length,0);
  assert.equal(w.getMediaStreamId.mock.calls.length,0);
});

test('trusted tabless popup reaches stream allocation and rollback retains exact failing phase', async () => {
  const w=worker();
  const result=await w.send('start');
  assert.equal(result.startStage,'stream-id');
  assert.equal(result.reason,'capture-error');
  assert.equal(w.getMediaStreamId.mock.calls.length,1);
  const status=await w.send('stop');
  assert.equal(status.status,'off');
  assert.equal(status.startStage,'stream-id');
  assert.equal(w.remove.mock.calls.length,1);
});

test('prior worker crash revokes marked capture without restarting it', async () => {
  const w=worker(true);
  assert.equal((await w.send('status')).status,'off');
  assert.equal(w.remove.mock.calls.length,1);
  assert.equal(w.getMediaStreamId.mock.calls.length,0);
});

test('a browser refusal of a cached pre-consent tab grant preserves dormant consent until explicit revoke', async () => {
  const w=worker(false,'Extension has not been invoked for the current page (see activeTab permission). Chrome pages cannot be captured.');
  const result=await w.send('start');
  assert.equal(result.status,'off');
  assert.equal(result.startStage,'stream-id');
  assert.equal(result.reason,'fresh-toolbar-tab');
  assert.equal(w.getMediaStreamId.mock.calls.length,1);
  assert.equal(w.remove.mock.calls.length,0);
  assert.equal((await w.send('stop')).reason,'explicit');
  assert.equal(w.remove.mock.calls.length,1);
});
