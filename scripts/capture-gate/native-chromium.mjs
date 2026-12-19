import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, cp, readFile, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { launchOfficialChrome, launchOfficialEdge } from '../smoke/official-edge.mjs';
import { createFixture } from '../smoke/windows-fixture-server.mjs';

const { chromium } = await import(new URL('../../.test-tools/node_modules/playwright/index.mjs', import.meta.url).href);
const scratch = await mkdtemp(join(tmpdir(), 'earlier-native-capture-'));
const extension = join(scratch, 'extension');
const profile = join(scratch, 'profile');
const server = createFixture();
const alternate = createFixture();
const statusSelector = '.manual-save [role="status"]';
const officialEdge = process.env.EARLIER_NATIVE_SIGNED_EDGE === '1';
const officialChrome = process.env.EARLIER_NATIVE_SIGNED_CHROME === '1';
assert(!(officialEdge && officialChrome),'Select exactly one signed browser');
const signedWindows = officialEdge || officialChrome;
const engine = officialEdge ? 'signed-microsoft-edge' : officialChrome ? 'signed-google-chrome' : 'playwright-chromium';
assert(!signedWindows || process.platform === 'win32','Signed Edge gate needs Windows');
let edge;
let signedDisplay;
const denialOnly = process.env.EARLIER_NATIVE_DENIAL_ONLY === '1';
const visuals = denialOnly ? undefined : process.env.EARLIER_VISUAL_DIR;
const dpr = Number(process.env.EARLIER_NATIVE_DPR ?? '1');
const dprOnly = process.env.EARLIER_NATIVE_DPR_ONLY === '1';
const windowsReel = process.env.EARLIER_WINDOWS_WEBM === '1';
assert(!windowsReel || (signedWindows && !denialOnly && !dprOnly), 'Windows reel coverage requires an isolated positive signed-browser run');
assert(!(dprOnly && denialOnly),'DPR screenshot checks require the positive fixture');
assert([1, 2].includes(dpr), 'Native test DPR must be 1 or 2');
const theme = process.env.EARLIER_VISUAL_THEME === 'dark' ? 'dark' : 'light';
if (visuals) await mkdir(visuals, {recursive:true});
// Read the compositor itself. Chrome can refuse CDP screenshot requests for
// chrome-extension pages and browser-owned action targets under Xvfb.
function desktopShot(name) {
  const path = join(visuals,name + '.png');
  execFileSync('import',['-window','root',path],{timeout:6000});
  return path;
}
async function shot(page, name) {
  if (!visuals) return;
  await page.bringToFront();
  await page.waitForFunction(() => document.hasFocus() && document.visibilityState === 'visible');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches),theme === 'dark');
  // A focused DOM and completed rAF can precede the first X11 compositor
  // paint. Wait for actual non-blank product pixels, retrying screenshots
  // only. Never repeat a save or relax the artifact validator.
  await until(() => {
    const path = desktopShot(name);
    const spread = Number(execFileSync('convert', [path, '-crop', '992x740+224+160',
      '+repage', '-filter', 'Box', '-resize', '192x144!', '-colorspace', 'Gray', '-format', '%[fx:standard_deviation*255]', 'info:'],
    {timeout:6000, encoding:'utf8'}));
    return Number.isFinite(spread) && spread >= 3;
  }, 'X11 did not paint product pixels for ' + name, 6000);
}
async function popupShot(popup,name) {
  if (!visuals) return;
  await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]},popup);
  assert.equal(await evaluate(popup,'matchMedia("(prefers-color-scheme: dark)").matches'),theme === 'dark');
  await evaluate(popup,'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
  // The native OS popup fades in separately from CSS and Svelte painting.
  await sleep(250);
  assert.equal(await evaluate(popup,'document.hasFocus() && document.visibilityState === "visible"'),true);
  assert.equal(await evaluate(popup,'document.body.getBoundingClientRect().width'),360,'Native action width must stay at 360 CSS px');
  desktopShot(name);
}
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

async function pressNativeSave(session, expression) {
  const focused = await evaluate(session, `(() => {
    const node = ${expression};
    if (!node || node.disabled || !node.getClientRects().length || !document.hasFocus()) return false;
    node.focus();
    return document.activeElement === node && document.hasFocus();
  })()`);
  assert.equal(focused,true,'The native popup Save button must own focus before keyboard input');
  if (signedWindows) {
    const popupDisplay = await evaluate(session, `({dpr:devicePixelRatio,dark:matchMedia('(prefers-color-scheme: dark)').matches})`);
    assert(Number.isFinite(popupDisplay?.dpr) && popupDisplay.dpr > 0 && typeof popupDisplay.dark === 'boolean',
      'Signed native popup display media could not be read');
    const host = JSON.parse(osKey('space').toString('utf8').trim());
    assert(Number.isInteger(host.windowDpi) && host.windowDpi >= 48 && host.windowDpi <= 768);
    assert([null,'light','dark'].includes(host.windowsAppTheme));
    signedDisplay = {...signedDisplay,...host,popupDpr:popupDisplay.dpr,popupTheme:popupDisplay.dark?'dark':'light'};
  } else {
    osKey('space');
  }
}

const osKey = key => {
  if (!signedWindows) return execFileSync('xdotool', ['key','--clearmodifiers',key], {timeout:3000});
  assert(edge?.executablePath,'Signed Edge path unavailable');
  const action = {'ctrl+shift+y':'open',space:'save',Escape:'close'}[key];
  assert(action,'Unexpected Windows fixture key');
  return execFileSync('pwsh.exe',['-STA','-NoProfile','-File',
    fileURLToPath(new URL('./windows-edge-key.ps1',import.meta.url)),
    '-Action',action,'-ExpectedBinary',edge.executablePath],{timeout:15000,windowsHide:true});
};
const popupUrl = id => 'chrome-extension://' + id + '/popup.html';
async function popupTargets(id) {
  return (await cdp('Target.getTargets')).targetInfos.filter(t => t.url === popupUrl(id));
}
async function openPopup(page, id) {
  for (let opening = 0; opening < 3; opening++) {
    await page.bringToFront();
    await page.waitForFunction(() => document.hasFocus(), { timeout: 5000 });
    osKey('ctrl+shift+y');
    const target = await until(async () => (await popupTargets(id))[0],
      'Chrome action did not expose the native popup target; popup.html was not opened programmatically.');
    const {sessionId} = await cdp('Target.attachToTarget', {targetId:target.targetId, flatten:true});
    await until(() => evaluate(sessionId, "document.querySelector('.manual-save button') !== null"),
      'Real action popup did not mount.');
    try {
      await until(() => evaluate(sessionId, "document.hasFocus() && document.visibilityState === 'visible'"),
        'The test display did not hand OS focus to the native popup.', 650);
      return sessionId;
    } catch (error) {
      if (error.message !== 'The test display did not hand OS focus to the native popup.' || opening === 2) throw error;
      // A retry is permitted only before the first trusted Save click. Do
      // not emulate focus, replay a denied Save, or accept a focus failure
      // as proof that login policy ran. Every actual Save runs only once.
      console.log('Native test display did not focus the action before any Save. Reopening the real toolbar action.');
      osKey('Escape');
      // An unfocused X11 popup may not receive the Escape. Move focus to the
      // already-attested fixture tab and require the old native target to die
      // before sending another OS shortcut. Never retry after a Save click.
      if (!signedWindows && (await popupTargets(id)).length) {
        await page.bringToFront();
        const changed = await page.evaluate(() => document.hasFocus());
        if (changed && (await popupTargets(id)).length) {
          const position = await page.evaluate(() => ({x: Math.floor(innerWidth / 2), y: Math.floor(innerHeight / 2)}));
          await page.mouse.click(position.x,position.y);
        }
      }
      await until(async () => !(await popupTargets(id)).length,'Unfocused popup did not close.');
    }
  }
  throw new Error('No focused native popup.');
}

const save = "document.querySelector('.manual-save button')";
async function attempt(page, id, url, options = {}) {
  const response = await page.goto(url, {waitUntil:'load'});
  assert.equal(response?.status(),200,'Fixture must be a real successful navigation');
  if (options.article) {
    await page.evaluate(() => history.replaceState(null,'','/article?tab=1#section-2'));
    assert.equal(page.url(),url + '?tab=1#section-2');
  }
  if (signedWindows) {
    const display = await page.evaluate(() => ({
      dpr:window.devicePixelRatio,dark:matchMedia('(prefers-color-scheme: dark)').matches,
    }));
    assert(Number.isFinite(display.dpr) && display.dpr > 0,'Signed Windows fixture DPR unavailable');
    signedDisplay = {fixtureDpr:display.dpr,fixtureTheme:display.dark?'dark':'light',
      dpiSource:'GetDpiForWindow/hosted-single-window',themeSource:'actual-unemulated-target-media'};
  } else {
    assert.equal(await page.evaluate(() => window.devicePixelRatio), dpr, 'Fixture must actually render at the requested DPR');
  }
  const popup = await openPopup(page, id);
  if (url.endsWith('/login')) {
    try {
      await until(() => evaluate(popup, 'document.querySelector("#popup-status")?.dataset.mode === "restricted"'),
        'Login must show protected status before clicking Save.');
    } catch (error) {
      const mode = await evaluate(popup,'document.querySelector("#popup-status")?.dataset.mode ?? "missing"');
      const focus = await evaluate(popup,'document.hasFocus() && document.visibilityState === "visible"');
      console.error(JSON.stringify({scenario:'policy-denial-preflight',engine,
        mode:['ready','unavailable','paused','excluded','restricted','missing'].includes(mode)?mode:'unknown',popupVisibleFocused:focus===true}));
      throw error;
    }
  }
  if (options.article) {
    await popupShot(popup,'01-popup-ready');
    const fixtureBackgroundId = await evaluate(popup, '(async () => (await chrome.tabs.create({active:false,url:"about:blank"})).id)()');
    assert(Number.isInteger(fixtureBackgroundId));
    await evaluate(popup, `(() => {
      self.earlierBackgroundObserved = false;
      const watch = (id, info) => {
        if (id === ${fixtureBackgroundId} && info.status === 'loading') {
          self.earlierBackgroundObserved = true;
          chrome.tabs.onUpdated.removeListener(watch);
        }
      };
      chrome.tabs.onUpdated.addListener(watch);
    })()`);
    // No native capture API is intercepted. Initiate a real navigation in a
    // separate inactive tab alongside the trusted click in the action popup.
    await Promise.all([
      pressNativeSave(popup,save),
      evaluate(popup,`chrome.tabs.update(${fixtureBackgroundId},{url:${JSON.stringify(options.background)}}).then(() => true)`),
    ]);
    await until(() => evaluate(popup,'self.earlierBackgroundObserved === true'),'No real background navigation observed');
  } else {
    await pressNativeSave(popup,save);
  }
  const s = await until(() => evaluate(popup, `(() => {
    const value = document.querySelector(${JSON.stringify(statusSelector)})?.textContent?.trim();
    return value && value !== 'Checking the visible tab…' ? value : '';
  })()`), 'Trusted click did not produce a final capture status.');
  if (options.article && s === 'Screenshot saved in this browser.') {
    await until(() => evaluate(popup, "document.querySelector('.manual-save canvas:not([hidden])') !== null"),'Real local preview never appeared');
    await popupShot(popup,'02-popup-saved');
  }
  osKey('Escape');
  await until(async () => {
    const {targetInfos} = await cdp('Target.getTargets');
    return !targetInfos.some(t => t.url === popupUrl(id));
  }, 'Native popup did not close; refusing to reuse its capture context.');
  return s;
}

async function decodeLocalReel(context, bytes) {
  const decode = await context.newPage();
  try {
    // No external player, codec shim, media server, permission or permanent file.
    // The blank tab creates an ephemeral object URL from the real download.
    // The locked-down fixture page does not permit media-src blob:.
    assert.equal(decode.url(),'about:blank');
    await decode.bringToFront();
    return await decode.evaluate(async base64 => {
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.width = 320;
      video.height = 180;
      document.body.append(video);
      const blob = new Blob([Uint8Array.from(atob(base64), ch => ch.charCodeAt(0))],{type:'video/webm'});
      const url = URL.createObjectURL(blob);
      let timer;
      let callback;
      const probe = document.createElement('canvas');
      probe.width=32;
      probe.height=24;
      const ctx=probe.getContext('2d',{willReadFrequently:true});
      if (!ctx || typeof video.requestVideoFrameCallback !== 'function') throw new Error('Signed browser has no inspectable video presentation API');
      try {
        return await new Promise((resolve,reject) => {
          let first = null;
          let previousTime = -1;
          let uniqueTimes = 0;
          let visualDelta = false;
          timer=setTimeout(() => reject(new Error('Timed out waiting for decoded WebM playback')),12000);
          video.onerror=()=>reject(new Error('Signed browser rejected the exported WebM'));
          video.onended=()=> {
            if (uniqueTimes < 2 || !visualDelta || !video.videoWidth || !video.videoHeight) {
              reject(new Error('Exported WebM did not present two visually distinct frames at different times'));
              return;
            }
            resolve({decodedWidth:video.videoWidth,decodedHeight:video.videoHeight,presentedMultipleFrames:true,distinctFixtureFrames:true});
          };
          const onFrame = (_now,info) => {
            if (info.mediaTime > previousTime) {
              previousTime = info.mediaTime;
              uniqueTimes++;
              ctx.drawImage(video,0,0,32,24);
              const pixels=ctx.getImageData(0,0,32,24).data;
              if (first === null) first=pixels;
              else {
                let diff=0;
                for (let i=0;i<pixels.length;i+=4) for(let c=0;c<3;c++) diff+=Math.abs(first[i+c]-pixels[i+c]);
                visualDelta ||= diff / (32*24*3) >= 2;
              }
            }
            callback=video.requestVideoFrameCallback(onFrame);
          };
          callback=video.requestVideoFrameCallback(onFrame);
          video.src=url;
          video.play().catch(()=>reject(new Error('Signed browser could not play the exported WebM')));
        });
      } finally {
        clearTimeout(timer);
        if (callback !== undefined) video.cancelVideoFrameCallback(callback);
        video.pause(); video.removeAttribute('src'); video.load(); video.remove();
        URL.revokeObjectURL(url);
      }
    },bytes.toString('base64'));
  } finally { await decode.close(); }
}

try {
  const built = fileURLToPath(new URL('../../apps/extension/.output/' + (officialEdge ? 'edge-mv3/' : 'chrome-mv3/'), import.meta.url));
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
  await new Promise((resolve,reject) => { alternate.once('error',reject); alternate.listen(0,'127.0.0.1',resolve); });
  const secondUrl = 'http://127.0.0.1:' + alternate.address().port;
  if (signedWindows) {
    const launcher = officialEdge ? launchOfficialEdge : launchOfficialChrome;
    edge = await launcher(chromium,profile,extension,{native:true});
    assert(!edge.blocked,edge.blocked);
  }
  context = edge?.context ?? await chromium.launchPersistentContext(profile, {
    headless:false,
    colorScheme:theme,
    viewport:null,
    channel:'chromium',
    args:[...(theme === 'dark' ? ['--force-dark-mode'] : []),'--start-maximized','--force-device-scale-factor=' + dpr,'--remote-debugging-port=0','--disable-extensions-except=' + extension,'--load-extension=' + extension],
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
  const id = edge ? new URL(edge.origin).hostname : new URL(worker.url()).hostname;
  if (edge) assert.equal(new URL(worker.url()).hostname,id,'Edge worker and signed installed ID must match');
  const setup = context.pages().find(p => p.url().endsWith('/welcome.html')) ?? await context.newPage();
  await setup.goto('chrome-extension://' + id + '/welcome.html');
  await setup.getByRole('heading',{name:'Find the moment you remember.'}).waitFor();
  if (visuals) {
    await setup.getByRole('img',{name:/Illustrated sample timeline frame/}).evaluate(async element => {
      const css = getComputedStyle(element).backgroundImage;
      const match = /^url\(["']?(.*?)["']?\)$/.exec(css);
      const url = match && new URL(match[1], location.href);
      if (!url || url.protocol !== location.protocol || url.host !== location.host) {
        throw new Error('Sample art must be packaged locally');
      }
      const sample = new Image();
      sample.src = url.href;
      await sample.decode();
    });
  }
  await shot(setup,'03-welcome-preview');
  const next = setup.getByRole('button',{name:'Next',exact:true});
  await next.focus();
  await next.press('Enter');
  await shot(setup,'04-welcome-history');
  await setup.getByRole('button',{name:'Skip import'}).click();
  await shot(setup,'05-welcome-privacy');
  await setup.getByRole('button',{name:'Next',exact:true}).click();
  await shot(setup,'06-welcome-launch');
  await setup.getByRole('button',{name:'Start Visual Timeline'}).click();
  await setup.getByRole('heading',{name:'Your timeline'}).waitFor();
  await setup.getByRole('link',{name:'Open full overview'}).click();
  await setup.getByText('No saved moments yet.').waitFor();
  const page = await context.newPage();
  if (denialOnly) {
    // A clean browser keeps the negative policy control independent of any
    // window-manager focus left behind by the positive action. This still
    // uses the actual native popup and one trusted Save click.
    const refused = await attempt(page,id,simpleUrl + '/login');
    assert.equal(refused,'Screenshot was not saved. Reopen on a permitted tab and try again.',
      'Login must reach policy denial, not merely fail focus');
  } else {
    const accepted = await attempt(page,id,simpleUrl + '/article',{article:true,background:simpleUrl + '/diagram'});
    assert.equal(accepted,'Screenshot saved in this browser.','Unexpected real toolbar result on allowed article');
  }
  await sleep(1800);
  await setup.reload();
  if (denialOnly) {
    await setup.getByText('No saved moments yet.').waitFor();
  } else {
    await setup.locator('button.card').first().click();
    await setup.getByRole('button',{name:'Delete selected screenshot'}).waitFor();
    const current = setup.getByRole('group',{name:'Day ribbon'}).locator('button[aria-current="true"]');
    await current.waitFor();
    assert.equal(await current.count(),1,'Exactly one ribbon segment must be marked current');
    await shot(setup,'07-overview');
    await setup.locator('details.storage summary').click();
    await shot(setup,'08-storage');
  }
  let windowsReelProof;
  if (windowsReel) {
    await sleep(1800);
    const repeated = await attempt(page,id,simpleUrl + '/diagram');
    assert.equal(repeated,'Screenshot saved in this browser.','Second trusted Windows toolbar save must persist');
    await setup.bringToFront();
    await setup.reload();
    const card = setup.locator('button.card').filter({hasText:'2 moments'});
    await card.waitFor();
    assert.equal(await setup.locator('button.card').count(),1,'Two synthetic saves must share one segment');
    await card.click();
    const seek = setup.getByRole('slider',{name:'Moment'});
    assert.equal(await seek.inputValue(),'0','Playback must begin on the first moment');
    await setup.getByRole('button',{name:'Play saved moments'}).click();
    await until(async () => await seek.inputValue() === '1','Two real Windows screenshots did not play through');
    const download = setup.waitForEvent('download',{timeout:20000});
    await setup.getByRole('button',{name:'Export segment reel (.webm)'}).click();
    const reel = await download;
    assert.equal(reel.suggestedFilename(),'earlier-segment.webm');
    const file = await readFile(await reel.path());
    assert(file.length > 20 && file.length <= 16*1024*1024 && file.readUInt32BE(0) === 0x1a45dfa3,
      'Real Windows captures must export a bounded nonempty WebM container');
    windowsReelProof = {uiPlaybackReachedSecondMoment:true,localWebmDownload:true,
      webmByteLength:file.length,...await decodeLocalReel(context,file)};
  }
  if (!denialOnly && !dprOnly && !signedWindows) {
    // Keep the original single-save screenshots stable; subsequent actions still
    // use the real toolbar and an isolated loopback-only fixture.
    await sleep(1600); // Chromium and the extension both rate-limit captures.
    const repeat = await attempt(page, id, simpleUrl + '/diagram');
    assert.equal(repeat,'Screenshot saved in this browser.','Second trusted save must persist');

    const firstWindow = await setup.evaluate(async () => (await chrome.windows.getCurrent()).id);
    assert(Number.isInteger(firstWindow),'Missing first fixture browser window');
    const newPagePromise = context.waitForEvent('page');
    const secondWindow = await setup.evaluate(async () => (await chrome.windows.create({url:'about:blank',focused:true})).id);
    const secondPage = await newPagePromise;
    assert(Number.isInteger(secondWindow) && firstWindow !== secondWindow,'Fixture must use a second real browser window');
    await sleep(1600);
    const separate = await attempt(secondPage, id, secondUrl + '/article');
    assert.equal(separate,'Screenshot saved in this browser.','Trusted Save in another Chromium window must persist');

    // Only the local extension page is reloaded after switching the browser
    // context offline. No fixture navigation or real website is attempted.
    await context.setOffline(true);
    await setup.emulateMedia({colorScheme:theme,reducedMotion:'reduce'});
    await setup.reload();
    assert.equal(await setup.evaluate(() => navigator.onLine),false);
    assert.equal(await setup.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches),true);
    await setup.locator('button.card').nth(1).waitFor();
    assert.equal(await setup.locator('button.card').count(),2,'Two origins must remain separate; first two saves must share a reel');
    const card = setup.locator('button.card').filter({hasText:'2 moments'});
    await card.focus();
    assert.equal(await card.evaluate(node => document.activeElement === node),true);
    await card.press('Enter');
    await setup.getByRole('button',{name:'Play saved moments'}).click();
    const seek = setup.getByRole('slider',{name:'Moment'});
    await until(async () => await seek.inputValue() === '1','Two real saved screenshots did not play through');
    await setup.getByRole('button',{name:'Split at selected moment'}).click();
    await setup.getByText('Split the overview segment.').waitFor();
    await setup.getByRole('region',{name:'Segment details'}).press('ArrowLeft');
    await setup.locator('button.card').filter({hasText:'1 moment'}).first().press('Enter');
    await setup.getByRole('button',{name:'Merge with next'}).click();
    await setup.getByText('Merged the overview segments.').waitFor();
    const download = setup.waitForEvent('download',{timeout:20_000});
    await setup.getByRole('button',{name:'Export segment reel (.webm)'}).click();
    const reel = await download;
    assert.equal(reel.suggestedFilename(),'earlier-segment.webm');
    const file = await readFile(await reel.path());
    assert(file.length > 20 && file.readUInt32BE(0) === 0x1a45dfa3,'Real captures must export a nonempty WebM container');
  }
  const saved = await setup.evaluate(() => new Promise((resolve,reject) => {
    const request = indexedDB.open('earlier-vault-v1');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const rows = db.transaction('frames').objectStore('frames').getAll();
      rows.onsuccess = () => { db.close(); resolve(rows.result); };
      rows.onerror = () => { db.close(); reject(rows.error); };
    };
  }));
  async function report(result) {
    const dir = process.env.EARLIER_SIGNED_RECEIPT_DIRECTORY ?? process.env.EARLIER_EDGE_RECEIPT_DIRECTORY;
    if (signedWindows && dir) {
      const testedSha = process.env.EARLIER_EXPECTED_SHA;
      assert(/^[0-9a-f]{40}$/.test(testedSha ?? ''),'Signed Edge receipts must name the exact checked-out SHA');
      await mkdir(dir,{recursive:true});
      await writeFile(join(dir,result.scenario + '.json'),JSON.stringify({...result,testedSha},null,2) + '\n',{flag:'wx'});
    }
    console.log(JSON.stringify(result));
  }
  if (denialOnly) {
    assert.equal(saved.length,0,'A genuine trusted Login action must persist zero rows');
    await report({nativeChromeAction:'keyboard-shortcut',playwright:true,theme:signedDisplay?.fixtureTheme??theme,engine,version:edge?.version,hostedWindows:signedWindows,nativeInput:'OS-keyboard',scenario:'policy-denial',durableRows:saved.length,sensitiveDenied:true,fixtureDpr:signedDisplay?.fixtureDpr??dpr,hostedDisplay:signedDisplay,physicalWindows:false});
  } else if (windowsReel) {
    assert.equal(saved.length,2,'Only two explicit trusted Windows toolbar saves may persist');
    assert.equal(new Set(saved.map(row=>row.id)).size,2,'Windows fixture moments must be distinct');
    assert.equal(new Set(saved.map(row=>row.segment)).size,1,'Reel must match the one saved synthetic segment');
    assert(saved.every(row=>row.url===simpleUrl+'/'&&row.bytes>0),'Only the synthetic origin and encoded pixels may persist');
    await report({engine,version:edge.version,hostedWindows:true,nativeInput:'OS-keyboard',scenario:'webm-playback-export',
      durableRows:saved.length,originOnly:true,physicalWindows:false,nativeSaveAs:false,...windowsReelProof});
  } else if (signedWindows) {
    assert.equal(saved.length,1,'Exactly one real Windows Edge action must persist');
    assert.equal(saved[0].url,simpleUrl+'/','Only the fixture origin may persist');
    assert(saved[0].bytes > 0,'Saved Edge fixture frame must have pixels');
    await report({engine,version:edge.version,hostedWindows:true,nativeInput:'OS-keyboard',scenario:'query-anchor-save',durableRows:saved.length,localPopupThumbnail:true,originOnly:true,hostedDisplay:signedDisplay,physicalWindows:false});
  } else if (dprOnly) {
    assert.equal(dpr,2,'This lane must render the fixture at exactly 2×');
    assert.equal(saved.length,1,'One real action must write exactly one frame');
    const row = saved[0];
    assert.equal(row.url,simpleUrl+'/');
    const dims = await setup.evaluate(async filename => {
      const root = await navigator.storage.getDirectory();
      const vault = await root.getDirectoryHandle('earlier-vault-v1');
      const blob = await (await vault.getFileHandle(filename)).getFile();
      const image = await createImageBitmap(blob);
      try { return [image.width,image.height]; } finally { image.close(); }
    },row.file);
    assert(dims.every(n => n >= 16 && n % 16 === 0),'Decoded OPFS screenshot must be 16-pixel aligned');
    console.log(JSON.stringify({scenario:'native-dpr-positive',requestedAndObservedDpr:dpr,decodedWidth:dims[0],decodedHeight:dims[1],durableRows:saved.length,physicalWindows:false}));
  } else {
    assert.equal(saved.length,3,'Three trusted actions and no automatic or background-tab capture');
    assert.equal(new Set(saved.map(row => row.id)).size,3,'Saves must create distinct durable frame IDs');
    assert.equal(new Set(saved.filter(row => row.url === simpleUrl + '/').map(row => row.segment)).size,1);
    assert.equal(saved.filter(row => row.url === secondUrl + '/').length,1);
    for (const row of saved) {
      assert([simpleUrl+'/',secondUrl+'/'].includes(row.url), 'Only fixture origins are persisted');
      assert(row.bytes > 0,'Each committed save must have image bytes');
    }
    console.log(JSON.stringify({nativeChromeAction:'keyboard-shortcut',playwright:true,theme,scenario:'save-and-visuals',fixtureDpr:dpr,realWindows:2,keyboardOfflineOverview:true,reducedMotionQueryVerified:true,durableRows:saved.length,queryAndAnchorAccepted:true,realBackgroundNavigationObserved:true,storedOriginOnly:true,realSavePlaybackSplitMergeWebm:true,physicalWindows:false}));
  }
} finally {
  ws?.close();
  await context?.close().catch(() => {});
  if (alternate.listening) { alternate.closeAllConnections(); await new Promise(resolve => alternate.close(resolve)); }
  if (server.listening) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  await rm(scratch,{recursive:true,force:true,maxRetries:2});
}
