import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Script } from 'node:vm';
import { setTimeout as sleep } from 'node:timers/promises';

/*
 * Test-only fixture. It observes temporary URL metadata visibility, not pixels.
 * The experiment makes no claim that captureVisibleTab can target an immutable
 * tab (the production API addresses the currently visible tab of a window).
 * It uses no production extension, user profile, host permissions, or URLs.
 */
const mode = process.argv[2] ?? '--native';
assert(['--fixture-only', '--native'].includes(mode), 'Use --fixture-only or --native.');
const scratch = await mkdtemp(join(tmpdir(), 'earlier-active-tab-'));
const extension = join(scratch, 'extension');
const server = createServer((req, res) => {
  const host = req.headers.host?.split(':')[0];
  if (!['127.0.0.1','localhost'].includes(host) || !['/start','/same','/other','/after-close'].includes(req.url)) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {
    'content-type':'text/html; charset=utf-8',
    'cache-control':'no-store',
    'content-security-policy':"default-src 'none'",
  }).end('<!doctype html><meta charset=utf-8><title>Earlier synthetic activeTab fixture</title><h1>Local test page</h1>');
});
let context;
const manifest = {
  manifest_version:3,
  name:'Earlier activeTab metadata fixture',
  version:'1.0.0',
  permissions:['activeTab'],
  action:{default_title:'Observe temporary permission (fixture only)',default_popup:'fixture-popup.html'},
  background:{service_worker:'fixture.js'},
  commands:{_execute_action:{suggested_key:{default:'Ctrl+Shift+Y'}}},
};
const workerSource = `
globalThis.fixtureInvocation = {count:0, tabId:null};
chrome.runtime.onMessage.addListener((message,sender) => {
  if (message?.type !== 'fixture-opened' || sender.url !== chrome.runtime.getURL('fixture-popup.html')) return;
  globalThis.fixtureInvocation = {count:globalThis.fixtureInvocation.count + 1, tabId:message.tabId};
});
`;
async function until(inspect, predicate, label, timeout = 7000) {
  const deadline = Date.now() + timeout;
  do {
    const result = await inspect();
    if (predicate(result)) return result;
    await sleep(100);
  } while (Date.now() < deadline);
  throw new Error(label);
}
try {
  await mkdir(extension);
  await writeFile(join(extension,'manifest.json'), JSON.stringify(manifest));
  await writeFile(join(extension,'fixture.js'), workerSource);
  await writeFile(join(extension,'fixture-popup.html'),'<!doctype html><meta charset="utf-8"><title>Local probe</title><p>Local permission test</p><script src="fixture-popup.js"></script>');
  await writeFile(join(extension,'fixture-popup.js'),'chrome.tabs.query({active:true,currentWindow:true}).then(([tab]) => { if (Number.isInteger(tab?.id)) return chrome.runtime.sendMessage({type:"fixture-opened",tabId:tab.id}); });');

  const savedManifest = JSON.parse(await readFile(join(extension,'manifest.json'),'utf8'));
  assert.deepEqual(savedManifest.permissions,['activeTab']);
  for (const key of ['host_permissions','optional_host_permissions','optional_permissions','content_scripts','externally_connectable']) {
    assert.equal(Object.hasOwn(savedManifest,key),false);
  }
  new Script(await readFile(join(extension,'fixture.js'),'utf8'));
  await new Promise((resolve,reject) => {
    server.once('error',reject);
    server.listen(0,'127.0.0.1',resolve);
  });
  const port = server.address().port;
  const origin = 'http://127.0.0.1:'+port;
  const alternate = 'http://localhost:'+port;
  const response = await fetch(origin+'/start');
  assert.equal(response.status,200);
  assert.equal(response.headers.get('content-security-policy'),"default-src 'none'");
  assert.match(await response.text(), /Local test page/);
  assert.equal((await fetch(origin+'/outside-fixture')).status,404);
  assert.equal((await fetch(alternate+'/other')).status,200,'Cross-origin loopback fixture must also be reachable');
  if (mode === '--fixture-only') {
    console.log(JSON.stringify({mode, result:'PASS', nativeExecuted:false, pixelsCaptured:false, immutableTargetProven:false}));
  } else {
    assert(process.env.DISPLAY,'The native probe requires a dedicated headed X11 display (see fixture README).');
    execFileSync('xdotool',['--version'],{timeout:3000,stdio:'ignore'});
    const location = new URL('../../.test-tools/node_modules/playwright/index.mjs', import.meta.url);
    const {chromium} = await import(location.href);
    const executablePath = process.env.EARLIER_CHROMIUM_EXECUTABLE;
    context = await chromium.launchPersistentContext(join(scratch,'profile'), {
      headless:false,
      viewport:null,
      ...(executablePath ? {executablePath} : {channel:'chromium'}),
      args:['--disable-extensions-except='+extension,'--load-extension='+extension],
    });
    const worker = context.serviceWorkers().find(w=>w.url().endsWith('/fixture.js')) ??
      await context.waitForEvent('serviceworker',{predicate:w=>w.url().endsWith('/fixture.js'),timeout:10000});
    const snapshot = id => worker.evaluate(async tabId => {
      let tab;
      try { tab = await chrome.tabs.get(tabId); }
      catch (error) {
        if ((await chrome.tabs.query({})).some(candidate => candidate.id === tabId)) throw error;
        return {exists:false, active:false, urlVisible:false};
      }
      return {exists:true, active:tab.active, urlVisible:typeof tab.url === 'string' && tab.url.length > 0};
    },id);
    const activeId = () => worker.evaluate(async () => (await chrome.tabs.query({active:true,lastFocusedWindow:true}))[0]?.id);
    const seen = () => worker.evaluate(() => globalThis.fixtureInvocation);
    const target = context.pages()[0] ?? await context.newPage();
    const other = await context.newPage();
    async function navigate(page, url) {
      const response = await page.goto(url);
      assert.equal(response?.status(),200,'Synthetic page must actually load');
      assert.equal(page.url(),url);
    }
    async function activate(page) {
      await page.bringToFront();
      await page.waitForFunction(() => document.hasFocus() && document.visibilityState === 'visible', undefined, {timeout:6000});
      const id = await activeId();
      assert(Number.isInteger(id),'No demonstrably active synthetic tab');
      return id;
    }
    async function invoke(id) {
      const count = (await seen()).count;
      execFileSync('xdotool',['key','--clearmodifiers','ctrl+shift+y'],{timeout:3000});
      const invocation = await until(seen, x => x.count > count, 'Browser did not dispatch its real extension action shortcut');
      assert.deepEqual(invocation,{count:count+1,tabId:id},'Native action must belong to the selected fixture');
      const authorization = await until(()=>snapshot(id), x=>x.urlVisible, 'Native action did not expose temporary tab URL metadata');
      const popupVisible = () => worker.evaluate(async () => (await chrome.runtime.getContexts({contextTypes:['POPUP']})).length > 0);
      await until(popupVisible, Boolean, 'The browser did not create a real popup');
      execFileSync('xdotool',['key','--clearmodifiers','Escape'],{timeout:3000});
      await until(popupVisible, visible=>!visible, 'The browser did not close the real popup');
      return authorization;
    }
    await navigate(other,origin+'/start');
    const otherId = await activate(other);
    await navigate(target,origin+'/start');
    const ownId = await activate(target);
    assert.notEqual(ownId,otherId);
    const initial = await snapshot(ownId);
    const unrelatedInitial = await snapshot(otherId);
    assert.deepEqual(initial,{exists:true,active:true,urlVisible:false});
    assert.deepEqual(unrelatedInitial,{exists:true,active:false,urlVisible:false});
    const invoked = await invoke(ownId);
    const sameOriginOtherTab = await snapshot(otherId);
    assert.equal(sameOriginOtherTab.urlVisible,false,'One fixture grant must not expose its same-origin neighbor');
    const observationDelayMs = 1500;
    await sleep(observationDelayMs);
    const afterDelay = await snapshot(ownId);
    // One call on a throwaway loopback fixture; never return, log, or persist pixels.
    const postCloseCapture = await worker.evaluate(async ({tabId,expected}) => {
      const [active] = await chrome.tabs.query({active:true,lastFocusedWindow:true});
      if (active?.id !== tabId || active.url !== expected) return {attempted:false,returnedImage:false};
      try {
        const result = await chrome.tabs.captureVisibleTab(active.windowId,{format:'jpeg'});
        return {attempted:true,returnedImage:typeof result === 'string' && result.startsWith('data:image/jpeg;base64,')};
      } catch { return {attempted:true,returnedImage:false}; }
    },{tabId:ownId,expected:origin+'/start'});
    assert.equal(await activate(other),otherId);
    const backgroundedGrantedTab = await snapshot(ownId);
    const foregroundUnrelatedTab = await snapshot(otherId);
    assert.equal(backgroundedGrantedTab.active,false);
    assert.deepEqual(foregroundUnrelatedTab,{exists:true,active:true,urlVisible:false});
    assert.equal(await activate(target),ownId);
    await navigate(target,origin+'/same');
    const sameOriginNavigation = await snapshot(ownId);
    await navigate(target,alternate+'/other');
    const crossOriginNavigation = await snapshot(ownId);
    assert.equal(crossOriginNavigation.urlVisible,false,'Cross-origin navigation must revoke fixture metadata access');
    await navigate(target,origin+'/start');
    const returnedWithoutActivation = await snapshot(ownId);
    assert.equal(returnedWithoutActivation.urlVisible,false,'Returning without invoking cannot restore the grant');
    assert.equal(await activate(target),ownId);
    const reinvoked = await invoke(ownId);
    await target.close();
    const closed = await until(()=>snapshot(ownId), x=>!x.exists, 'Closed fixture tab still resolves');
    await navigate(other,origin+'/after-close');
    const neighborAfterClose = await snapshot(otherId);
    assert.equal(neighborAfterClose.urlVisible,false,'Closing the granted fixture must not transfer access');
    console.log(JSON.stringify({
      mode, result:'PASS', nativeExecuted:true, browserVersion:context.browser()?.version() ?? await worker.evaluate(()=>navigator.userAgent),
      observationDelayMs, initial, unrelatedInitial, invoked, sameOriginOtherTab, afterDelay,
      postCloseCapture, backgroundedGrantedTab, foregroundUnrelatedTab, sameOriginNavigation, crossOriginNavigation,
      returnedWithoutActivation, reinvoked, closed, neighborAfterClose,
      pixelsCaptured:postCloseCapture.returnedImage, pixelsPersisted:false, immutableTargetProven:false,
    }));
  }
} finally {
  try { await context?.close(); }
  finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(scratch,{recursive:true,force:true});
  }
}
