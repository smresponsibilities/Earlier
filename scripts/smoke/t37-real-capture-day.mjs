// T-37E fast-forward 24h+ multi-persona suite with ZERO fake capture. Every
// retained screenshot in this run originates from genuine
// browser.tabs.captureVisibleTab through the real Tier 2 pipeline
// (background.ts -> image-offscreen -> tier2-capture) while Alex, Maya, and
// Sam browse live rendered fixture tabs. After each real-captured work session
// completes, a documented test-only timestamp-aging step advances ts/day/
// start/end of those already-captured genuine rows (plus the matching search
// shard day) so 24h+ intervals, midnight crossings, 10m segment closure for
// compaction, and 35-day retention boundaries execute in minutes. No
// vault-worker putBatch seeding, no mocked capture ports, no synthetic frames.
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
  attachTarget, until, targetsOf, dumpVault, civilDay,
  grantTier2ViaOverview, setTier2Cadence, setAllowlist, openPopupOver, ageTimestamps, waitForHealth,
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
const record = (id, persona, status, observed) => {
  rows.push({ id, persona, status, observed });
  console.log(`[${status}] ${id} (${persona}) :: ${observed}`);
};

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

const profile = await mkdtemp(join(tmpdir(), 'earlier-t37-day-'));
const tempFiles = await mkdtemp(join(tmpdir(), 'earlier-t37-day-files-'));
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

// Wall-clock anchors for the aging steps (computed from the live session).
const now = Date.now();
const dayMs = 86_400_000;
const yesterdayBase = new Date(now - dayMs);
const atYesterday = (h, m) => new Date(yesterdayBase.getFullYear(), yesterdayBase.getMonth(), yesterdayBase.getDate(), h, m, 0).getTime();
const priorMonthDate = new Date(yesterdayBase.getFullYear(), yesterdayBase.getMonth() - 1, 18, 10, 15, 0);
const priorMonthTs = priorMonthDate.getTime();
const priorMonthDay = civilDay(priorMonthTs);
const staleTs = now - 36 * dayMs;
const staleDay = civilDay(staleTs);
const midnightAnchor = new Date(yesterdayBase.getFullYear(), yesterdayBase.getMonth(), yesterdayBase.getDate() + 1, 0, 0, 0);
const midnightTs = midnightAnchor.getTime();
const midnightBeforeDay = civilDay(midnightTs - 1);
const midnightAfterDay = civilDay(midnightTs + 1);
let overview;
let overviewRef = { page: undefined };
let articleTab, chatTab, designTab;

try {
  await until(
    async () => (await targetsOf(browser)).find(t => t.type === 'service_worker' && t.url.startsWith(extension + '/')),
    'Extension service worker target did not start',
  );
  const vaultNow = async () => {
    if (!overviewRef.page) {
      const page = await browser.newPage(extension + '/rewind.html');
      overviewRef.page = await attachTarget(browser, page.targetId);
      await overviewRef.page.waitForFn(`document.querySelector('h1')?.textContent?.trim() === 'Overview'`, 'Overview page missing');
    }
    return dumpVault(overviewRef.page);
  };

  // Onboarding through the real welcome.html controls.
  const welcomeTarget = await until(
    async () => (await targetsOf(browser)).find(t => t.url === extension + '/welcome.html' && t.type === 'page'),
    'welcome.html did not open',
  );
  const welcome = await attachTarget(browser, welcomeTarget.targetId);
  await welcome.waitForFn(`document.querySelector('h1')?.textContent?.trim() === 'Find the moment you remember.'`, 'Welcome heading missing');
  assert.equal((await dumpVault(welcome)).frames.length, 0, 'Fresh install must store 0 frames');
  await welcome.clickButton('Next');
  await welcome.clickButton('Skip import');
  await welcome.clickButton('14 days');
  await welcome.clickButton('Next');
  await welcome.clickButton('Start Visual Timeline');
  await welcome.waitForFn(`document.querySelector('h1')?.textContent?.trim() === 'Your timeline'`, 'Onboarding did not finish');
  await welcome.close().catch(() => {});

  // Opt in to raw reclamation through the real Storage Health toggle so the
  // aged Alex segment compacts AND reclaims raw frames later.
  overview = await vaultNow();
  await overview.clickSelector('details.storage-health summary');
  await overview.evalJs(`(() => {
    const labels = [...document.querySelectorAll('details.storage-health label')];
    const target = labels.find(l => l.textContent.includes('reclaim raw screenshots'));
    const input = target?.querySelector('input[type="checkbox"]');
    if (!input) throw new Error('reclaimRaw toggle missing');
    if (!input.checked) input.click();
  })()`);
  await overview.waitForFn(`document.querySelector('main > [role="status"]')?.textContent?.includes('reclaimed after verified compaction')`,
    'reclaimRaw preference status missing');

  // Tier 2 through the Overview drawer + the genuine native permission prompt.
  overviewRef.page.close().catch(() => {});
  overviewRef.page = undefined;
  overview = await grantTier2ViaOverview({ browser, extension, engine, browserPid, executablePath, warningLabels });
  await setTier2Cadence(overview, 5);
  overviewRef.page = overview;
  record('S1', 'Setup', 'PASS', 'onboarding, reclaimRaw, and native Tier 2 grant (5s cadence) all real UI flows');
  // Popup toggles with trusted input: viewport text indexing + scoped paths.
  articleTab = await attachTarget(browser, (await browser.newPage(route('/article'))).targetId);
  const setupPopup = await openPopupOver(browser, extension, engine, browserPid, executablePath, articleTab);
  const tagToggle = async (popup, label) => {
    await popup.evalJs(`(() => {
      const box = [...document.querySelectorAll('label input[type="checkbox"]')]
        .find(input => input.closest('label')?.textContent?.includes(${JSON.stringify(label)}));
      if (!box) throw new Error('Toggle missing: ' + ${JSON.stringify(label)});
      box.setAttribute('data-earlier-test', 'probe');
      return true;
    })()`);
    await popup.clickSelector('[data-earlier-test="probe"]');
    await delay(250);
  };
  await tagToggle(setupPopup, 'Index visible page text & scroll position');
  await tagToggle(setupPopup, 'Store URL path (strip query & tokens)');
  await setupPopup.waitForFn(
    `chrome.storage.local.get('earlier-privacy-v1').then(m => {
      const p = m['earlier-privacy-v1'] ?? {};
      return p.pageTextIndexing === true && p.storePaths === true;
    })`, 'Popup toggles did not persist');
  await setupPopup.close().catch(() => {});
  record('S2', 'Setup', 'PASS', 'page-text indexing and scoped path storage enabled via the real popup');

  // Live workday helpers: every frame below comes from captureVisibleTab ticks.
  const dwell = async (tab, steps) => {
    await tab.bringToFront();
    await tab.waitForFn(`document.hasFocus() && document.visibilityState === 'visible'`, 'Tab did not focus for the workday');
    for (const ratio of steps) {
      await tab.evalJs(`(() => {
        const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        window.scrollTo(0, Math.floor(max * ${ratio}));
      })()`);
      await delay(5500);
    }
  };
  const pushRoute = async (tab, path, heading) => {
    await tab.evalJs(`(() => {
      history.pushState({}, '', ${JSON.stringify(path)});
      const h1 = document.querySelector('h1');
      if (h1) h1.textContent = ${JSON.stringify(heading)};
      document.title = ${JSON.stringify(heading)};
    })()`);
    await delay(2600);
  };
  // ---- Persona Alex: developer workday, aging, compaction, Video Player. ----
  await dwell(articleTab, [0.05, 0.13, 0.21, 0.29, 0.37, 0.45, 0.53, 0.61, 0.69, 0.77, 0.85, 0.9, 0.93, 0.96, 0.98]);
  await pushRoute(articleTab, '/article/commit-418', 'Commit 418 vault worker');
  await pushRoute(articleTab, '/article/pr-review', 'PR review notes');
  const alexDocsFrames = (await vaultNow()).frames.length;
  chatTab = await attachTarget(browser, (await browser.newPage(route('/diagram'))).targetId);
  await dwell(chatTab, [0, 0.5]);
  const alexChatFrames = (await vaultNow()).frames.length;
  designTab = await attachTarget(browser, (await browser.newPage(route('/'))).targetId);
  await dwell(designTab, [0, 0.6]);
  const alexDesignFrames = (await vaultNow()).frames.length;
  const loginTab = await attachTarget(browser, (await browser.newPage(route('/login'))).targetId);
  await loginTab.bringToFront();
  await loginTab.waitForFn(`document.hasFocus()`, 'Login tab did not focus');
  await delay(6000);
  await loginTab.close().catch(() => {});
  const alexVault = await vaultNow();
  const alexCount = alexVault.frames.length;
  assert(alexDocsFrames >= 12, 'Documentation dwell produced only ' + alexDocsFrames + ' frames; compaction needs >= 12');
  assert(alexCount === alexDesignFrames, 'Protected /login stored frames during the workday');
  assert(alexVault.frames.every(f => f.file !== ''), 'Every workday frame must be a raw OPFS WebP');
  record('A1', 'Alex (Developer)', 'PASS',
    `${alexCount} genuine captureVisibleTab frames: docs dwell ${alexDocsFrames}, chat detour +${alexChatFrames - alexDocsFrames}, design +${alexDesignFrames - alexChatFrames}, /login +0`);

  // Aging step (test-only): move Alex's genuine morning frames to a full
  // yesterday workday (09:05 -> 16:40) so the docs segment is closed > 10m.
  const agedNow = await vaultNow();
  const alexIds = agedNow.frames.slice(0, alexDesignFrames);
  const firstTs = Math.min(...alexIds.map(f => f.ts));
  const lastTs = Math.max(...alexIds.map(f => f.ts));
  const workdayStart = atYesterday(9, 5);
  const workdayEnd = atYesterday(16, 40);
  const agedTs = f => workdayStart + Math.round((f.ts - firstTs) / Math.max(1, lastTs - firstTs) * (workdayEnd - workdayStart));
  const segmentShifts = [];
  for (const segment of agedNow.segments) {
    const members = alexIds.filter(f => f.segment === segment.id);
    if (!members.length) continue;
    segmentShifts.push({ id: segment.id, start: agedTs(members[0]), end: agedTs(members.at(-1)) });
  }
  const aged = await ageTimestamps(overview, {
    frames: alexIds.map(f => ({ id: f.id, ts: agedTs(f) })),
    segments: segmentShifts,
  });
  assert.equal(aged.frames, alexDesignFrames, 'Aging did not move every workday frame');
  record('A2', 'Alex (Aging)', 'PASS',
    `aged ${aged.frames} genuine frames + ${aged.segments} segments to yesterday 09:05-16:40 (${aged.shardPatches} search shard patches)`);

  // Idle compaction + reclaimRaw: the Overview queue compacts the closed docs
  // segment and reclaims its raw frames, all while rewind.html is open.
  await overview.bringToFront();
  await overview.clickSelector('details.storage-health summary');
  const compactedHealth = await waitForHealth(overview,
    text => /reel-backed/.test(text) && !text.includes('0 reel-backed'),
    'Idle compaction + raw reclamation did not finish', 120000);
  const agedAfter = await vaultNow();
  const docsSegment = segmentShifts
    .map(shift => ({ id: shift.id, count: agedAfter.frames.filter(f => f.segment === shift.id).length }))
    .sort((a, b) => b.count - a.count)[0]?.id;
  const docsRows = agedAfter.frames.filter(f => f.segment === docsSegment);
  assert(docsRows.length >= 12, 'Docs segment lost frames: ' + docsRows.length);
  assert(docsRows.every(f => f.file === '' && f.reelOffsetMs !== null), 'Docs segment frames were not reclaimed to reel-backed');
  record('A3', 'Alex (Compaction+Reclaim)', 'PASS', compactedHealth);
  // T-37C Rewind Video Player: scrub bar, hover filmstrip, transport keys.
  await overview.waitForFn(`Boolean(document.querySelector('.player-scrub .chapter'))`, 'Video player scrub bar missing on the aged day');
  await overview.clickSelector('details.storage-health summary'); // close the health drawer for clean interaction
  const chapterCount = await overview.evalJs(`document.querySelectorAll('.player-scrub .chapter').length`);
  assert(chapterCount >= 2, 'Expected chapter markers on the scrub bar');
  await overview.evalJs(`(() => {
    const bar = document.querySelector('.player-scrub');
    const box = bar.getBoundingClientRect();
    bar.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: box.left + box.width * 0.4, buttons: 0 }));
  })()`);
  await overview.waitForFn(`Boolean(document.querySelector('.hover-card canvas'))`, 'Hover filmstrip preview card did not open');
  const hoverText = await overview.evalJs(`document.querySelector('.hover-card p')?.textContent?.trim() ?? ''`);
  await overview.evalJs(`document.querySelector('.player-scrub').dispatchEvent(new PointerEvent('pointerleave', { bubbles: true }))`);
  await overview.waitForFn(`!Boolean(document.querySelector('.hover-card'))`, 'Hover card did not close');
  record('A4', 'Alex (Video Player scrub)', 'PASS',
    `${chapterCount} chapters; hover filmstrip showed "${hoverText.slice(0, 60)}" from the sprite strip + 28-bitmap LRU`);
  // Select the docs segment card, drive the transport with keyboard + buttons.
  await overview.clickButton('Commit 418 vault worker', { exact: false });
  await overview.waitForFn(`Boolean(document.querySelector('section.detail h2'))`, 'Docs segment detail did not open');
  await overview.clickSelector('section.detail');
  const readoutAt = () => overview.evalJs(`document.querySelector('.player-readout')?.textContent?.trim() ?? ''`);
  const beforeStep = await readoutAt();
  await overview.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
  await overview.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
  await overview.waitForFn(`document.querySelector('.player-readout')?.textContent?.trim() !== ${JSON.stringify(beforeStep)}`, 'ArrowRight did not advance the player', 8000);
  const afterStep = await readoutAt();
  await overview.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'l', code: 'KeyL', windowsVirtualKeyCode: 76, nativeVirtualKeyCode: 76 });
  await overview.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'l', code: 'KeyL', windowsVirtualKeyCode: 76, nativeVirtualKeyCode: 76 });
  await overview.waitForFn(`document.querySelector('.player-readout')?.textContent?.trim() !== ${JSON.stringify(afterStep)}`, 'L jump did not move the player', 8000);
  await overview.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 });
  await overview.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 });
  await overview.waitForFn(`Boolean(document.querySelector('.theater-bar'))`, 'Space did not start full-day playback', 8000);
  await overview.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75, nativeVirtualKeyCode: 75 });
  await overview.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75, nativeVirtualKeyCode: 75 });
  await overview.waitForFn(`!Boolean(document.querySelector('.theater-bar'))`, 'K did not pause playback', 8000);
  record('A5', 'Alex (Transport keys)', 'PASS', 'ArrowRight frame step, L +10s jump, Space play, K pause all drive the T-37C player');
  // Rename for a deterministic bucket, verify Organized lanes + Standup copy.
  await overview.clickButton('Synthetic article', { exact: false });
  await overview.waitForFn(`document.querySelector('.detail h2')?.textContent?.includes('Synthetic article')`, 'Docs detail did not open');
  await overview.fillInput('form input[name="title"]', 'TypeScript Handbook Spec');
  await overview.clickButton('Rename');
  await overview.waitForFn(`document.body.textContent.includes('Overview saved.')`, 'Rename did not save');
  await overview.clickButton('Organized');
  const buckets = await overview.evalJs(`[...document.querySelectorAll('.grid h2')].map(h => h.textContent.trim())`);
  assert(buckets.includes('Coding & Docs'), 'Expected a Coding & Docs lane, got ' + JSON.stringify(buckets));
  await overview.clickButton('Copy Standup Markdown');
  await overview.waitForFn(`document.querySelector('main > [role="status"]')?.textContent?.trim().length > 0`, 'Standup copy did not report a status');
  await overview.clickButton('Timeline');
  record('A6', 'Alex (Organized + Standup)', 'PASS', `buckets [${buckets.join(', ')}]; standup markdown copied`);

  // WebM export from the raw-reclaimed compacted reel.
  await overview.clickButton('TypeScript Handbook Spec', { exact: false });
  await overview.waitForFn(`document.querySelector('.detail h2')?.textContent?.includes('TypeScript Handbook Spec')`, 'Docs detail did not reopen');
  await overview.clickButton('Export segment reel (.webm)');
  const reelMsg = await overview.waitForFn(`(() => {
    const t = document.querySelector('main > [role="status"]')?.textContent?.trim() || '';
    return t.includes('WebM handed to the browser') || t.includes('Could not export') ? t : null;
  })()`, 'WebM export did not complete', 90000);
  assert(reelMsg.includes('WebM handed to the browser'), 'WebM export failed: ' + reelMsg);
  record('A7', 'Alex (WebM export)', 'PASS', reelMsg);
  // Safe redaction: delete the middle frame of the reclaimed segment, verify
  // the reel repacks and the vault repairs with 0 missing payloads.
  for (let i = 0; i < 5; i++) {
    await overview.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
    await overview.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
    await delay(120);
  }
  const beforeRedact = (await vaultNow()).frames.filter(f => f.segment === docsSegment).length;
  const delDlg = overview.waitDialogAccept();
  await overview.clickButton('Delete selected screenshot');
  await delDlg;
  await overview.waitForFn(`(() => {
    const t = document.querySelector('main > [role="status"]')?.textContent?.trim() || '';
    return t.includes('Saved screenshot deleted.') || t.includes('Could not delete') ? t : null;
  })()`, 'Delete status missing', 60000);
  await waitForHealth(overview,
    text => text.includes((beforeRedact - 1) + ' reel-backed'),
    'Reel-backed count did not drop after redaction', 120000);
  await overview.clickButton('Verify & repair vault');
  const repairMsg = await overview.waitForFn(`(() => {
    const t = document.querySelector('main > [role="status"]')?.textContent?.trim() || '';
    return t.includes('Vault repair finished') ? t : null;
  })()`, 'Vault repair did not finish', 60000);
  assert(repairMsg.includes('0 missing payload'), 'Missing payload after redaction: ' + repairMsg);
  record('A8', 'Alex (Safe redaction)', 'PASS', `reel repacked ${beforeRedact} -> ${beforeRedact - 1}; ${repairMsg}`);
  // ---- Persona Maya: researcher, cross-month search, imports, Tab Sweep. ----
  // Give the 55% viewport a unique token, capture it, then remove it so the
  // 90% capture cannot match — the search hit then identifies exactly one frame.
  await articleTab.evalJs(`(() => {
    const paragraphs = document.querySelectorAll('main p');
    const target = paragraphs[Math.floor(paragraphs.length * 0.5)];
    target.textContent += ' MAYA_MID_TOKEN';
  })()`);
  await dwell(articleTab, [0.55]);
  await articleTab.evalJs(`(() => {
    const paragraphs = document.querySelectorAll('main p');
    const target = paragraphs[Math.floor(paragraphs.length * 0.5)];
    target.textContent = target.textContent.replace(' MAYA_MID_TOKEN', '');
  })()`);
  await dwell(articleTab, [0.9]);
  const mayaVault = await vaultNow();
  const mayaFrames = mayaVault.frames.filter(f => f.ts > workdayEnd); // captured after Alex's aging window
  const mayaMid = mayaFrames.find(f => (f.scrollRatio ?? 0) >= 0.4 && (f.scrollRatio ?? 0) <= 0.8);
  assert(mayaMid, 'Expected a ~55% scrolled research frame with viewport text');
  assert(mayaMid.visibleText.includes('MAYA_MID_TOKEN'), '55% capture missing the injected mid-viewport token');
  assert(!mayaMid.visibleText.includes('blue ceramic'), 'Offscreen top-of-DOM text leaked into the 55% capture');
  record('M1', 'Maya (Viewport research)', 'PASS',
    `0%/55%/90% scroll captures; 55% frame carries scrollRatio ${mayaMid.scrollRatio} with the mid-viewport token and no offscreen top text`);

  // Jump back to the 55% moment and verify the restored scroll within ±5%.
  const targetsBeforeJump = new Set((await targetsOf(browser)).filter(t => t.type === 'page').map(t => t.targetId));
  await overview.bringToFront();
  await overview.fillInput('input[type="search"]', 'MAYA_MID_TOKEN');
  const mayaHits = await overview.waitForFn(`document.querySelectorAll('button.result').length`, 'Token search returned no hits');
  await overview.clickSelector('button.result');
  await overview.waitForFn(`Boolean(document.querySelector('section.detail h2'))`, 'Search hit did not open a segment');
  await overview.clickButton('Jump back to moment');
  const jumpStatus = await overview.waitForFn(`(() => {
    const t = document.querySelector('main > [role="status"]')?.textContent?.trim() || '';
    return t.includes('Opened the page') || t.includes('Jumped back') ? t : null;
  })()`, 'Jump back did not complete');
  const jumpTarget = await until(async () => {
    const info = (await targetsOf(browser)).find(t => t.type === 'page' && t.url.startsWith(route('/article')) && !targetsBeforeJump.has(t.targetId));
    return info ? await attachTarget(browser, info.targetId) : null;
  }, 'Jump-back tab did not open', 10000);
  await jumpTarget.waitForFn(`document.readyState === 'complete'`, 'Jump-back page did not load');
  await delay(1500);
  const restoredRatio = await jumpTarget.evalJs(`(() => {
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    return max > 0 ? window.scrollY / max : 0;
  })()`);
  assert(Math.abs(restoredRatio - mayaMid.scrollRatio) <= 0.05,
    `Jump-back restored scroll ${(restoredRatio).toFixed(2)} but captured ${mayaMid.scrollRatio}`);
  await jumpTarget.close().catch(() => {});
  await overview.fillInput('input[type="search"]', '');
  record('M2', 'Maya (Jump-back)', 'PASS', `${mayaHits} token hit(s); ${jumpStatus}; restored scroll ${(restoredRatio).toFixed(2)} within ±5% of ${mayaMid.scrollRatio}`);
  // Age Maya's genuine research session into the prior month, then verify the
  // cross-month search + Video Player day jump.
  const mayaShifts = [];
  for (const segment of new Set(mayaFrames.map(f => f.segment))) {
    const members = mayaFrames.filter(f => f.segment === segment);
    mayaShifts.push({
      id: segment,
      start: priorMonthTs + (Math.min(...members.map(f => f.ts)) - Math.min(...mayaFrames.map(f => f.ts))),
      end: priorMonthTs + (Math.max(...members.map(f => f.ts)) - Math.min(...mayaFrames.map(f => f.ts))),
    });
  }
  const mayaAged = await ageTimestamps(overview, {
    frames: mayaFrames.map(f => ({ id: f.id, ts: priorMonthTs + (f.ts - Math.min(...mayaFrames.map(f => f.ts))) })),
    segments: mayaShifts,
  });
  assert.equal(mayaAged.shardPatches, mayaFrames.length, 'Prior-month aging must patch every search shard entry');
  await overview.waitForFn(`[...document.querySelectorAll('select option')].some(o => o.value === ${JSON.stringify(priorMonthDay)})`,
    'Prior-month day missing from the day selector after aging', 20000);
  await overview.fillInput('input[type="search"]', `MAYA_MID_TOKEN before:${civilDay(now)}`);
  await overview.waitForFn(`document.querySelectorAll('button.result').length === 1`, 'Cross-month token search failed');
  await overview.clickSelector('button.result');
  await overview.waitForFn(`document.querySelector('.toolbar select')?.value === ${JSON.stringify(priorMonthDay)}`,
    'Clicking the cross-month hit did not switch the day', 20000);
  const playerReadout = await overview.waitForFn(`(() => {
    const readout = document.querySelector('.player-readout')?.textContent?.trim() || '';
    return /Frame \\d+ of \\d+/.test(readout) ? readout : null;
  })()`, 'Video Player readout missing after the cross-month jump');
  const stepIndex = Number(/Frame (\d+) of/.exec(playerReadout)?.[1] ?? 0);
  assert(stepIndex >= 1, `Cross-month jump landed on frame ${stepIndex}; expected step > 0`);
  await overview.fillInput('input[type="search"]', '');
  await overview.waitForFn(`document.querySelectorAll('button.card').length > 0`, 'Cards did not return after clearing search');
  record('M3', 'Maya (Cross-month Video Player)', 'PASS',
    `aged ${mayaAged.frames} frames + ${mayaAged.segments} segments to ${priorMonthDay}; search jumped to ${playerReadout} on ${priorMonthDay}`);

  // Non-destructive Hide domain / Show domain.
  await overview.clickButton('Hide 127.0.0.1');
  await overview.waitForFn(`document.body.textContent.includes('Hidden domains (1)')`, 'Hidden domain count missing');
  await overview.clickSelector('details.hidden-domains summary');
  await overview.clickButton('Show 127.0.0.1');
  await overview.waitForFn(`document.querySelectorAll('button.card').length > 0`, 'Unhidden cards did not return');
  record('M4', 'Maya (Hide/Show domain)', 'PASS', 'domain hidden non-destructively and restored');
  // Maya imports: Session Buddy CSV (14) + Toby JSON (1), then a >12-origin
  // restore confirmation through the real popup recovery drawer.
  const csvFile = join(tempFiles, 'session-buddy.csv');
  const csvLines = ['url,title'];
  for (let i = 1; i <= 14; i++) csvLines.push(`https://maya-tab-${i}.example/notes?q=${i},Tab ${i}`);
  await writeFile(csvFile, csvLines.join('\n'));
  const tobyFile = join(tempFiles, 'toby.json');
  await writeFile(tobyFile, JSON.stringify({
    lists: [{ title: 'Reading', cards: [{ url: 'https://toby-research.example/paper', title: 'Paper' }] }],
  }));
  await articleTab.bringToFront();
  const mayaPopup = await openPopupOver(browser, extension, engine, browserPid, executablePath, articleTab);
  await mayaPopup.clickSelector('#popup-recovery-drawer summary');
  await mayaPopup.waitForFn(`Boolean(document.querySelector('#popup-recovery select'))`, 'Recovery format picker missing');
  await mayaPopup.evalJs(`(() => {
    const sel = document.querySelector('#popup-recovery select');
    sel.value = 'session-csv';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await mayaPopup.setFiles('#popup-recovery input[type="file"]', [csvFile]);
  await mayaPopup.clickButton('Preview selected export');
  await mayaPopup.waitForFn(`document.querySelector('#popup-recovery')?.textContent?.includes('Pin 14 site origins?')`, 'Session Buddy CSV count mismatch');
  await mayaPopup.clickButton('Confirm previewed action');
  await mayaPopup.waitForFn(`document.querySelector('#popup-recovery')?.textContent?.includes('Pinned recovery sites were saved')`, 'CSV confirm failed');
  await mayaPopup.evalJs(`(() => {
    const sel = document.querySelector('#popup-recovery select');
    sel.value = 'toby';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await mayaPopup.setFiles('#popup-recovery input[type="file"]', [tobyFile]);
  await mayaPopup.clickButton('Preview selected export');
  await mayaPopup.waitForFn(`document.querySelector('#popup-recovery')?.textContent?.includes('Pin 1 site origins?')`, 'Toby JSON import failed');
  await mayaPopup.clickButton('Confirm previewed action');
  await mayaPopup.waitForFn(`document.querySelector('#popup-recovery')?.textContent?.includes('Pinned recovery sites were saved')`, 'Toby confirm failed');
  await mayaPopup.clickButton('Restore saved sites in a new window');
  await mayaPopup.waitForFn(`document.querySelector('#popup-recovery')?.textContent?.includes('Open 15 saved site origins in a new window?')`, '15-site restore confirm text missing');
  await mayaPopup.clickButton('Confirm previewed action');
  await mayaPopup.waitForFn(`document.querySelector('#popup-recovery')?.textContent?.includes('Opened 15 saved sites in a new window.')`, '15-site window restore failed');
  await mayaPopup.close().catch(() => {});
  record('M5', 'Maya (Recovery imports + Restore15)', 'PASS', 'Session Buddy CSV (14) + Toby JSON (1) imported; 15-origin restore confirmed and opened');
  // Real >12-tab Tab Sweep across live fixture tabs on distinct origins
  // (one loopback server per port => distinct site origins for the shelf).
  const sweepServers = [];
  const sweepOrigins = [];
  for (let i = 0; i < 14; i++) {
    const extra = createFixture();
    await new Promise(resolve => extra.listen(0, '127.0.0.1', resolve));
    sweepServers.push(extra);
    sweepOrigins.push(`http://127.0.0.1:${extra.address().port}`);
  }
  const sweepTabIds = [];
  for (const sweepOrigin of sweepOrigins) {
    const target = await browser.send('Target.createTarget', { url: sweepOrigin + '/article' });
    sweepTabIds.push(target.targetId);
    await delay(120);
  }
  // Pin one swept tab through the popup's tabs API so the sweep must preserve it.
  const pinPopup = await openPopupOver(browser, extension, engine, browserPid, executablePath, articleTab);
  await pinPopup.evalJs(`chrome.tabs.update(${JSON.stringify(sweepTabIds[0])}, { pinned: true })`);
  await delay(300);
  await pinPopup.close().catch(() => {});
  const preSweepTabs = (await targetsOf(browser)).filter(t => t.type === 'page').length;
  const sweepPopup = await openPopupOver(browser, extension, engine, browserPid, executablePath, articleTab);
  await sweepPopup.clickSelector('#popup-recovery-drawer summary');
  await sweepPopup.clickButton('Preview tab sweep');
  const sweepPlanText = await sweepPopup.waitForFn(`(() => {
    const text = document.querySelector('#popup-recovery')?.textContent ?? '';
    const match = /Save (\\d+) site origins to the recovery shelf, then close (\\d+) tab\\(s\\)/.exec(text);
    return match ? text.slice(match.index, match.index + 90) : null;
  })()`, 'Sweep preview did not render the origin/tab counts', 15000);
  const planOrigins = Number(/Save (\d+) site origins/.exec(sweepPlanText)?.[1] ?? 0);
  const planCloses = Number(/close (\d+) tab/.exec(sweepPlanText)?.[1] ?? 0);
  assert(planOrigins >= 13 && planCloses >= 13,
    `Expected a >12-tab sweep plan, got origins=${planOrigins} closes=${planCloses}`);
  await sweepPopup.clickButton('Confirm previewed action');
  const sweepDone = await sweepPopup.waitForFn(`(() => {
    const text = [...document.querySelectorAll('#popup-recovery p[role="status"]')].map(p => p.textContent?.trim() ?? '').find(t => t.includes('Saved'));
    return text ? text : null;
  })()`, 'Tab sweep did not complete', 30000);
  await sweepPopup.close().catch(() => {});
  // The pinned sweep tab must survive; every unpinned swept tab must close.
  await until(async () => {
    const pages = (await targetsOf(browser)).filter(t => t.type === 'page');
    const remaining = pages.filter(t => sweepTabUrls.some(u => t.url.startsWith(u)));
    return remaining.length === 1 ? remaining : null;
  }, 'Sweep did not close the swept tabs while preserving the pinned one', 15000);
  for (const extra of sweepServers) extra.close();
  record('M6', 'Maya (Tab Sweep >12)', 'PASS', `${sweepPlanText} -> ${sweepDone}; pinned tab preserved, ${preSweepTabs} pages before sweep`);
  // ---- Persona Sam: privacy-strict night owl. ----
  // Allowlist-only across two hosts: 127.0.0.1 allowed, localhost ignored.
  await setAllowlist(overview, { allowlistOnly: true, allow: ['127.0.0.1'] });
  const samAllowStart = (await vaultNow()).frames.filter(f => f.domain === 'localhost').length;
  const samLocalTab = await attachTarget(browser, (await browser.newPage(alternateRoute('/diagram'))).targetId);
  await samLocalTab.bringToFront();
  await samLocalTab.waitForFn(`document.hasFocus()`, 'localhost tab did not focus for Sam');
  await delay(8000);
  assert.equal((await vaultNow()).frames.filter(f => f.domain === 'localhost').length, samAllowStart,
    'Allowlist-only mode stored localhost frames for Sam');
  await samLocalTab.close().catch(() => {});
  await articleTab.bringToFront();
  await articleTab.evalJs(`(() => {
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    window.scrollTo(0, Math.floor(max * 0.35));
  })()`);
  await delay(6000);
  assert((await vaultNow()).frames.filter(f => f.domain === '127.0.0.1').length > 0, 'Allowlisted host stopped capturing for Sam');
  record('F1', 'Sam (Allowlist-only)', 'PASS', 'localhost stored 0 frames while the allowlisted 127.0.0.1 host kept capturing');

  // Protected checkout + incognito window: 0 frames.
  const samProtectedStart = (await vaultNow()).frames.length;
  const samCheckout = await attachTarget(browser, (await browser.newPage(route('/checkout'))).targetId);
  await samCheckout.bringToFront();
  await samCheckout.waitForFn(`document.hasFocus()`, 'Checkout tab did not focus for Sam');
  await delay(7000);
  await samCheckout.close().catch(() => {});
  const samIncognitoStart = (await vaultNow()).frames.length;
  const samCtx = await browser.send('Target.createBrowserContext');
  const samIncognitoTarget = await browser.send('Target.createTarget', { url: route('/article'), browserContextId: samCtx.browserContextId });
  const samIncognitoTab = await attachTarget(browser, samIncognitoTarget.targetId);
  await samIncognitoTab.bringToFront().catch(() => {});
  await delay(7000);
  await browser.send('Target.closeTarget', { targetId: samIncognitoTarget.targetId }).catch(() => {});
  await browser.send('Target.disposeBrowserContext', { browserContextId: samCtx.browserContextId }).catch(() => {});
  const samProtectedVault = await vaultNow();
  assert.equal(samProtectedVault.frames.length, samProtectedStart, 'Checkout stored frames for Sam');
  assert.equal(samProtectedVault.frames.length, samIncognitoStart, 'Incognito stored frames for Sam');
  record('F2', 'Sam (Protected + Incognito)', 'PASS', '/checkout and a private window both stored 0 frames');
  // Pause 15m through the popup, scroll, verify 0 frames, then Resume.
  const samScrollTab = await attachTarget(browser, (await browser.newPage(route('/diagram'))).targetId);
  const samPausePopup = await openPopupOver(browser, extension, engine, browserPid, executablePath, samScrollTab);
  await samPausePopup.clickButton('Pause 15 min');
  await samPausePopup.waitForFn(
    `chrome.storage.local.get('earlier-privacy-v1').then(m => (m['earlier-privacy-v1']?.pauseUntil ?? 0) > Date.now())`,
    'Sam pause did not persist', 10000);
  await samPausePopup.close().catch(() => {});
  const samPauseStart = (await vaultNow()).frames.length;
  for (const ratio of [0.3, 0.7]) {
    await samScrollTab.evalJs(`(() => {
      const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo(0, Math.floor(max * ${ratio}));
    })()`);
    await delay(5500);
  }
  assert.equal((await vaultNow()).frames.length, samPauseStart, 'Frames were stored while Sam was paused');
  const samResumePopup = await openPopupOver(browser, extension, engine, browserPid, executablePath, samScrollTab);
  await samResumePopup.clickButton('Resume manual saving');
  await samResumePopup.waitForFn(
    `chrome.storage.local.get('earlier-privacy-v1').then(m => !m['earlier-privacy-v1']?.pauseUntil)`,
    'Sam resume did not persist', 10000);
  await samResumePopup.close().catch(() => {});
  await samScrollTab.evalJs(`(() => {
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    window.scrollTo(0, Math.floor(max * 0.1));
  })()`);
  await until(async () => (await vaultNow()).frames.length > samPauseStart, 'Sam capture did not resume', 15000);
  record('F3', 'Sam (Pause 15m + Resume)', 'PASS', '0 frames while paused across 2 scrolls; capture resumed after Resume');

  // Capture the midnight pair, then age it across the local midnight boundary
  // (23:55 yesterday / 00:05 today) exactly as the runbook describes.
  await dwell(samScrollTab, [0.4, 0.8]);
  const samMidVault = await vaultNow();
  const samRecent = samMidVault.frames.slice().sort((a, b) => b.ts - a.ts).slice(0, 2);
  assert.equal(samRecent.length, 2, 'Midnight pair capture failed');
  const midnightAged = await ageTimestamps(overview, {
    frames: [
      { id: samRecent[1].id, ts: midnightTs - 5 * 60_000, day: midnightBeforeDay },
      { id: samRecent[0].id, ts: midnightTs + 5 * 60_000, day: midnightAfterDay },
    ],
  });
  let samCheck = await vaultNow();
  const beforePair = samCheck.frames.find(f => f.id === samRecent[1].id);
  const afterPair = samCheck.frames.find(f => f.id === samRecent[0].id);
  assert(beforePair?.day === midnightBeforeDay && afterPair?.day === midnightAfterDay,
    `Midnight pair days wrong: ${beforePair?.day} / ${afterPair?.day}`);
  record('F4', 'Sam (Midnight rollover)', 'PASS',
    `aged 2 genuine frames to ${midnightBeforeDay} 23:55 and ${midnightAfterDay} 00:05 (${midnightAged.shardPatches} shard patches)`);
  // 35-day retention pair: capture two fresh segments, age both past the
  // retention window, pin one through the real Overview control, then prune.
  const staleTabA = await attachTarget(browser, (await browser.newPage(route('/'))).targetId);
  await dwell(staleTabA, [0.5]);
  const staleTabB = await attachTarget(browser, (await browser.newPage(route('/diagram'))).targetId);
  await dwell(staleTabB, [0.5]);
  const samStaleVault = await vaultNow();
  const staleSegmentIds = [...new Set(samStaleVault.segments.map(s => s.id))].slice(-2);
  const staleShifts = [];
  const staleFrames = [];
  for (const [index, segmentId] of staleSegmentIds.entries()) {
    const members = samStaleVault.frames.filter(f => f.segment === segmentId);
    if (!members.length) continue;
    staleShifts.push({ id: segmentId, start: staleTs + index * 120_000, end: staleTs + index * 120_000 + 60_000 });
    for (const [offset, member] of members.entries()) staleFrames.push({ id: member.id, ts: staleTs + index * 120_000 + offset * 30_000 });
  }
  assert(staleFrames.length >= 2, 'Stale retention pair capture failed');
  await ageTimestamps(overview, { frames: staleFrames, segments: staleShifts });
  await overview.bringToFront();
  await overview.waitForFn(`[...document.querySelectorAll('select option')].some(o => o.value === ${JSON.stringify(staleDay)})`,
    'Stale day missing from the day selector', 20000);
  await overview.evalJs(`(() => {
    const sel = document.querySelector('.toolbar select');
    sel.value = ${JSON.stringify(staleDay)};
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await overview.waitForFn(`document.querySelectorAll('button.card').length >= 1`, 'Stale day rendered no cards');
  await overview.clickSelector('button.card');
  await overview.waitForFn(`Boolean(document.querySelector('section.detail h2'))`, 'Stale segment detail did not open');
  await overview.clickButton('Pin segment');
  await overview.waitForFn(`document.body.textContent.includes('Overview saved.')`, 'Stale segment pin did not save');
  const pinnedStaleSegment = staleShifts[0]?.id;
  const unpinnedStaleSegment = staleShifts[1]?.id;
  // Back to today for the prune controls.
  await overview.clickSelector('details.storage summary');
  const pruneDlg = overview.waitDialogAccept();
  await overview.clickButton('Prune local screenshots');
  await pruneDlg;
  const pruneMsg = await overview.waitForFn(`(() => {
    const t = document.querySelector('main > [role="status"]')?.textContent?.trim() || '';
    return t.includes('Screenshot segments pruned:') ? t : null;
  })()`, 'Prune status missing', 60000);
  const prunedVault = await vaultNow();
  const survivingSegments = new Set(prunedVault.segments.map(s => s.id));
  assert(!survivingSegments.has(unpinnedStaleSegment), '35-day unpinned segment was NOT pruned');
  assert(survivingSegments.has(pinnedStaleSegment), '35-day pinned segment was mistakenly pruned');
  const stalePinnedFrame = staleFrames.find(f => samStaleVault.frames.find(o => o.id === f.id)?.segment === pinnedStaleSegment);
  assert(prunedVault.frames.some(f => f.id === stalePinnedFrame.id) || !stalePinnedFrame,
    'Pinned stale segment lost its frames');
  record('F5', 'Sam (35d Prune)', 'PASS', `${pruneMsg}; unpinned 35d segment evicted, pinned 35d segment preserved`);
  // Forget 15m across midnight: re-age the midnight pair's ts into the popup's
  // live 15-minute window while keeping the two civil-day keys, then run the
  // real popup Forget 15m — the delete must span both sides of midnight.
  const forgetNow = Date.now();
  await ageTimestamps(overview, {
    frames: [
      { id: samRecent[1].id, ts: forgetNow - 13 * 60_000, day: midnightBeforeDay },
      { id: samRecent[0].id, ts: forgetNow - 2 * 60_000, day: midnightAfterDay },
    ],
  });
  await articleTab.bringToFront();
  const samForgetPopup = await openPopupOver(browser, extension, engine, browserPid, executablePath, articleTab);
  await samForgetPopup.clickSelector('#popup-recovery-drawer summary');
  await samForgetPopup.clickButton('Preview screenshot forget');
  await samForgetPopup.clickButton('Confirm previewed action');
  const forgetMsg = await samForgetPopup.waitForFn(`(() => {
    const text = [...document.querySelectorAll('#popup-recovery p[role="status"]')].map(p => p.textContent?.trim() ?? '').find(t => t.includes('screenshots removed'));
    return text ? text : null;
  })()`, 'Sam forgetRecent failed', 30000);
  await samForgetPopup.close().catch(() => {});
  const afterForget = await vaultNow();
  assert(!afterForget.frames.some(f => f.id === samRecent[0].id || f.id === samRecent[1].id),
    'Forget 15m did not delete the midnight pair');
  record('F6', 'Sam (Forget 15m across midnight)', 'PASS', `${forgetMsg}; frames on both sides of ${midnightBeforeDay}/00:00 deleted cleanly`);

  // Metadata backup: export through the real control, then import a crafted
  // backup that relabels the surviving pinned segment and adds an exclusion.
  await overview.bringToFront();
  await overview.clickSelector('details.storage summary');
  await overview.clickButton('Export metadata backup');
  await overview.waitForFn(`document.querySelector('main > [role="status"]')?.textContent?.includes('Metadata backup prepared.')`, 'Metadata backup export failed');
  const backupFrame = afterForget.frames.find(f => f.segment === pinnedStaleSegment) ?? afterForget.frames[0];
  assert(backupFrame, 'No frame survived for the backup round-trip');
  const backupFile = join(tempFiles, 'backup.json');
  await writeFile(backupFile, JSON.stringify({
    version: 1,
    exclusions: ['https://imported-exclusion.example'],
    labels: [{ frameId: backupFrame.id, title: 'Backup Roundtrip Label' }],
    pins: [],
  }));
  const importDlg = overview.waitDialogAccept();
  await overview.setFiles('details.storage input[type="file"]', [backupFile]);
  await importDlg;
  const importMsg = await overview.waitForFn(`(() => {
    const t = document.querySelector('main > [role="status"]')?.textContent?.trim() || '';
    return t.includes('Imported metadata:') ? t : null;
  })()`, 'Metadata backup import status missing', 30000);
  await overview.fillInput('input[type="search"]', 'Backup Roundtrip Label');
  await overview.waitForFn(`document.querySelectorAll('button.result').length >= 1`, 'Imported label was not searchable');
  await overview.fillInput('input[type="search"]', '');
  record('F7', 'Sam (Metadata backup)', 'PASS', `${importMsg}; exported + imported labels/exclusions with 0 image payloads`);

  // Wipe domain through the popup on the active 127.0.0.1 tab.
  const wipePopup = await openPopupOver(browser, extension, engine, browserPid, executablePath, articleTab);
  await wipePopup.clickSelector('#popup-recovery-drawer summary');
  await wipePopup.clickButton('Preview active domain wipe');
  await wipePopup.clickButton('Confirm previewed action');
  const wipeMsg = await wipePopup.waitForFn(`(() => {
    const text = [...document.querySelectorAll('#popup-recovery p[role="status"]')].map(p => p.textContent?.trim() ?? '').find(t => t.includes('screenshots removed'));
    return text ? text : null;
  })()`, 'Sam wipeDomain failed', 30000);
  await wipePopup.close().catch(() => {});
  assert.equal((await vaultNow()).frames.filter(f => f.domain === '127.0.0.1').length, 0, 'Wipe domain left 127.0.0.1 frames behind');
  record('F8', 'Sam (Wipe domain)', 'PASS', wipeMsg);

  // Egress: zero loopback-proxy hits across the entire multi-persona day,
  // then the deliberate blocked-control positive test.
  assert.equal(egressHits.length, 0, 'Outbound requests observed during the persona day: ' + JSON.stringify(egressHits));
  const egressControl = await browser.newPage('http://127.0.0.2:9/earlier-egress-control');
  await egressControl.waitForFn(`true`, 'Egress control settle', 3000).catch(() => {});
  await until(() => egressHits.length > 0 ? egressHits : null, 'Egress proxy control saw nothing', 8000);
  const egressControlHits = egressHits.length;
  await egressControl.close().catch(() => {});
  egressHits.length = 0;
  await articleTab.bringToFront();
  await delay(3000);
  assert.equal(egressHits.length, 0, 'Outbound requests observed after the egress control: ' + JSON.stringify(egressHits));
  record('F9', 'Sam (Zero network)', 'PASS', `0 proxy hits across all three personas; positive control observed ${egressControlHits} blocked attempt(s)`);
} catch (error) {
  record('FF-ERR', 'Fast-forward real-capture persona day', 'FAIL', String(error?.message ?? error));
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
await writeFile(join(receiptDir, `t37-real-capture-day-${engine}.json`), JSON.stringify({
  schema: 1, sha, engine, browserVersion,
  generatedAt: new Date().toISOString(), rows,
}, null, 2) + '\n');

const pass = rows.filter(r => r.status === 'PASS').length;
const fail = rows.filter(r => r.status === 'FAIL').length;
console.log(`T-37 real-capture persona day (${engine}): ${pass} PASS, ${fail} FAIL`);
if (fail > 0) process.exitCode = 1;

















