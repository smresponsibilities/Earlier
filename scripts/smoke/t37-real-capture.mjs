// T-37D real auto-capture CI matrix: launches the REAL signed Chrome/Edge
// binary with the unpacked extension, grants Tier 2 exclusively through the
// Overview UI plus the genuine native Windows permission prompt (UIA), and
// drives genuine multi-tab browser.tabs.captureVisibleTab capture — tab
// switches, SPA pushState settles, >40% scroll settles, and 5s cadence timer
// ticks. Every persisted frame must come from the real capture pipeline (raw
// WebP bytes in OPFS written by tier2-capture); dHash dedup, verifyAfterCapture
// invalidation, pause, allowlist-only misses, exclusions, incognito, and host
// revocation must all hold, with a loopback egress proxy asserting zero
// extension-attributable outbound HTTP(S) traffic. No seeded blobs anywhere.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { launchRawSignedChromium } from './raw-signed-chromium.mjs';
import { createFixture } from './windows-fixture-server.mjs';
import {
  attachTarget, until, targetsOf, dumpVault, readCaptureLog, opfsStats,
  grantTier2ViaOverview, setTier2Cadence, setAllowlist, openPopupOver,
} from './t37-capture-lib.mjs';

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

// Loopback egress counter: every non-loopback request the browser attempts is
// proxied here, counted, and refused. The browser is launched with
// --disable-background-networking, so any hit at all is a failure.
const egressHits = [];
const proxy = createServer((req, res) => {
  egressHits.push(String(req.url ?? '').slice(0, 120));
  res.writeHead(502).end();
});
proxy.on('connect', (_req, socket) => {
  egressHits.push('CONNECT ' + String(_req.url ?? '').slice(0, 100));
  socket.on('error', () => {});
  socket.destroy();
});
proxy.on('clientError', (_error, socket) => socket.destroy());
await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));

const server = createFixture();
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const route = path => `http://127.0.0.1:${port}${path}`;
const alternateRoute = path => `http://localhost:${port}${path}`;

const profile = await mkdtemp(join(tmpdir(), 'earlier-t37-capture-'));
const tempFiles = await mkdtemp(join(tmpdir(), 'earlier-t37-cap-files-'));
// Stage a disposable copy adding only _execute_action so a native OS shortcut
// can open the real toolbar popup (same pattern as the walkthrough and CI).
const stagedExt = join(tempFiles, 'extension');
await cp(extensionDir, stagedExt, { recursive: true });
const manifestPath = join(stagedExt, 'manifest.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
assert.equal(manifest.host_permissions?.length ?? 0, 0, 'Production manifest must never carry host_permissions');
manifest.commands = { ...manifest.commands, _execute_action: { suggested_key: { default: 'Ctrl+Shift+Y' } } };
await writeFile(manifestPath, JSON.stringify(manifest));

const launched = await launchRawSignedChromium(profile, stagedExt, engine, { loopbackProxy: 'http://127.0.0.1:' + proxy.address().port });
const { browser, origin: extension, version: browserVersion, pid: browserPid, executablePath } = launched;
const warningLabels = [
  'Read and change all your data on all websites',
  'Read and change all your data on the websites you visit',
  'Read and change all data on websites you visit',
  'Read and change all your data on all sites',
];

let overview;
try {
  await until(
    async () => (await targetsOf(browser)).find(t => t.type === 'service_worker' && t.url.startsWith(extension + '/')),
    'Extension service worker target did not start',
  );

  const overviewRef = { page: undefined };
  const vaultNow = async () => {
    if (!overviewRef.page) {
      const page = await browser.newPage(extension + '/rewind.html');
      overviewRef.page = await attachTarget(browser, page.targetId);
      await overviewRef.page.waitForFn(`document.querySelector('h1')?.textContent?.trim() === 'Overview'`, 'Overview page missing');
    }
    return dumpVault(overviewRef.page);
  };

  // Onboarding through the real welcome.html controls (no storage shortcuts).
  const welcomeTarget = await until(
    async () => (await targetsOf(browser)).find(t => t.url === extension + '/welcome.html' && t.type === 'page'),
    'welcome.html did not open on fresh install',
  );
  const welcome = await attachTarget(browser, welcomeTarget.targetId);
  await welcome.waitForFn(`document.querySelector('h1')?.textContent?.trim() === 'Find the moment you remember.'`, 'Welcome heading missing');
  const pre = await dumpVault(welcome);
  assert.equal(pre.frames.length, 0, 'Fresh install must store 0 frames');
  await welcome.clickButton('Next');
  await welcome.clickButton('Skip import');
  await welcome.clickButton('14 days');
  await welcome.clickButton('Next');
  await welcome.clickButton('Start Visual Timeline');
  await welcome.waitForFn(`document.querySelector('h1')?.textContent?.trim() === 'Your timeline'`, 'Onboarding did not finish');
  await welcome.close().catch(() => {});
  record('D1', 'onboarding completed with 0 frames and 0 host grants', 'PASS', 'fresh install captured nothing before consent');

  // Pre-consent zero-capture: three fixture tabs switch for ~15s; nothing stored.
  const tabs = [];
  for (const path of ['/article', '/diagram', '/']) {
    const page = await browser.newPage(route(path));
    tabs.push(await attachTarget(browser, page.targetId));
  }
  for (const tab of tabs) {
    await tab.bringToFront();
    await tab.waitForFn(`document.hasFocus()`, 'Tab did not focus pre-consent');
    await delay(4500);
  }
  const preConsent = await vaultNow();
  assert.equal(preConsent.frames.length, 0, 'Frames appeared before Tier 2 consent');
  record('D2', 'pre-consent multi-tab browsing stores 0 frames', 'PASS', '3 tabs switched; vault stayed empty');
  // Grant Tier 2 through the Overview UI + the real native permission prompt.
  overview = await grantTier2ViaOverview({ browser, extension, engine, browserPid, executablePath, warningLabels });
  await setTier2Cadence(overview, 5);
  record('D3', 'Tier 2 granted via Overview UI + native prompt; 5s cadence persisted', 'PASS',
    'alarms+idle+host origins consented in the browser dialog');

  // Real popup: opt into page text indexing and scoped path storage so the
  // persisted metadata proves which page every pixel came from. The popup
  // rejects untrusted events, so these are genuine CDP mouse clicks.
  const articleTab = tabs[0];
  const configurePopup = async () => {
    const popup = await openPopupOver(browser, extension, engine, browserPid, executablePath, articleTab);
    try {
      const tagToggle = async label => {
        await popup.evalJs(`(() => {
          const box = [...document.querySelectorAll('label input[type="checkbox"]')]
            .find(input => input.closest('label')?.textContent?.includes(${JSON.stringify(label)}));
          if (!box) throw new Error('Toggle missing: ' + ${JSON.stringify(label)});
          box.setAttribute('data-earlier-test', 'probe');
          return true;
        })()`);
        await popup.clickSelector('[data-earlier-test="probe"]');
      };
      await tagToggle('Index visible page text & scroll position');
      await delay(300);
      await tagToggle('Store URL path (strip query & tokens)');
      await delay(300);
      await popup.waitForFn(
        `chrome.storage.local.get('earlier-privacy-v1').then(m => {
          const p = m['earlier-privacy-v1'] ?? {};
          return p.pageTextIndexing === true && p.storePaths === true;
        })`, 'Popup toggles did not persist');
    } finally { await popup.close().catch(() => {}); }
  };
  await configurePopup();
  record('D4', 'popup page-text indexing + scoped path storage enabled', 'PASS', 'real toolbar popup controls persisted with trusted input');

  // Multi-tab 5s-cadence capture: settle each of 4 fixture tabs in turn.
  const multiStart = (await vaultNow()).frames.length;
  const seen = [];
  for (const [index, tab] of [tabs[0], tabs[1], tabs[2], tabs[0]].entries()) {
    await tab.bringToFront();
    await tab.waitForFn(`document.hasFocus() && document.visibilityState === 'visible'`, 'Fixture tab did not focus during capture');
    await delay(index === 3 ? 7000 : 6000);
    seen.push(await tab.evalJs(`document.title`));
  }
  const afterMulti = await vaultNow();
  const multiFrames = afterMulti.frames.slice(multiStart);
  assert(multiFrames.length >= 4, 'Expected at least 4 stored frames from multi-tab 5s capture, got ' + multiFrames.length);
  assert(multiFrames.every(f => f.file !== ''), 'Every Tier 2 frame must be a raw OPFS WebP (file set)');
  assert(multiFrames.every(f => f.domain === '127.0.0.1'), 'Captured domains must be the permitted fixture host');
  assert(multiFrames.every(f => f.zoomFactor > 0), 'Captured frames must carry real zoomFactor metadata');
  assert(multiFrames.some(f => f.title === 'Synthetic article'), 'Article title missing from captured metadata');
  assert(multiFrames.some(f => f.title === 'Synthetic diagram'), 'Diagram title missing from captured metadata');
  assert(multiFrames.some(f => f.url === route('/').replace(/\/$/, '') + '/'), 'Root fixture URL missing (scoped path storage)');
  assert(multiFrames.every(f => !f.visibleText || !/fake password|cc-number/i.test(f.visibleText)),
    'Form or password content leaked into visibleText');
  const opfs = await opfsStats(overviewRef.page);
  assert(opfs.files >= multiFrames.length, 'OPFS raw frame files missing for captured frames');
  record('D5', 'multi-tab 5s cadence stores real WebP frames with genuine metadata', 'PASS',
    `${multiFrames.length} frames; titles=[${seen.join(', ')}]; opfs=${opfs.files} files / ${opfs.bytes} bytes`);

  // SPA settle: pushState + pixel change must capture within ~2.5s of settle.
  const spaStart = (await vaultNow()).frames.length;
  await articleTab.bringToFront();
  await articleTab.waitForFn(`document.hasFocus()`, 'Article tab did not focus for SPA step');
  await articleTab.evalJs(`(() => {
    history.pushState({}, '', '/article/spa-route');
    document.querySelector('h1').textContent = 'SPA route active';
    document.title = 'Synthetic article (SPA route)';
  })()`);
  await until(async () => {
    const vault = await vaultNow();
    return vault.frames.length > spaStart &&
      vault.frames.slice(spaStart).some(f => f.url === route('/article/spa-route')) ? vault : null;
  }, 'SPA pushState did not capture within the settle budget', 12000);
  const spaVault = await vaultNow();
  record('D6', 'SPA pushState + title settle captured a distinct frame', 'PASS',
    `captured ${spaVault.frames.length - spaStart} frame(s) for /article/spa-route`);

  // Scroll settle: >40% viewport delta captures with scrollRatio metadata.
  const scrollStart = (await vaultNow()).frames.length;
  await articleTab.evalJs(`(() => {
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    window.scrollTo(0, Math.floor(max * 0.85));
  })()`);
  const scrolled = await until(async () => {
    const vault = await vaultNow();
    const hit = vault.frames.slice(scrollStart).find(f => (f.scrollRatio ?? 0) >= 0.4 && f.visibleText.includes('Prepared material'));
    return hit ? vault : null;
  }, '>40% scroll did not settle-capture with viewport text', 15000);
  assert(!scrolled.frames.slice(scrollStart).some(f => f.visibleText.includes('blue ceramic')),
    'Offscreen top-of-DOM text leaked into the scrolled capture');
  record('D7', '>40% scroll settle captured viewport text with scrollRatio', 'PASS',
    'scrolled frame carries Prepared material + scrollRatio >= 0.4; offscreen top text excluded');
  // Static-tab dHash dedup: 13s on an unchanged diagram at 5s cadence stores
  // at most one new frame; the rest of the ticks report duplicate.
  const diagramTab = tabs[1];
  const dedupStart = (await vaultNow()).frames.length;
  await diagramTab.bringToFront();
  await diagramTab.waitForFn(`document.hasFocus()`, 'Diagram tab did not focus for dedup check');
  await delay(13000);
  const dedupVault = await vaultNow();
  const dedupStored = dedupVault.frames.length - dedupStart;
  assert(dedupStored <= 1, 'Static tab stored ' + dedupStored + ' frames; dHash dedup failed');
  const dedupLog = await readCaptureLog(overviewRef.page);
  const duplicateNotes = dedupLog.filter(entry => entry.reason.startsWith('result duplicate')).length;
  assert(duplicateNotes >= 1, 'Expected duplicate decisions in the capture log for a static tab');
  record('D8', 'static idle tab deduplicates via dHash with zero duplicate writes', 'PASS',
    `${dedupStored} new frame(s) in 13s; ${duplicateNotes} duplicate decision(s) logged`);

  // Rapid tab switches mid-capture: each 5s tick is tailed by an immediate
  // switch so verifyAfterCapture sees a changed tab and discards; no
  // wrong-URL/pixel pair may be persisted (path storage keeps the proof strong).
  const raceStart = (await vaultNow()).frames.length;
  await articleTab.bringToFront();
  await delay(5500);
  let lastLogTs = (await readCaptureLog(overviewRef.page))[0]?.ts ?? 0;
  const flip = [diagramTab, articleTab];
  let switches = 0;
  const raceDeadline = Date.now() + 25000;
  while (switches < 6 && Date.now() < raceDeadline) {
    const newest = (await readCaptureLog(overviewRef.page))[0];
    if (newest && newest.ts > lastLogTs && newest.reason.startsWith('sample alarm')) {
      lastLogTs = newest.ts;
      await flip[switches % 2].bringToFront();
      switches++;
      await delay(120);
    } else {
      await delay(60);
    }
  }
  await articleTab.bringToFront();
  await delay(2500);
  const raceVault = await vaultNow();
  const raceFrames = raceVault.frames.slice(raceStart);
  for (const frame of raceFrames) {
    const consistent = (frame.url === route('/article') && frame.title === 'Synthetic article') ||
      (frame.url === route('/article/spa-route') && frame.title === 'Synthetic article (SPA route)') ||
      (frame.url === route('/diagram') && frame.title === 'Synthetic diagram');
    assert(consistent, 'Wrong URL/pixel pair persisted during rapid switching: ' + JSON.stringify({ url: frame.url, title: frame.title }));
  }
  const raceLog = await readCaptureLog(overviewRef.page);
  const invalidated = raceLog.filter(entry => entry.reason.startsWith('result invalidated')).length;
  assert(invalidated >= 1, 'Expected verifyAfterCapture invalidation during rapid tab switches');
  record('D9', 'rapid tab switches invalidate mismatched captures with 0 wrong pairs', 'PASS',
    `${raceFrames.length} consistent frame(s); ${invalidated} invalidated decision(s)`);

  // Exclusion + protected pages: exclude the alternate hostname through the
  // real popup control, then verify it and the protected routes store 0 frames.
  const excludeStart = (await vaultNow()).frames.length;
  const excludeTabPage = await browser.newPage(alternateRoute('/article'));
  const excludeTab = await attachTarget(browser, excludeTabPage.targetId);
  await excludeTab.bringToFront();
  await excludeTab.waitForFn(`document.hasFocus()`, 'localhost tab did not focus');
  await delay(1500);
  const excludePopup = await openPopupOver(browser, extension, engine, browserPid, executablePath, excludeTab);
  await excludePopup.clickButton('Exclude this site');
  await excludePopup.waitForFn(
    `chrome.storage.local.get('earlier-privacy-v1').then(m => (m['earlier-privacy-v1']?.excludedDomains ?? []).includes('localhost'))`,
    'Exclusion did not persist', 10000);
  await excludePopup.close().catch(() => {});
  await delay(7000);
  for (const path of ['/login', '/checkout']) {
    const page = await browser.newPage(route(path));
    const tab = await attachTarget(browser, page.targetId);
    await tab.bringToFront();
    await tab.waitForFn(`document.hasFocus()`, 'Protected tab did not focus');
    await delay(6000);
    await tab.close().catch(() => {});
  }
  await articleTab.bringToFront();
  await delay(2500);
  const excludeVault = await vaultNow();
  const leaked = excludeVault.frames.slice(excludeStart)
    .filter(f => f.domain === 'localhost' || f.url.includes('/login') || f.url.includes('/checkout'));
  assert.equal(leaked.length, 0, 'Excluded or protected origin stored frames: ' + JSON.stringify(leaked.map(f => f.url)));
  record('D10', 'excluded host and protected pages store 0 frames', 'PASS',
    `localhost excluded via popup; 0 frames across localhost + /login + /checkout`);

  // Allowlist-only miss: only 127.0.0.1 is allowed, so localhost stores 0 even
  // without any exclusion.
  await setAllowlist(overview, { allowlistOnly: true, allow: ['127.0.0.1'] });
  const allowStart = (await vaultNow()).frames.length;
  const allowTab = await attachTarget(browser, (await browser.newPage(alternateRoute('/diagram'))).targetId);
  await allowTab.bringToFront();
  await allowTab.waitForFn(`document.hasFocus()`, 'localhost diagram tab did not focus');
  await delay(8000);
  await allowTab.close().catch(() => {});
  await articleTab.bringToFront();
  await delay(2500);
  const allowVault = await vaultNow();
  assert.equal(allowVault.frames.slice(allowStart).filter(f => f.domain === 'localhost').length, 0,
    'Allowlist-only mode stored frames for a non-allowed host');
  record('D11', 'allowlist-only mode stores 0 frames for non-allowed hosts', 'PASS', 'localhost captured nothing while allowlisted to 127.0.0.1');
  await setAllowlist(overview, { allowlistOnly: false, allow: ['127.0.0.1'] });

  // Incognito window: the extension cannot capture there; 0 frames must appear.
  const incognitoStart = (await vaultNow()).frames.length;
  const { browserContextId } = await browser.send('Target.createBrowserContext');
  const incognitoTarget = await browser.send('Target.createTarget', { url: route('/article'), browserContextId });
  const incognitoTab = await attachTarget(browser, incognitoTarget.targetId);
  await incognitoTab.bringToFront().catch(() => {});
  await delay(8000);
  await browser.send('Target.closeTarget', { targetId: incognitoTarget.targetId }).catch(() => {});
  await browser.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
  const incognitoVault = await vaultNow();
  assert.equal(incognitoVault.frames.length, incognitoStart, 'Incognito window stored frames');
  record('D12', 'incognito window stores 0 frames', 'PASS', 'private browsing produced no vault writes');

  // Pause 15m through the real popup: scrolling during the pause stores 0
  // frames; Resume restarts capture.
  const pausePopup = await openPopupOver(browser, extension, engine, browserPid, executablePath, articleTab);
  await pausePopup.clickButton('Pause 15 min');
  await pausePopup.waitForFn(
    `chrome.storage.local.get('earlier-privacy-v1').then(m => (m['earlier-privacy-v1']?.pauseUntil ?? 0) > Date.now())`,
    'Pause did not persist', 10000);
  await pausePopup.close().catch(() => {});
  const pauseStart = (await vaultNow()).frames.length;
  for (const ratio of [0.2, 0.6, 0.95]) {
    await articleTab.evalJs(`(() => {
      const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo(0, Math.floor(max * ${ratio}));
    })()`);
    await delay(2600);
  }
  const pauseVault = await vaultNow();
  assert.equal(pauseVault.frames.length, pauseStart, 'Frames were stored while capture was paused');
  const pausedLog = await readCaptureLog(overviewRef.page);
  assert(pausedLog.some(entry => entry.reason.startsWith('paused:')), 'Decision log never recorded the paused state');
  const resumePopup = await openPopupOver(browser, extension, engine, browserPid, executablePath, articleTab);
  await resumePopup.clickButton('Resume manual saving');
  await resumePopup.waitForFn(
    `chrome.storage.local.get('earlier-privacy-v1').then(m => !m['earlier-privacy-v1']?.pauseUntil)`,
    'Resume did not persist', 10000);
  await resumePopup.close().catch(() => {});
  await articleTab.evalJs(`(() => {
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    window.scrollTo(0, Math.floor(max * 0.15));
  })()`);
  await until(async () => (await vaultNow()).frames.length > pauseStart, 'Capture did not resume after unpausing', 15000);
  const resumeCount = (await vaultNow()).frames.length - pauseStart;
  record('D13', 'Pause 15m halts capture; Resume restarts it', 'PASS',
    `0 frames while paused across 3 scrolls; ${resumeCount} frame(s) after resume`);

  // Revocation via the documented API hook: permissions.onRemoved must fail
  // closed immediately (Tier 2 off, alarms cleared) and capture must stop.
  await overview.evalJs(`chrome.permissions.remove({ origins: ['http://*/*'] })`);
  await overview.waitForFn(
    `chrome.storage.local.get('earlier-auto-capture-v1').then(m => m['earlier-auto-capture-v1']?.enabled === false)`,
    'Revoking host permissions did not disable Tier 2', 10000);
  const revokeStart = (await vaultNow()).frames.length;
  await diagramTab.bringToFront();
  await diagramTab.waitForFn(`document.hasFocus()`, 'Diagram tab did not focus after revocation');
  await delay(9000);
  const revokeVault = await vaultNow();
  assert.equal(revokeVault.frames.length, revokeStart, 'Frames were stored after host-permission revocation');
  record('D14', 'host-permission revocation fails closed with 0 further frames', 'PASS',
    'Tier 2 disabled via permissions.onRemoved; capture stopped immediately');

  // Egress: first assert the whole capture session so far made zero proxy hits,
  // then run the deliberate positive control to prove the proxy would see one.
  assert.equal(egressHits.length, 0, 'Outbound requests observed before the egress control: ' + JSON.stringify(egressHits));
  const controlPage = await browser.newPage('http://127.0.0.2:9/earlier-egress-control');
  await controlPage.waitForFn(`true`, 'Egress control page settle', 3000).catch(() => {});
  await until(() => egressHits.length > 0 ? egressHits : null, 'Egress proxy control did not observe the blocked request', 8000);
  const egressControlHits = egressHits.length;
  await controlPage.close().catch(() => {});
  egressHits.length = 0;
  await diagramTab.bringToFront();
  await delay(3000);
  assert.equal(egressHits.length, 0, 'Outbound requests observed after the egress control: ' + JSON.stringify(egressHits));
  record('D15', 'zero outbound HTTP(S) traffic during active capture', 'PASS',
    `0 proxy hits across onboarding + Tier 2 capture; positive control observed ${egressControlHits} blocked attempt(s)`);
} catch (error) {
  record('D-ERR', 'T-37D real auto-capture matrix', 'FAIL', String(error?.message ?? error));
  process.exitCode = 1;
} finally {
  await browser.close().catch(() => {});
  server.close();
  proxy.close();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
  await rm(tempFiles, { recursive: true, force: true }).catch(() => {});
}

const receiptDir = join('tests', 'artifacts', 'smoke');
await mkdir(receiptDir, { recursive: true });
await writeFile(join(receiptDir, `t37-real-capture-${engine}.json`), JSON.stringify({
  schema: 1, sha, engine, browserVersion,
  generatedAt: new Date().toISOString(), rows,
}, null, 2) + '\n');

const pass = rows.filter(r => r.status === 'PASS').length;
const fail = rows.filter(r => r.status === 'FAIL').length;
console.log(`T-37 real capture (${engine}): ${pass} PASS, ${fail} FAIL`);
if (fail > 0) process.exitCode = 1;





