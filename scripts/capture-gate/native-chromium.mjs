import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, cp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createFixture } from '../smoke/windows-fixture-server.mjs';

const { chromium } = await import(new URL('../../.test-tools/node_modules/playwright/index.mjs', import.meta.url).href);
const scratch = await mkdtemp(join(tmpdir(), 'earlier-native-capture-'));
const extension = join(scratch, 'extension');
const profile = join(scratch, 'profile');
const server = createFixture();
const statusSelector = 'section:has(h2) [role="status"]';
let context;
let ws;
let sequence = 0;
const pending = new Map();

async function until(test, label, limit = 8000) {
  const deadline = Date.now() + limit;
  while (Date.now() < deadline) {
    const result = await test();
    if (result) return result;
    await sleep(100);
  }
  throw new Error(label);
}

function cdp(method, params = {}, sessionId) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 5000);
    pending.set(id, message => {
      clearTimeout(timer);
      if (message.error) reject(new Error(method + ': ' + message.error.message));
      else resolve(message.result);
    });
    ws.send(JSON.stringify({id, method, params, ...(sessionId ? {sessionId} : {})}));
  });
}

async function evaluate(session, expression) {
  const r = await cdp('Runtime.evaluate', {expression, returnByValue:true, awaitPromise:true}, session);
  assert(!r.exceptionDetails, 'Native popup JavaScript evaluation failed');
  return r.result.value;
}

async function click(session, expression) {
  const coords = await evaluate(session, `(() => {
    const node = ${expression};
    if (!node || node.disabled) return null;
    const rect = node.getBoundingClientRect();
    return rect.width && rect.height ? {x:rect.x + rect.width / 2,y:rect.y + rect.height / 2} : null;
  })()`);
  assert(coords, 'The expected native popup control was not enabled and visible');
  const position = {...coords,button:'left',clickCount:1};
  await cdp('Input.dispatchMouseEvent', {type:'mousePressed',...position}, session);
  await cdp('Input.dispatchMouseEvent', {type:'mouseReleased',...position}, session);
}

const osKey = key => execFileSync('xdotool', ['key','--clearmodifiers',key], {timeout:3000});
const popupUrl = id => 'chrome-extension://' + id + '/popup.html';
async function openPopup(page, id) {
  await page.bringToFront();
  await page.waitForFunction(() => document.hasFocus(), { timeout: 5000 });
  osKey('ctrl+shift+y');
  const target = await until(async () => {
    const { targetInfos } = await cdp('Target.getTargets');
    return targetInfos.find(t => t.url === popupUrl(id));
  }, 'Chrome action did not expose the native popup target; popup.html was not opened programmatically.');
  const {sessionId} = await cdp('Target.attachToTarget', {targetId:target.targetId, flatten:true});
  await until(() => evaluate(sessionId, "document.querySelector('.manual-save input[type=checkbox]') !== null || document.querySelector('section input[type=checkbox]') !== null"), 'Real action popup did not mount.');
  return sessionId;
}

const checkbox = "document.querySelector('.manual-save input[type=checkbox], section input[type=checkbox]')";
const save = "Array.from(document.querySelectorAll('button')).find(x => x.textContent === 'Save current tab')";
async function attempt(page, id, url) {
  await page.goto(url, {waitUntil:'load'});
  const popup = await openPopup(page, id);
  const snapshot = await evaluate(popup, `(async () => {
    const describe = w => ({id:w.id,focused:w.focused,type:w.type,incognito:w.incognito,state:w.state});
    const current = await chrome.windows.getCurrent();
    const lastNormal = await chrome.windows.getLastFocused({windowTypes:['normal']});
    const tabs = await chrome.tabs.query({active:true,windowId:lastNormal.id});
    return {current:describe(current),lastNormal:describe(lastNormal), nativePopup:chrome.extension.getViews({type:'popup'}).includes(window), documentHasFocus:document.hasFocus(), documentVisible:document.visibilityState === 'visible', tabs:tabs.map(t => ({
      id:t.id,windowId:t.windowId,active:t.active,incognito:t.incognito,status:t.status,
      hasURL:typeof t.url === 'string',expectedFixture:t.url === ${JSON.stringify(url)},
    }))};
  })()`);
  console.log(JSON.stringify({syntheticBrowserState:snapshot}));
  await click(popup, checkbox);
  await click(popup, save);
  const s = await until(() => evaluate(popup, `Array.from(document.querySelectorAll(${JSON.stringify(statusSelector)})).find(x => x.closest('section').querySelector('input[type=checkbox]'))?.textContent?.trim()`), 'Trusted click did not produce a capture status.');
  osKey('Escape');
  await until(async () => {
    const {targetInfos} = await cdp('Target.getTargets');
    return !targetInfos.some(t => t.url === popupUrl(id));
  }, 'Native popup did not close; refusing to reuse its capture context.');
  return s;
}

try {
  const built = fileURLToPath(new URL('../../apps/extension/.output/chrome-mv3/', import.meta.url));
  await cp(built, extension, {recursive:true});
  const manifestPath = join(extension, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath,'utf8'));
  assert.deepEqual(manifest.host_permissions ?? [], [], 'No blanket host access allowed in native capture test');
  assert(manifest.permissions?.includes('activeTab'), 'Packaged activeTab permission missing');
  // Change only the disposable copy's shortcut binding. No new permission, API mock or popup navigation.
  manifest.commands = {...manifest.commands,_execute_action:{suggested_key:{default:'Ctrl+Shift+Y'}}};
  await writeFile(manifestPath, JSON.stringify(manifest));
  await new Promise((resolve,reject) => { server.once('error',reject); server.listen(0,'127.0.0.1',resolve); });
  const simpleUrl = 'http://127.0.0.1:' + server.address().port;
  context = await chromium.launchPersistentContext(profile, {
    headless:false,
    channel:'chromium',
    args:['--remote-debugging-port=0','--disable-extensions-except=' + extension,'--load-extension=' + extension],
  });
  const address = await until(async () => {
    try {
      const [port, path] = (await readFile(join(profile,'DevToolsActivePort'),'utf8')).trim().split('\n');
      return path && 'ws://127.0.0.1:' + port + path;
    } catch { return null; }
  }, 'Headed Playwright Chromium did not publish its native-target debugging port.');
  ws = new WebSocket(address);
  await new Promise((resolve,reject) => {
    ws.addEventListener('open',resolve,{once:true});
    ws.addEventListener('error',reject,{once:true});
  });
  ws.addEventListener('message', ({data}) => {
    const message = JSON.parse(data);
    if (!pending.has(message.id)) return;
    const callback = pending.get(message.id);
    pending.delete(message.id);
    callback(message);
  });

  const worker = context.serviceWorkers().find(w => w.url().startsWith('chrome-extension://')) ??
    await context.waitForEvent('serviceworker', {predicate:w => w.url().startsWith('chrome-extension://'),timeout:12000});
  const id = new URL(worker.url()).hostname;
  const setup = context.pages().find(p => p.url().endsWith('/welcome.html')) ?? await context.newPage();
  await setup.goto('chrome-extension://' + id + '/welcome.html');
  await setup.getByRole('button',{name:'Next',exact:true}).click();
  await setup.getByRole('button',{name:'Skip import'}).click();
  await setup.getByRole('button',{name:'Next',exact:true}).click();
  await setup.getByRole('button',{name:'Start Visual Timeline'}).click();
  await setup.getByRole('heading',{name:'Your timeline'}).waitFor();
  await setup.getByRole('link',{name:'Open full overview'}).click();
  await setup.getByText('No saved moments yet.').waitFor();
  const page = await context.newPage();
  const accepted = await attempt(page,id,simpleUrl + '/article');
  assert.equal(accepted,'Screenshot saved in this browser.','Unexpected real toolbar result on the allowed synthetic article');
  // A refused focus precondition is not proof of the sensitive-page policy.
  // Give the Linux window manager one fresh native popup if startup focus was late.
  // Both attempts remain fail-closed; a saved image or any other result fails immediately.
  const login = await context.newPage();
  const noTab = 'No eligible tab was found. Keep a normal web page focused and reopen Earlier from the toolbar.';
  let refused = await attempt(login,id,simpleUrl + '/login');
  if (refused === noTab) {
    console.log('Native popup focus precondition failed once on login; retrying with a fresh action popup.');
    refused = await attempt(login,id,simpleUrl + '/login');
  }
  assert.equal(refused,'Screenshot was not saved. Reopen on a permitted tab and try again.',
    'Synthetic login must reach policy denial, not merely fail the focus precondition');
  await sleep(1800);
  await setup.reload();
  await setup.locator('button.card').first().click();
  await setup.getByRole('button',{name:'Delete selected screenshot'}).waitFor();
  const count = await setup.evaluate(() => new Promise((resolve,reject) => {
    const request = indexedDB.open('earlier-vault-v1');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const rows = db.transaction('frames').objectStore('frames').count();
      rows.onsuccess = () => { db.close(); resolve(rows.result); };
      rows.onerror = () => { db.close(); reject(rows.error); };
    };
  }));
  assert.equal(count,1,'One toolbar save; no automatic or restricted-page capture');
  console.log(JSON.stringify({nativeChromeAction:'keyboard-shortcut',playwright:true,durableRows:count,sensitiveDenied:true,physicalWindows:false}));
} finally {
  ws?.close();
  await context?.close().catch(() => {});
  if (server.listening) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  await rm(scratch,{recursive:true,force:true,maxRetries:2});
}
