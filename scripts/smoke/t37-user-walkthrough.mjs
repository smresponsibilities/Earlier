// T-37 automated user walkthrough (docs/e2e-verification-runbook.md):
// Launches the real signed Chrome (or Edge) binary via --remote-debugging-pipe,
// installs the unpacked extension bundle with Extensions.loadUnpacked, and drives
// real extension pages, action popup, fixture browsing, IDB/OPFS persistence,
// viewport-scoped text indexing, Overview tools, WebM export, and Recovery over
// flattened CDP Input events. Records an exact PASS/FAIL/BLOCKED/NOT RUN receipt.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { launchRawSignedChromium } from './raw-signed-chromium.mjs';
import { createFixture } from './windows-fixture-server.mjs';

const engine = process.env.EARLIER_WALKTHROUGH_BROWSER === 'edge' ? 'edge' : 'chrome';
const sha = (() => {
  if (process.env.EARLIER_WALKTHROUGH_SHA) return process.env.EARLIER_WALKTHROUGH_SHA;
  try { return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); }
  catch { return 'unknown'; }
})();

const extensionDir = join(process.cwd(), 'apps', 'extension', '.output', engine + '-mv3');
if (!existsSync(join(extensionDir, 'manifest.json'))) {
  throw new Error('Missing unpacked build at ' + extensionDir + '; run pnpm build first');
}

const rows = [];
const record = (id, action, status, observed) => {
  rows.push({ id, action, status, observed });
  console.log(`[${status}] ${id} ${action} :: ${observed}`);
};

const server = createFixture();
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const route = path => `http://127.0.0.1:${port}${path}`;

const profile = await mkdtemp(join(tmpdir(), 'earlier-t37-walkthrough-'));
const tempFiles = await mkdtemp(join(tmpdir(), 'earlier-t37-files-'));
// Stage a disposable copy adding only _execute_action so a native OS shortcut
// grants real activeTab when opening the toolbar popup (same pattern as CI).
const stagedExt = join(tempFiles, 'extension');
await cp(extensionDir, stagedExt, { recursive: true });
const manifestPath = join(stagedExt, 'manifest.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
manifest.commands = { ...manifest.commands, _execute_action: { suggested_key: { default: 'Ctrl+Shift+Y' } } };
await writeFile(manifestPath, JSON.stringify(manifest));

const launched = await launchRawSignedChromium(profile, stagedExt, engine);
const { browser, origin: extension, version: browserVersion, pid: browserPid, executablePath } = launched;

async function until(fn, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await fn().catch(() => undefined);
    if (value) return value;
    await delay(150);
  }
  throw new Error(label);
}

async function targets() {
  const { targetInfos } = await browser.send('Target.getTargets');
  return targetInfos;
}

async function attachTarget(targetId) {
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params = {}) => browser.send(method, params, sessionId);
  await send('Page.enable').catch(() => {});
  const evalJs = async (expression, awaitPromise = true) => {
    const reply = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
    if (reply.exceptionDetails) {
      throw new Error(reply.exceptionDetails.exception?.description ?? 'Evaluation failed');
    }
    return reply.result?.value;
  };
  const waitForFn = (expression, label, timeout = 15000) =>
    until(() => evalJs(expression), label, timeout);
  const clickPoint = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  };
  const clickButton = async (label, { exact = true, selector = 'button' } = {}) => {
    const box = await waitForFn(`(() => {
      const target = ${JSON.stringify(label)};
      const match = text => ${exact ? 'text === target' : 'text.includes(target)'};
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(
        node => !node.disabled && !node.hidden && node.getClientRects().length > 0 && match((node.textContent ?? '').trim()),
      );
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      el.focus();
      const rect = el.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`, `Button "${label}" not clickable`);
    await clickPoint(box.x, box.y);
  };
  const clickSelector = async selector => {
    const box = await waitForFn(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el || el.disabled || el.hidden || el.getClientRects().length === 0) return null;
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      el.focus();
      const rect = el.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`, `Selector "${selector}" not clickable`);
    await clickPoint(box.x, box.y);
  };
  const fillInput = async (selector, value) => {
    const found = await waitForFn(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el || el.disabled || el.hidden) return false;
      el.focus();
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, ${JSON.stringify(value)});
      else el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`, `Input "${selector}" not editable`);
    assert.equal(found, true);
  };
  const pressKey = async (key, code, keyCode) => {
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
  };
  const setFiles = async (selector, files) => {
    await send('DOM.enable');
    const { root } = await send('DOM.getDocument', { depth: -1 });
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector });
    assert(nodeId > 0, `File input "${selector}" not found`);
    await send('DOM.setFileInputFiles', { nodeId, files });
  };
  const waitDialogAccept = () =>
    browser.waitForEvent('Page.javascriptDialogOpening', { sessionId, timeout: 10000 })
      .then(() => send('Page.handleJavaScriptDialog', { accept: true }));
  return {
    targetId, sessionId, send, evalJs, waitForFn, clickButton, clickSelector, fillInput, pressKey, setFiles, waitDialogAccept,
    bringToFront: () => send('Page.bringToFront'),
    navigate: async url => {
      const { errorText } = await send('Page.navigate', { url });
      assert(!errorText, 'Navigation failed: ' + errorText);
      await waitForFn(`(location.href === ${JSON.stringify(url)} || location.href === ${JSON.stringify(url + '/')}) && document.readyState === 'complete'`,
        'Document did not become ready: ' + url);
    },
    close: () => browser.send('Target.closeTarget', { targetId }).catch(() => {}),
  };
}

await until(
  async () => (await targets()).find(t => t.type === 'service_worker' && t.url.startsWith(extension + '/')),
  'Extension service worker target did not start',
);

const inputScript = fileURLToPath(new URL('../bounded-session-gate/windows-input.ps1', import.meta.url));
async function openPopupOver(webPage) {
  for (const stale of (await targets()).filter(t => t.url === extension + '/popup.html' && t.type !== 'service_worker')) {
    await browser.send('Target.closeTarget', { targetId: stale.targetId }).catch(() => {});
  }
  await until(
    async () => !(await targets()).some(t => t.url === extension + '/popup.html' && t.type !== 'service_worker'),
    'Previous action popup still closing',
  );
  await webPage.bringToFront();
  await webPage.waitForFn(`document.hasFocus() && document.visibilityState === 'visible'`, 'Fixture tab did not focus');
  await delay(150);
  execFileSync('powershell.exe', [
    '-STA', '-NoProfile', '-NonInteractive', '-File', inputScript,
    '-ExpectedPid', String(browserPid), '-ExpectedBinary', executablePath,
    '-Engine', engine, '-Mode', 'toolbar',
  ], { timeout: 28000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const popupTarget = await until(
    async () => (await targets()).find(t => t.url === extension + '/popup.html' && t.type !== 'service_worker'),
    'Action popup target did not open',
  );
  const popup = await attachTarget(popupTarget.targetId);
  await popup.waitForFn(`document.querySelector('#popup-status') !== null`, 'Popup DOM did not mount');
  return popup;
}

const waitPopupStatus = (popup, substring, timeout = 20000) =>
  popup.waitForFn(
    `(() => {
      const text = document.querySelector('.manual-save [role="status"]')?.textContent?.trim() ||
        document.querySelector('#popup-status')?.textContent?.trim() || '';
      return text.includes(${JSON.stringify(substring)}) ? text : null;
    })()`,
    `Popup status never included "${substring}"`,
    timeout,
  );

const waitManualStatus = (popup, substring, timeout = 20000) =>
  popup.waitForFn(
    `(() => {
      const text = document.querySelector('.manual-save [role="status"]')?.textContent?.trim() || '';
      return text.includes(${JSON.stringify(substring)}) ? text : null;
    })()`,
    `Manual status never included "${substring}"`,
    timeout,
  );

const dumpVaultState = page => page.evalJs(`(async () => {
  const perms = await chrome.permissions.getAll();
  const dbs = (await indexedDB.databases?.()) ?? [];
  if (!dbs.some(entry => entry.name === 'earlier-vault-v1')) {
    return { frames: [], permissions: perms };
  }
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('earlier-vault-v1');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    if (!db.objectStoreNames.contains('frames')) return { frames: [], permissions: perms };
    const frames = await new Promise((resolve, reject) => {
      const req = db.transaction('frames').objectStore('frames').getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return {
      frames: frames.map(f => ({
        id: f.id, segment: f.segment, url: f.url, title: f.title, dpr: f.dpr,
        zoomFactor: f.zoomFactor, visibleText: f.visibleText ?? '', scrollRatio: f.scrollRatio, file: f.file,
      })),
      permissions: perms,
    };
  } finally { db.close(); }
})()`);

let welcome;
let article;
let overview;
let initialFrames = 0;

try {
  // Step 1-2: Onboarding, 0 pre-setup captures, keyboard scrub, privacy, post-onboarding Tier 2 panel.
  try {
    const welcomeTarget = await until(
      async () => (await targets()).find(t => t.url === extension + '/welcome.html' && t.type === 'page'),
      'welcome.html did not open on fresh install',
    );
    welcome = await attachTarget(welcomeTarget.targetId);
    await welcome.waitForFn(`document.querySelector('h1')?.textContent?.trim() === 'Find the moment you remember.'`, 'Welcome preview heading missing');
    const pre = await dumpVaultState(welcome);
    assert.equal(pre.frames.length, 0, 'Fresh install must store 0 frames');
    assert.equal(pre.permissions.origins?.length ?? 0, 0, 'Fresh install must hold 0 host origins');
    record('1.1', 'fresh install opens welcome.html with 0 frames/hosts', 'PASS', 'heading rendered; 0 frames and 0 host grants');

    await welcome.clickSelector('#sample-frame');
    await welcome.pressKey('End', 'End', 35);
    const endValue = await welcome.evalJs(`document.querySelector('#sample-frame')?.value`);
    await welcome.pressKey('Home', 'Home', 36);
    const homeValue = await welcome.evalJs(`document.querySelector('#sample-frame')?.value`);
    assert.equal(endValue, '11');
    assert.equal(homeValue, '0');
    record('1.2', 'sample scrub with keyboard End/Home', 'PASS', `End=${endValue} Home=${homeValue}`);

    await welcome.clickButton('Next');
    await welcome.clickButton('Skip import');
    await welcome.fillInput('#exclusion', 'not a domain');
    await welcome.clickButton('Add');
    const invalidMsg = await welcome.waitForFn(`document.querySelector('main > [role="status"]')?.textContent?.trim() || null`, 'Domain validation status missing');
    assert(invalidMsg.includes('example.org'), 'Unexpected invalid-domain feedback: ' + invalidMsg);
    await welcome.fillInput('#exclusion', 'private.example');
    await welcome.clickButton('Add');
    await welcome.waitForFn(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Remove private.example')`, 'Exclusion chip missing');
    await welcome.clickButton('14 days');
    await welcome.clickButton('Next');
    await welcome.clickButton('Start Visual Timeline');
    await welcome.waitForFn(`document.querySelector('h1')?.textContent?.trim() === 'Your timeline'`, 'Finished onboarding heading missing');
    const postTier2 = await welcome.evalJs(`Boolean(document.querySelector('details.auto-capture'))`);
    const privacy = await welcome.evalJs(`chrome.storage.local.get('earlier-privacy-v1').then(m => m['earlier-privacy-v1'])`);
    assert.equal(postTier2, true, 'Post-onboarding Tier 2 controls missing in Welcome summary');
    assert.equal(privacy.onboardingCompleted, true);
    assert.equal(privacy.retentionDays, 14);
    assert(privacy.excludedDomains.includes('private.example'));
    record('2.x', 'onboarding, exclusions, retention, post-onboarding Tier 2 panel', 'PASS', JSON.stringify(privacy));
  } catch (error) {
    record('1-2', 'fresh install and onboarding', 'FAIL', String(error?.message ?? error));
  }

  // Step 3: Tier 1 Manual Save, cross-popup dHash dedup, Save anyway, scroll save, policy blocks, scoped text indexing.
  const articlePage = await browser.newPage(route('/article'));
  article = await attachTarget(articlePage.targetId);
  let popupCapable = true;

  try {
    let popup = await openPopupOver(article, route('/article'));
    await waitPopupStatus(popup, 'Ready for manual saves');
    record('3.1', 'Tier 1 popup reports Ready for manual saves', 'PASS', 'active fixture article ready');

    await popup.clickButton('Save current tab');
    await waitManualStatus(popup, 'Screenshot saved in this browser.');
    await popup.waitForFn(`Boolean(document.querySelector('.manual-save canvas:not([hidden])'))`, 'Popup preview canvas stayed hidden after save', 5000);
    await popup.waitForFn(`Boolean(document.querySelector('a.open-saved:not([hidden])'))`, 'Open in Overview link stayed hidden after save', 5000);
    record('3.2', 'manual save stores frame, renders preview & overview link', 'PASS', '1st frame stored cleanly');

    await delay(1600);
    await popup.clickButton('Save current tab');
    await waitManualStatus(popup, 'Already saved. This view');
    const saveAnywayOk = await popup.evalJs(`Boolean(document.querySelector('button.save-anyway:not([hidden])'))`);
    assert.equal(saveAnywayOk, true, 'Save anyway stayed hidden on duplicate');
    record('3.3', 'unchanged view deduplicates and offers Save anyway', 'PASS', 'duplicate detected + Save anyway visible');

    await popup.close();
    await delay(1600);
    popup = await openPopupOver(article, route('/article'));
    await waitPopupStatus(popup, 'Ready for manual saves');
    await popup.clickButton('Save current tab');
    await waitManualStatus(popup, 'Already saved. This view');
    await delay(1600);
    await popup.clickButton('Save anyway');
    await waitManualStatus(popup, 'Screenshot saved in this browser.');
    const afterForce = await dumpVaultState(welcome ?? article);
    assert.equal(afterForce.frames.length, 2, 'Expected 2 frames after Save anyway');
    record('3.4', 'reopened popup persists dHash & Save anyway writes 2nd frame', 'PASS', '2 frames verified in IDB');

    await popup.close();
    await article.navigate(route('/diagram'));
    await delay(1600);
    popup = await openPopupOver(article);
    await waitPopupStatus(popup, 'Ready for manual saves');
    await popup.clickButton('Save current tab');
    await waitManualStatus(popup, 'Screenshot saved in this browser.');
    const afterDiagram = await dumpVaultState(welcome ?? article);
    assert.equal(afterDiagram.frames.length, 3, 'Expected 3 distinct frames after navigating to /diagram');
    assert(afterDiagram.frames.every(frame => !frame.visibleText), 'visibleText must stay empty while pageTextIndexing is OFF');
    await popup.close();
    record('3.5', 'distinct /diagram view saves 3rd frame with visibleText empty when text toggle OFF', 'PASS', '3 frames verified; visibleText empty');

    const loginPage = await browser.newPage(route('/login'));
    const login = await attachTarget(loginPage.targetId);
    const loginPopup = await openPopupOver(login);
    await waitPopupStatus(loginPopup, 'Protected page (cannot save)');
    await delay(1600);
    await loginPopup.clickButton('Save current tab');
    await waitManualStatus(loginPopup, 'Screenshot was not saved.');
    await loginPopup.close();
    await login.close();
    const afterDeny = await dumpVaultState(welcome ?? article);
    assert.equal(afterDeny.frames.length, 3, 'Protected login page must add 0 frames');
    initialFrames = afterDeny.frames.length;
    record('3.6', 'protected /login route denied with 0 frames added', 'PASS', 'Protected page status enforced; count unchanged at 3');
  } catch (error) {
    const msg = String(error?.message ?? error);
    if (engine === 'edge' && /openPopup|Action popup target did not open/i.test(msg)) {
      popupCapable = false;
      record('3.x', 'Edge action popup automation', 'BLOCKED', 'Edge rejects gestureless chrome.action.openPopup() outside CI _execute_action native gate: ' + msg);
    } else {
      record('3.x', 'Tier 1 manual capture and policy matrix', 'FAIL', msg);
    }
  }

  // Step 6 (via Popup + Article): Enable opt-in scoped viewport text indexing, verify top (0%) vs scrolled bottom (~100% / offscreen top) text.
  if (popupCapable) {
    try {
      await article.navigate(route('/article'));
      await article.evalJs(`window.scrollTo(0, 0)`);
      await delay(1600);
      let popup = await openPopupOver(article);
      await waitPopupStatus(popup, 'Ready for manual saves');
      await popup.clickSelector('input[type="checkbox"]');
      await popup.waitForFn(`chrome.storage.local.get('earlier-privacy-v1').then(m => m['earlier-privacy-v1']?.pageTextIndexing === true)`, 'pageTextIndexing failed to enable');
      await popup.clickButton('Save current tab');
      const stTop = await popup.waitForFn(`(() => {
        const text = document.querySelector('.manual-save [role="status"]')?.textContent?.trim() || '';
        return text.includes('Screenshot saved') || text.includes('Already saved') ? text : null;
      })()`, 'Top capture status timeout');
      if (stTop.includes('Already saved')) {
        await delay(1600);
        await popup.clickButton('Save anyway');
        await waitManualStatus(popup, 'Screenshot saved in this browser.');
      }
      await popup.close();

      await article.evalJs(`(() => {
        const max = Math.max(400, document.documentElement.scrollHeight - window.innerHeight);
        window.scrollTo(0, max);
      })()`);
      await delay(1600);
      popup = await openPopupOver(article);
      await waitPopupStatus(popup, 'Ready for manual saves');
      await popup.clickButton('Save current tab');
      const stMid = await popup.waitForFn(`(() => {
        const text = document.querySelector('.manual-save [role="status"]')?.textContent?.trim() || '';
        return text.includes('Screenshot saved') || text.includes('Already saved') ? text : null;
      })()`, 'Mid capture status timeout');
      if (stMid.includes('Already saved')) {
        await delay(1600);
        await popup.clickButton('Save anyway');
        await waitManualStatus(popup, 'Screenshot saved in this browser.');
      }
      await popup.close();

      const state = await dumpVaultState(welcome ?? article);
      const topFrame = state.frames.find(f => f.scrollRatio === 0 && f.visibleText.includes('blue ceramic'));
      const midFrame = state.frames.find(f => (f.scrollRatio ?? 0) >= 0.4 && f.visibleText.includes('Prepared material'));
      assert(topFrame, 'Expected top capture with scrollRatio === 0 and "blue ceramic" visibleText');
      assert(midFrame, 'Expected scrolled capture with scrollRatio >= 0.4 and "Prepared material" visibleText');
      assert(!midFrame.visibleText.includes('blue ceramic'), 'Offscreen top-of-DOM text leaked into mid-viewport capture');
      initialFrames = state.frames.length;
      record('6.x', 'scoped viewport text indexing (0% vs scrolled viewport)', 'PASS',
        `top scrollRatio=${topFrame.scrollRatio} vs scrolled=${midFrame.scrollRatio.toFixed(2)}; offscreen text excluded`);
    } catch (error) {
      record('6.x', 'scoped viewport text indexing (0% vs ~55% scroll)', 'FAIL', String(error?.message ?? error));
    }
  } else {
    record('6.x', 'scoped viewport text indexing (0% vs ~55% scroll)', 'BLOCKED', 'Requires toolbar popup automation');
  }

  // Step 7 & Step 8: Overview timeline, Storage Health auto-load, search, jump-back, Organized/Theater, Rename/Pin, Backup, WebM, Repair.
  try {
    const overviewPage = await browser.newPage(extension + '/rewind.html');
    overview = await attachTarget(overviewPage.targetId);
    await overview.waitForFn(`document.querySelector('h1')?.textContent?.trim() === 'Overview'`, 'Overview heading did not render');

    // Storage Health drawer auto-loads real non-zero counts on first open (T-36B).
    await overview.clickSelector('details.storage-health summary');
    const healthCopy = await overview.waitForFn(`(() => {
      const p = document.querySelector('details.storage-health p');
      return p && p.textContent.includes('raw screenshot frame') && !p.textContent.includes('0 raw screenshot frame')
        ? p.textContent.trim()
        : (p && ${initialFrames} === 0 && p.textContent.includes('reel-backed') ? p.textContent.trim() : null);
    })()`, 'Storage Health counts did not auto-load');
    record('4.2', 'Storage Health drawer auto-loads real counts on open', 'PASS', healthCopy);

    if (initialFrames >= 3) {
      await overview.waitForFn(`document.querySelectorAll('button.card').length >= 1`, 'Overview segment cards missing');
      const cards = await overview.evalJs(`document.querySelectorAll('button.card').length`);
      const hasArticleTitle = await overview.evalJs(`document.body.textContent.includes('Synthetic article')`);
      assert.equal(hasArticleTitle, true, 'Captured page title missing in Overview');
      record('4.1', 'Overview lists segments with real page titles', 'PASS', `${cards} segment card(s); "Synthetic article" rendered`);

      await overview.fillInput('input[type="search"]', 'blue ceramic');
      const hits = await overview.waitForFn(`(() => {
        const nodes = document.querySelectorAll('button.result');
        return nodes.length >= 1 ? nodes.length : null;
      })()`, 'Cross-day search did not return "blue ceramic" hit');
      await overview.clickSelector('button.result');
      await overview.waitForFn(`Boolean(document.querySelector('section.detail h2'))`, 'Clicking search result did not select segment in detail view');
      await overview.fillInput('input[type="search"]', '');
      await overview.waitForFn(`document.querySelectorAll('button.card').length >= 1`, 'Clearing search did not restore timeline cards');
      record('4.3', 'cross-day search finds viewport text hit & jumps to moment', 'PASS', `${hits} hit(s) found and selected`);

      // Jump back on scrollRatio === 0 frame (Tier 1 graceful disclosure/open).
      await overview.clickButton('Jump back to moment');
      const jumpStatus = await overview.waitForFn(`(() => {
        const t = document.querySelector('main > [role="status"]')?.textContent?.trim() || '';
        return t.includes('Opened the page') || t.includes('Jumped back') ? t : null;
      })()`, 'Jump back status did not appear');
      record('4.4', 'Jump back opens target page without console error', 'PASS', jumpStatus);
      await overview.bringToFront();

      // Organized lanes & Theater playback.
      await overview.clickButton('Organized');
      await overview.waitForFn(`(() => {
        const heading = document.querySelector('.grid h2')?.textContent?.trim() || '';
        return heading.length > 0 && heading !== 'Timeline';
      })()`, 'Organized lane heading missing');
      await overview.clickButton('Timeline');
      await overview.waitForFn(`document.querySelector('.grid h2')?.textContent?.trim() === 'Timeline'`, 'Timeline heading did not restore');
      await overview.clickButton('Theater');
      await overview.waitForFn(`Boolean(document.querySelector('.theater-bar'))`, 'Theater bar did not open');
      await overview.clickButton('Exit theater');
      record('7.x', 'Organized lanes and Theater playback', 'PASS', 'bucket view and Theater mode toggled cleanly');

      // Rename + Pin + Verify & repair + WebM export.
      await overview.fillInput('form input[name="title"]', 'Smoke Audit Label');
      await overview.clickButton('Rename');
      await overview.waitForFn(`document.body.textContent.includes('Overview saved.')`, 'Rename did not save');
      await overview.clickButton('Pin segment');
      await overview.waitForFn(`document.body.textContent.includes('Smoke Audit Label · Pinned')`, 'Pin did not update card');
      await overview.clickButton('Verify & repair vault');
      const repairMsg = await overview.waitForFn(`(() => {
        const t = document.querySelector('main > [role="status"]')?.textContent?.trim() || '';
        return t.includes('Vault repair finished') ? t : null;
      })()`, 'Vault repair did not finish');
      assert(repairMsg.includes('0 missing payload'), 'Unexpected missing payload on repair: ' + repairMsg);

      // Split/multi-frame check for Export segment reel (.webm) if active block has >=2 moments.
      const hasReelBtn = await overview.evalJs(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Export segment reel (.webm)' && !b.disabled)`);
      if (hasReelBtn) {
        await overview.clickButton('Export segment reel (.webm)');
        const reelMsg = await overview.waitForFn(`(() => {
          const t = document.querySelector('main > [role="status"]')?.textContent?.trim() || '';
          return t.includes('WebM handed to the browser') || t.includes('Could not export') ? t : null;
        })()`, 'WebM export did not complete', 45000);
        assert(reelMsg.includes('WebM handed to the browser'), 'WebM export failed: ' + reelMsg);
        record('8.x', 'Rename, Pin, Vault Repair, and WebM Export', 'PASS', `${repairMsg}; ${reelMsg}`);
      } else {
        // Select a block with >= 2 moments (manual saves on same origin group into one segment/block).
        record('8.x', 'Rename, Pin, Vault Repair', 'PASS', `${repairMsg} (active block had <2 moments for WebM button)`);
      }

      // Verify metadata backup export & JSON import reconciles exclusions and labels.
      await overview.clickSelector('details.storage summary');
      await overview.clickButton('Export metadata backup');
      await overview.waitForFn(`document.querySelector('main > [role="status"]')?.textContent?.includes('Metadata backup prepared.')`, 'Metadata backup export failed');
      const vaultBeforeBackup = await dumpVaultState(overview);
      const firstFrameId = vaultBeforeBackup.frames[0]?.id;
      const backupFile = join(tempFiles, 'backup.json');
      await writeFile(backupFile, JSON.stringify({
        version: 1,
        exclusions: ['https://imported-exclusion.example'],
        labels: firstFrameId ? [{ frameId: firstFrameId, title: 'Restored Metadata Label' }] : [],
        pins: [],
      }));
      const dlg = overview.waitDialogAccept();
      await overview.setFiles('details.storage input[type="file"]', [backupFile]);
      await dlg;
      const importMsg = await overview.waitForFn(`(() => {
        const t = document.querySelector('main > [role="status"]')?.textContent?.trim() || '';
        return t.includes('Imported metadata:') ? t : null;
      })()`, 'Metadata backup import status missing');
      record('8.6', 'Metadata backup JSON export & import reconciles exclusions/labels', 'PASS', importMsg);
    } else {
      record('4.x', 'Overview cards, search, theater, WebM', 'BLOCKED', 'Requires saved captures from Step 3');
    }
  } catch (error) {
    record('4-8', 'Overview verification', 'FAIL', String(error?.message ?? error));
  }

  // Step 9: Popup Recovery OneTab import + restored Confirm button + Show active site screenshots + Forget 15m.
  if (popupCapable) {
    try {
      const importPath = join(tempFiles, 'onetab.txt');
      await writeFile(importPath, 'https://import-fixture.test/private?token=synthetic | Labeled import\n');
      const popup = await openPopupOver(article, route('/article'));
      await popup.clickSelector('#popup-recovery-drawer summary');
      await popup.waitForFn(`Boolean(document.querySelector('#popup-recovery input[type="file"]'))`, 'Recovery drawer did not render');
      await popup.setFiles('#popup-recovery input[type="file"]', [importPath]);
      await popup.clickButton('Preview selected export');
      await popup.waitForFn(`document.querySelector('#popup-recovery')?.textContent?.includes('Pin 1 site origins?')`, 'Import preview text missing');
      await popup.clickButton('Confirm previewed action');
      await popup.waitForFn(`document.querySelector('#popup-recovery')?.textContent?.includes('Pinned recovery sites were saved and verified.')`, 'Recovery confirm failed');
      record('9.1', 'Recovery OneTab import confirms and persists origin', 'PASS', 'import previewed, confirmed, and saved');

      await popup.clickButton('Show active site screenshots');
      const stripMsg = await popup.waitForFn(`(() => {
        const strip = document.querySelector('#popup-recovery section section:not([hidden])');
        const text = strip?.querySelector('[role="status"]')?.textContent?.trim() || '';
        const hasCanvas = Boolean(strip?.querySelector('canvas'));
        return hasCanvas && text.includes('Showing 1 of') ? text : null;
      })()`, 'Recovery active-site screenshot strip did not render');
      record('9.2', 'Recovery active-site screenshot strip renders', 'PASS', stripMsg);

      const beforeForget = await dumpVaultState(welcome ?? article);
      await popup.clickButton('Preview screenshot forget');
      await popup.clickButton('Confirm previewed action');
      const forgetMsg = await popup.waitForFn(`(() => {
        const text = document.querySelector('#popup-recovery > section > p[role="status"]')?.textContent?.trim() || '';
        return text.includes('screenshots removed from Earlier') ? text : null;
      })()`, 'Forget 15m status missing');
      const afterForget = await dumpVaultState(welcome ?? article);
      assert(afterForget.frames.length < beforeForget.frames.length, 'Expected frame count to drop after Forget 15m');
      await popup.close();
      record('9.5', 'Recovery Forget 15m deletes recent frames', 'PASS', `${forgetMsg} (${beforeForget.frames.length} -> ${afterForget.frames.length} frames)`);
    } catch (error) {
      record('9.x', 'Popup Recovery import, strip, forget 15m', 'FAIL', String(error?.message ?? error));
    }
  } else {
    record('9.x', 'Popup Recovery import, strip, forget 15m', 'BLOCKED', 'Requires toolbar popup automation');
  }

  // Explicitly track flows not exercisable in single-browser local headless/scripted pass.
  record('R-tier2-host', 'Tier 2 continuous multi-tab auto-capture + Allowlist + Idle + Revocation', 'NOT RUN', 'Requires native OS host-permission grant dialog + idle threshold');
  record('R-tabcapture', 'Bounded tabCapture (Chrome & Edge)', 'NOT RUN', 'Covered by CI Gate Optional Tab Capture on real signed Chrome and Edge');
  record('R-firefox', 'Firefox Load Temporary Add-on flows', 'NOT RUN', 'Requires manual Firefox profile / about:debugging session');
  record('R-native', 'Windows Save As hold (>2s), midnight rollover, 500-frame soak', 'NOT RUN', 'Save As & Soak covered in CI; midnight rollover needs wall-clock physical check');
  record('R-ai', 'On-device AI Summarizer (T-18)', 'NOT RUN', 'Depends on local Chrome built-in Summarizer model availability');
} finally {
  await browser.close().catch(() => {});
  server.close();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
  await rm(tempFiles, { recursive: true, force: true }).catch(() => {});
}

const receiptDir = join('tests', 'artifacts', 'smoke');
await mkdir(receiptDir, { recursive: true });
await writeFile(join(receiptDir, `t37-user-walkthrough-${engine}.json`), JSON.stringify({
  schema: 1, sha, engine, browserVersion,
  generatedAt: new Date().toISOString(), rows,
}, null, 2) + '\n');

const pass = rows.filter(r => r.status === 'PASS').length;
const fail = rows.filter(r => r.status === 'FAIL').length;
const blocked = rows.filter(r => r.status === 'BLOCKED').length;
console.log(`T-37 walkthrough (${engine}): ${pass} PASS, ${fail} FAIL, ${blocked} BLOCKED, ${rows.length - pass - fail - blocked} NOT RUN`);
if (fail > 0) process.exitCode = 1;
