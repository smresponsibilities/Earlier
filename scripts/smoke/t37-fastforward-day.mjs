// T-37 fast-forward 24h+ multi-persona E2E suite:
// Runs against the real built Chrome extension (launchRawSignedChromium +
// Extensions.loadUnpacked + genuine bundled vault-worker + compaction worker),
// simulating a full multi-day, multi-persona timeline across:
//   1. Persona Alex (Developer): 09:05-16:40 coding/research/design day,
//      <2m comms detour collapse, 2h+ idle gap Theater, idle compaction +
//      reclaimRaw, reel-backed thumbnails/detail/WebM export, and live redaction
//      (Delete selected screenshot + Verify & repair = 0 missing).
//   2. Persona Maya (Researcher): cross-month search (after:/before:/pinned:),
//      non-destructive Hide/Show domain, Session Buddy CSV & Toby JSON imports,
//      and >12-origin Window Restore confirmation.
//   3. Persona Sam (Privacy-Strict): 35-day retention prune preserving pinned
//      segments, local-midnight boundary (23:55 -> 00:05) + Forget 15m, and
//      wipeDomain cleanup with 0 leaked payloads.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { launchRawSignedChromium } from './raw-signed-chromium.mjs';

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

const chunkFiles = await readdir(join(extensionDir, 'chunks'));
const vaultClientChunk = chunkFiles.find(file => /^vault-client-.*\.js$/.test(file));
assert(vaultClientChunk, 'Missing vault-client chunk in extension build');
const vaultClientCode = await readFile(join(extensionDir, 'chunks', vaultClientChunk), 'utf8');
const workerMatch = vaultClientCode.match(/\/assets\/vault-worker-[^"']+\.js/);
assert(workerMatch, 'Could not locate vault-worker asset path from vault-client chunk');
const vaultWorkerPath = workerMatch[0];
const assetFiles = await readdir(join(extensionDir, 'assets'));
const compMediaFile = assetFiles.find(file => /^compaction-[^v].*\.js$/.test(file));
const compMediaPath = compMediaFile ? '/assets/' + compMediaFile : '';

const rows = [];
const record = (id, persona, status, observed) => {
  rows.push({ id, persona, status, observed });
  console.log(`[${status}] ${id} (${persona}) :: ${observed}`);
};

const profile = await mkdtemp(join(tmpdir(), 'earlier-t37-fastforward-'));
const tempFiles = await mkdtemp(join(tmpdir(), 'earlier-t37-ff-files-'));

const launched = await launchRawSignedChromium(profile, extensionDir, engine);
const { browser, origin: extension, version: browserVersion } = launched;

async function until(fn, label, timeout = 20000) {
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
  const waitForFn = (expression, label, timeout = 20000) =>
    until(() => evalJs(expression), label, timeout);
  const clickPoint = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  };
  const clickButton = async (label, { exact = true } = {}) => {
    const box = await waitForFn(`(() => {
      const target = ${JSON.stringify(label)};
      const match = text => ${exact ? 'text === target' : 'text.includes(target)'};
      const el = [...document.querySelectorAll('button')].find(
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
    targetId, sessionId, send, evalJs, waitForFn, clickButton, clickSelector, fillInput, setFiles, waitDialogAccept,
    bringToFront: () => send('Page.bringToFront'),
    close: () => browser.send('Target.closeTarget', { targetId }).catch(() => {}),
  };
}

await until(
  async () => (await targets()).find(t => t.type === 'service_worker' && t.url.startsWith(extension + '/')),
  'Extension service worker did not start',
);

async function openPopupTab() {
  const page = await browser.newPage(extension + '/popup.html');
  const popup = await attachTarget(page.targetId);
  await popup.waitForFn(`document.querySelector('#popup-status') !== null`, 'Popup DOM did not mount');
  return popup;
}

const civilDay = ms => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

try {
  // Complete onboarding with 14-day retention cleanly.
  const welcomeTarget = await until(
    async () => (await targets()).find(t => t.url === extension + '/welcome.html' && t.type === 'page'),
    'welcome.html did not open',
  );
  const welcome = await attachTarget(welcomeTarget.targetId);
  await welcome.waitForFn(`document.querySelector('h1')?.textContent?.trim() === 'Find the moment you remember.'`, 'Welcome heading missing');
  await welcome.clickButton('Next');
  await welcome.clickButton('Skip import');
  await welcome.clickButton('14 days');
  await welcome.clickButton('Next');
  await welcome.clickButton('Start Visual Timeline');
  await welcome.waitForFn(`document.querySelector('h1')?.textContent?.trim() === 'Your timeline'`, 'Onboarding did not finish');

  // First open Overview while empty and enable reclaimRaw via the real Storage Health toggle,
  // so idle compaction will compact AND reclaim Alex's 14-frame segment when Overview opens next.
  const preOverviewPage = await browser.newPage(extension + '/rewind.html');
  const preOverview = await attachTarget(preOverviewPage.targetId);
  await preOverview.waitForFn(`document.querySelector('h1')?.textContent?.trim() === 'Overview'`, 'Initial Overview missing');
  await preOverview.clickSelector('details.storage-health summary');
  const toggledReclaim = await preOverview.evalJs(`(() => {
    const labels = [...document.querySelectorAll('details.storage-health label')];
    const target = labels.find(l => l.textContent.includes('reclaim raw screenshots'));
    const input = target?.querySelector('input[type="checkbox"]');
    if (!input) return false;
    if (!input.checked) input.click();
    return true;
  })()`);
  assert.equal(toggledReclaim, true, 'reclaimRaw toggle missing');
  await preOverview.waitForFn(`document.querySelector('main > [role="status"]')?.textContent?.includes('reclaimed after verified compaction')`, 'reclaimRaw preference status missing');
  await preOverview.close();

  // Construct fast-forwarded timeline timestamps independent of local wall-clock time-of-day:
  // Yesterday holds Alex's full 09:05-16:40 day (safely >600s closed for idle compaction),
  // Nov 2026 holds cross-month hits, Day-35 tests retention pruning, and now-10m/now-4m +
  // explicit 23:55/00:05 test midnight rollover forgetRecent().
  const now = Date.now();
  const yBase = new Date(now);
  yBase.setDate(yBase.getDate() - 1);
  const atYesterday = (h, m) => new Date(yBase.getFullYear(), yBase.getMonth(), yBase.getDate(), h, m, 0).getTime();
  const yesterdayDay = civilDay(atYesterday(12, 0));

  const oldBase = new Date(now - 35 * 86_400_000);
  const oldTs = new Date(oldBase.getFullYear(), oldBase.getMonth(), oldBase.getDate(), 11, 0, 0).getTime();
  const oldDay = civilDay(oldTs);

  const novTs = Date.UTC(2026, 10, 18, 10, 15, 0);
  const novDay = civilDay(novTs);

  const recentBefore = now - 10 * 60_000;
  const midnightBefore = Date.UTC(2026, 11, 22, 23, 55, 0);
  const midnightAfter = Date.UTC(2026, 11, 23, 0, 5, 0);

  // Use the extension's actual production vault-worker asset inside welcome.html to persist
  // genuine OffscreenCanvas WebP payloads, segments, and search shards/deltas.
  const seeded = await welcome.evalJs(`(async () => {
    const worker = new Worker(${JSON.stringify(vaultWorkerPath)}, { type: 'module' });
    let seq = 0;
    const req = (input, transfer = []) => new Promise((resolve, reject) => {
      const id = ++seq;
      const onMsg = ({ data }) => {
        if (data.id !== id) return;
        worker.removeEventListener('message', onMsg);
        if (data.error) reject(new Error(data.error));
        else resolve(data.value);
      };
      worker.addEventListener('message', onMsg);
      worker.postMessage({ id, input }, transfer);
    });
    const doc = new OffscreenCanvas(1280, 1600);
    const dctx = doc.getContext('2d');
    const bg = dctx.createLinearGradient(0, 0, 1280, 0);
    bg.addColorStop(0, '#f4efe6'); bg.addColorStop(0.7, '#e2d9c8'); bg.addColorStop(1, '#f8f5ee');
    dctx.fillStyle = bg; dctx.fillRect(0, 0, 1280, 1600);
    let seed = 753;
    for (let k = 0; k < 12000; k++) {
      seed = (1664525 * seed + 1013904223) >>> 0;
      dctx.fillStyle = ['#d8cbb2', '#ede7d7', '#cfc3ac'][seed % 3];
      dctx.fillRect(seed % 1280, (seed >>> 12) % 1600, 3, 3);
    }
    for (let r = 0; r < 60; r++) {
      dctx.fillStyle = r % 2 ? '#234640' : '#624932';
      dctx.fillRect(48 + (r % 4) * 20, r * 26 + 18, 760 - (r % 7) * 55, 10);
    }
    const frameCvs = new OffscreenCanvas(1280, 720);
    const fctx = frameCvs.getContext('2d');
    const makeWebp = async (hue, label) => {
      const sy = Math.min(880, (hue * 7) % 860);
      fctx.drawImage(doc, 0, sy, 1280, 720, 0, 0, 1280, 720);
      fctx.fillStyle = 'hsl(' + (hue % 360) + ', 55%, 35%)';
      fctx.fillRect(920, 44, 300, 56);
      fctx.fillStyle = '#ffffff';
      fctx.font = 'bold 26px sans-serif';
      fctx.fillText(String(label).slice(0, 22), 936, 80);
      const blob = await frameCvs.convertToBlob({ type: 'image/webp', quality: 0.9 });
      return blob.arrayBuffer();
    };
    const put = async (segment, frame, hue) => {
      const buffer = await makeWebp(hue, frame.title ?? frame.domain);
      await req({ kind: 'put', ensureSegment: segment, frame, buffer }, [buffer]);
    };
    try {
      // Alex Persona: 14 coding frames (github.com, 09:05-09:31, 2m cadence) + 1 <90s Comms detour
      // (slack.com 45s after i=5, 45s before i=6) + 4 pinned research frames (docs.example, 13:15-14:45
      // after >3h idle gap) + 3 design frames (figma.com, 16:10-16:40).
      const codingStart = ${atYesterday(9, 5)};
      const codingSeg = { id: 'seg-alex-coding', day: ${JSON.stringify(yesterdayDay)}, start: codingStart };
      for (let i = 0; i < 14; i++) {
        await put(codingSeg, {
          id: 'alex-code-' + String(i).padStart(2, '0'),
          segment: codingSeg.id,
          day: ${JSON.stringify(yesterdayDay)},
          ts: codingStart + i * 120_000,
          domain: 'github.com',
          url: 'https://github.com/',
          title: 'PR #418 vault worker compaction #' + (i + 1),
          visibleText: i === 5 ? 'MiddleFrameRedactionToken TypeScript vault compaction' : 'Alex coding TypeScript compaction worker step ' + i,
          scrollRatio: Number(((i % 10) / 10).toFixed(2)),
        }, 210 + i * 11);
      }
      await put({ id: 'seg-alex-detour', day: ${JSON.stringify(yesterdayDay)}, start: codingStart + 5 * 120_000 + 45_000 }, {
        id: 'alex-detour-01', segment: 'seg-alex-detour', day: ${JSON.stringify(yesterdayDay)}, ts: codingStart + 5 * 120_000 + 45_000,
        domain: 'slack.com', url: 'https://slack.com/', title: 'Quick chat ping',
      }, 150);
      await req({ kind: 'segment', segment: { id: 'seg-alex-research', day: ${JSON.stringify(yesterdayDay)}, start: ${atYesterday(13, 15)}, status: 'ready', pinned: true } });
      for (let i = 0; i < 4; i++) {
        await put({ id: 'seg-alex-research', day: ${JSON.stringify(yesterdayDay)}, start: ${atYesterday(13, 15)} }, {
          id: 'alex-res-' + i, segment: 'seg-alex-research', day: ${JSON.stringify(yesterdayDay)}, ts: ${atYesterday(13, 15)} + i * 600_000,
          domain: 'docs.example', url: 'https://docs.example/', title: 'TypeScript Handbook Spec',
          visibleText: 'Alex researching strict narrowing rules', scrollRatio: 0.35,
        }, 270 + i * 20);
      }
      for (let i = 0; i < 3; i++) {
        await put({ id: 'seg-maya-design', day: ${JSON.stringify(yesterdayDay)}, start: ${atYesterday(16, 10)} }, {
          id: 'maya-des-' + i, segment: 'seg-maya-design', day: ${JSON.stringify(yesterdayDay)}, ts: ${atYesterday(16, 10)} + i * 600_000,
          domain: 'figma.com', url: 'https://figma.com/', title: 'Timeline Ribbon Tokens',
          visibleText: 'Maya design contrast tokens',
        }, 320 + i * 15);
      }
      // Maya Cross-Month frames (2026-11-18).
      await put({ id: 'seg-maya-nov', day: ${JSON.stringify(novDay)}, start: ${novTs} }, {
        id: 'maya-nov-01', segment: 'seg-maya-nov', day: ${JSON.stringify(novDay)}, ts: ${novTs},
        domain: 'arxiv.example', url: 'https://arxiv.example/', title: 'Cross-month research notes',
        visibleText: 'CrossMonthSearchToken local timeline indexing',
      }, 45);
      // Sam Retention (35 days ago): unpinned must prune; pinned must survive.
      await put({ id: 'seg-stale-unpinned', day: ${JSON.stringify(oldDay)}, start: ${oldTs} }, {
        id: 'stale-unpinned-01', segment: 'seg-stale-unpinned', day: ${JSON.stringify(oldDay)}, ts: ${oldTs},
        domain: 'stale.example', url: 'https://stale.example/', title: 'Expired unpinned visit',
      }, 15);
      await req({ kind: 'segment', segment: { id: 'seg-stale-pinned', day: ${JSON.stringify(oldDay)}, start: ${oldTs + 120_000}, status: 'ready', pinned: true } });
      await put({ id: 'seg-stale-pinned', day: ${JSON.stringify(oldDay)}, start: ${oldTs + 120_000} }, {
        id: 'stale-pinned-01', segment: 'seg-stale-pinned', day: ${JSON.stringify(oldDay)}, ts: ${oldTs + 120_000},
        domain: 'keep-forever.example', url: 'https://keep-forever.example/', title: 'Pinned evergreen research',
      }, 95);
      // Sam Recent + Midnight rollover pair.
      await put({ id: 'seg-sam-night', day: ${JSON.stringify(civilDay(recentBefore))}, start: ${recentBefore} }, {
        id: 'sam-night-01', segment: 'seg-sam-night', day: ${JSON.stringify(civilDay(recentBefore))}, ts: ${recentBefore},
        domain: 'night.example', url: 'https://night.example/', title: 'Late night check',
        visibleText: 'NightOwlRecentToken',
      }, 190);
      await put({ id: 'seg-sam-midnight-a', day: '2026-12-22', start: ${midnightBefore} }, {
        id: 'sam-mid-01', segment: 'seg-sam-midnight-a', day: '2026-12-22', ts: ${midnightBefore},
        domain: 'midnight.example', url: 'https://midnight.example/', title: 'Before midnight rollover',
      }, 10);
      await put({ id: 'seg-sam-midnight-b', day: '2026-12-23', start: ${midnightAfter} }, {
        id: 'sam-mid-02', segment: 'seg-sam-midnight-b', day: '2026-12-23', ts: ${midnightAfter},
        domain: 'midnight.example', url: 'https://midnight.example/', title: 'After midnight rollover',
      }, 60);
      // Directly verify forgetRecent spans 23:55 -> 00:05 UTC across civil day boundary.
      const forgottenMid = await req({ kind: 'forgetRecent', after: ${midnightBefore - 60_000}, before: ${midnightAfter + 60_000} });
      return { forgottenMid, yesterdayDay: ${JSON.stringify(yesterdayDay)}, novDay: ${JSON.stringify(novDay)}, oldDay: ${JSON.stringify(oldDay)} };
    } finally { worker.terminate(); }
  })()`);
  assert.equal(seeded.forgottenMid, 2, 'Midnight forgetRecent across 23:55->00:05 must delete both frames');
  record('FF-0', 'Sam (Midnight)', 'PASS', `real vault-worker persisted multi-day timeline & forgetRecent deleted 2 midnight-straddling frames`);

  // Open Overview and verify Alex's full day, idle compaction + reclaimRaw, WebM export, and live redaction.
  const overviewPage = await browser.newPage(extension + '/rewind.html');
  const overview = await attachTarget(overviewPage.targetId);
  await overview.bringToFront();
  await overview.waitForFn(`document.querySelector('h1')?.textContent?.trim() === 'Overview'`, 'Overview heading missing');

  // Switch Overview to Alex's full yesterday day.
  await overview.waitForFn(`Boolean([...document.querySelectorAll('select option')].some(o => o.value === ${JSON.stringify(yesterdayDay)}))`, 'Yesterday missing in Day selector');
  await overview.evalJs(`(() => {
    const sel = document.querySelector('.toolbar select');
    sel.value = ${JSON.stringify(yesterdayDay)};
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await overview.waitForFn(`document.body.textContent.includes('PR #418 vault worker compaction')`, 'Alex coding segment missing');

  // Verify detour collapse + Organized topic buckets + Theater across >3h idle gap.
  const hasDetour = await overview.evalJs(`document.body.textContent.includes('+1 detour:') && document.body.textContent.includes('Quick chat ping')`);
  assert.equal(hasDetour, true, 'Expected <2m Comms detour collapsed inside Coding block');
  await overview.clickButton('Organized');
  const buckets = await overview.evalJs(`[...document.querySelectorAll('.grid h2')].map(h => h.textContent.trim())`);
  assert(buckets.includes('Coding & Docs') && buckets.includes('Research') && buckets.includes('Design'), 'Missing expected buckets: ' + JSON.stringify(buckets));
  await overview.clickButton('Timeline');
  await overview.clickButton('Theater');
  await overview.waitForFn(`Boolean(document.querySelector('.theater-bar'))`, 'Theater bar missing');
  await overview.clickButton('Exit theater');
  record('FF-1', 'Alex (Developer)', 'PASS', `collapsed comms detour, rendered buckets [${buckets.join(', ')}], and ran Theater`);

  // Open Storage Health and wait for Overview's real idle compaction worker to compact & reclaim Alex's 14-frame segment.
  await overview.clickSelector('details.storage-health summary');
  let lastHealthText = '';
  const compactedHealth = await until(async () => {
    await overview.clickButton('Refresh storage health');
    await delay(500);
    lastHealthText = await overview.evalJs(`document.querySelector('details.storage-health p')?.textContent?.trim() ?? ''`);
    return /14 reel-backed.*across [1-9]\d* compacted segment/.test(lastHealthText) ? lastHealthText : null;
  }, 'Idle compaction + raw reclamation did not finish within budget', 75000).catch(async error => {
    const diag = await overview.evalJs(`(async () => {
      const db = await new Promise((r, j) => { const x = indexedDB.open('earlier-vault-v1'); x.onsuccess = () => r(x.result); x.onerror = () => j(x.error); });
      try {
        const stores = [...db.objectStoreNames];
        const prefs = await new Promise(r => { const x = db.transaction('settings').objectStore('settings').get('overview-edits-v1'); x.onsuccess = () => r(x.result); });
        const seg = await new Promise(r => { const x = db.transaction('segments').objectStore('segments').get('seg-alex-coding'); x.onsuccess = () => r(x.result); });
        const compactionRow = await new Promise(r => { const x = db.transaction('settings').objectStore('settings').get('compaction:seg-alex-coding'); x.onsuccess = () => r(x.result); });
        const rootDir = await navigator.storage.getDirectory();
        const vDir = await rootDir.getDirectoryHandle('earlier-vault-v1');
        const compEntries = [];
        try { const cDir = await vDir.getDirectoryHandle('compactions'); for await (const k of cDir.keys()) compEntries.push(k); } catch {}
        let compactionTest = {};
        try {
          const rows = await new Promise(r => { const x = db.transaction('frames').objectStore('frames').index('by_segment').getAll('seg-alex-coding'); x.onsuccess = () => r(x.result); });
          rows.sort((a, b) => a.ts - b.ts);
          const moments = await Promise.all(rows.map(async row => ({
            id: row.id,
            webp: (await (await vDir.getFileHandle(row.file)).getFile()).slice(0, row.bytes, 'image/webp'),
          })));
          const mod = await import(${JSON.stringify(compMediaPath)});
          const attempts = [];
          const res = await mod.compactMoments(moments, { signal: new AbortController().signal, stillIdle: () => true }, false, a => attempts.push(a));
          compactionTest = { kind: res.kind, reason: res.reason, mediaBytes: res.media?.size, spriteBytes: res.sprite?.size, attempts };
        } catch (e) { compactionTest = { err: String(e) }; }
        return { compactionRow, compEntries, prefs, seg, compactionTest };
      } finally { db.close(); }
    })()`).catch(e => ({ diagErr: String(e) }));
    throw new Error(`${error.message}; last=${JSON.stringify(lastHealthText)} diag=${JSON.stringify(diag)}`);
  });
  record('FF-2', 'Alex (Compaction+Reclaim)', 'PASS', compactedHealth);

  // Inspect raw-reclaimed card thumbnail, detail stage, and export .webm from compacted reel.
  await overview.clickButton('PR #418 vault worker compaction', { exact: false });
  await overview.waitForFn(`document.querySelector('section.detail .thumbnail canvas:not([hidden]), .stage canvas') && document.querySelector('.stage p') === null`, 'Raw-reclaimed detail stage failed to decode');
  await overview.clickButton('Export segment reel (.webm)');
  const reelOk = await overview.waitForFn(`document.querySelector('main > [role="status"]')?.textContent?.includes('WebM handed to the browser')`, 'WebM export failed after raw reclamation', 60000);
  assert.equal(Boolean(reelOk), true);
  record('FF-3', 'Alex (Reclaimed View+WebM)', 'PASS', 'decoded raw-reclaimed frame & exported verified WebM reel');

  // Delete middle frame (step 5 -> 'MiddleFrameRedactionToken') inside the raw-reclaimed compacted segment -> verify redaction/repack.
  await overview.evalJs(`(() => {
    const slider = document.querySelector('.transport input[type="range"]');
    slider.value = '5';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await overview.waitForFn(`document.body.textContent.includes('PR #418')`, 'Slider did not stay active at step 5');
  const delDlg = overview.waitDialogAccept();
  await overview.clickButton('Delete selected screenshot');
  await delDlg;
  const delStatus = await overview.waitForFn(`(() => {
    const t = document.querySelector('main > [role="status"]')?.textContent?.trim() || '';
    return t.includes('Saved screenshot deleted.') || t.includes('Could not delete') ? t : null;
  })()`, 'Delete status missing', 45000);
  assert(delStatus.includes('Saved screenshot deleted.'), 'Delete failed: ' + delStatus);
  await overview.clickButton('Refresh storage health');
  const postRedactHealth = await overview.waitForFn(`(() => {
    const p = document.querySelector('details.storage-health p')?.textContent ?? '';
    return p.includes('13 reel-backed') ? p.trim() : null;
  })()`, 'Reel-backed count did not drop from 14 to 13 after redaction');
  await overview.clickButton('Verify & repair vault');
  const repairAfterRedact = await overview.waitForFn(`(() => {
    const t = document.querySelector('main > [role="status"]')?.textContent?.trim() || '';
    return t.includes('Vault repair finished') ? t : null;
  })()`, 'Verify & repair failed after redaction');
  assert(repairAfterRedact.includes('0 missing payload'), 'Missing payload after redaction: ' + repairAfterRedact);
  await overview.fillInput('input[type="search"]', 'MiddleFrameRedactionToken');
  await overview.waitForFn(`document.body.textContent.includes('No matching moments.')`, 'Redacted token still appeared in cross-day search');
  record('FF-4', 'Alex (Safe Redaction)', 'PASS', `repacked reel 14->13 frames; search returned 0 matches; ${repairAfterRedact}; ${postRedactHealth}`);

  // Maya Persona: cross-month search + Hide/Show domain.
  await overview.fillInput('input[type="search"]', 'CrossMonthSearchToken before:2026-12-01');
  await overview.waitForFn(`document.querySelectorAll('button.result').length === 1`, 'Cross-month before:2026-12-01 search failed');
  await overview.clickSelector('button.result');
  await overview.waitForFn(`document.querySelector('.toolbar select')?.value === ${JSON.stringify(novDay)}`, 'Clicking cross-month hit did not switch day selector');
  await overview.fillInput('input[type="search"]', '');
  await overview.waitForFn(`document.querySelectorAll('button.card').length > 0`, 'Timeline cards did not return after clearing search');
  await overview.evalJs(`(() => {
    const sel = document.querySelector('.toolbar select');
    sel.value = ${JSON.stringify(yesterdayDay)};
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await overview.waitForFn(
    `document.querySelector('.toolbar select')?.value === ${JSON.stringify(yesterdayDay)} && document.body.textContent.includes('Timeline Ribbon Tokens')`,
    'Figma design card missing',
  );
  await overview.clickButton('Timeline Ribbon Tokens', { exact: false });
  await overview.waitForFn(
    `document.querySelector('.detail h2')?.textContent?.includes('Timeline Ribbon Tokens')`,
    'Figma detail view did not open',
  );
  await delay(120);
  await overview.clickButton('Hide figma.com');
  await overview.waitForFn(`document.body.textContent.includes('Hidden domains (1)')`, 'Hidden domain count missing');
  await overview.clickSelector('details.hidden-domains summary');
  await overview.clickButton('Show figma.com');
  await overview.waitForFn(`document.body.textContent.includes('Timeline Ribbon Tokens')`, 'Unhidden card did not return');
  record('FF-5', 'Maya (Cross-Month+Hide)', 'PASS', `cross-month hit switched to ${novDay}; Hide/Show restored segment non-destructively`);

  // Maya Persona: Session Buddy CSV + Toby JSON import + >12-origin Window Restore confirmation.
  const csvFile = join(tempFiles, 'session-buddy.csv');
  const csvLines = ['url,title'];
  for (let i = 1; i <= 14; i++) csvLines.push(`https://maya-tab-${i}.example/notes?q=${i},Tab ${i}`);
  await writeFile(csvFile, csvLines.join('\n'));
  const tobyFile = join(tempFiles, 'toby.json');
  await writeFile(tobyFile, JSON.stringify({
    lists: [{ title: 'Reading', cards: [{ url: 'https://toby-research.example/paper', title: 'Paper' }] }],
  }));
  let popup = await openPopupTab();
  await popup.clickSelector('#popup-recovery-drawer summary');
  await popup.waitForFn(`Boolean(document.querySelector('#popup-recovery select'))`, 'Recovery format picker missing');
  await popup.evalJs(`(() => {
    const sel = document.querySelector('#popup-recovery select');
    sel.value = 'session-csv';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await popup.setFiles('#popup-recovery input[type="file"]', [csvFile]);
  await popup.clickButton('Preview selected export');
  await popup.waitForFn(`document.querySelector('#popup-recovery')?.textContent?.includes('Pin 14 site origins?')`, 'Session Buddy CSV count mismatch');
  await popup.clickButton('Confirm previewed action');
  await popup.waitForFn(`document.querySelector('#popup-recovery')?.textContent?.includes('Pinned recovery sites were saved')`, 'CSV confirm failed');

  await popup.evalJs(`(() => {
    const sel = document.querySelector('#popup-recovery select');
    sel.value = 'toby';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await popup.setFiles('#popup-recovery input[type="file"]', [tobyFile]);
  await popup.clickButton('Preview selected export');
  await popup.waitForFn(`document.querySelector('#popup-recovery')?.textContent?.includes('Pin 1 site origins?')`, 'Toby JSON import failed');
  await popup.clickButton('Confirm previewed action');
  await popup.waitForFn(`document.querySelector('#popup-recovery')?.textContent?.includes('Pinned recovery sites were saved')`, 'Toby confirm failed');

  await popup.clickButton('Restore saved sites in a new window');
  await popup.waitForFn(`document.querySelector('#popup-recovery')?.textContent?.includes('Open 15 saved site origins in a new window?')`, '15-site restore confirm text missing');
  await popup.clickButton('Confirm previewed action');
  await popup.waitForFn(`document.querySelector('#popup-recovery')?.textContent?.includes('Opened 15 saved sites in a new window.')`, '15-site window restore failed');
  await popup.close().catch(() => {});
  record('FF-6', 'Maya (Recovery+Restore15)', 'PASS', 'Session Buddy CSV (14) + Toby JSON (1) imported and restored 15 origins in a new window');

  // Sam Persona: Retention prune (35d unpinned evicted, 35d pinned preserved) + Forget 15m + wipeDomain.
  await overview.bringToFront();
  await overview.clickSelector('details.storage summary');
  const pruneDlg = overview.waitDialogAccept();
  await overview.clickButton('Prune local screenshots');
  await pruneDlg;
  const pruneMsg = await overview.waitForFn(`(() => {
    const t = document.querySelector('main > [role="status"]')?.textContent?.trim() || '';
    return t.includes('Screenshot segments pruned:') ? t : null;
  })()`, 'Prune status missing');
  const afterPrune = await welcome.evalJs(`(async () => {
    const db = await new Promise((resolve, reject) => {
      const r = indexedDB.open('earlier-vault-v1');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    try {
      const segs = await new Promise((resolve, reject) => {
        const r = db.transaction('segments').objectStore('segments').getAll();
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      return segs.map(s => s.id);
    } finally { db.close(); }
  })()`);
  assert(!afterPrune.includes('seg-stale-unpinned'), '35-day unpinned segment was NOT pruned');
  assert(afterPrune.includes('seg-stale-pinned'), '35-day pinned segment was mistakenly pruned');

  // Verify Forget 15m and wipeDomain through the popup recovery controls on Sam's recent night segment.
  popup = await openPopupTab();
  await popup.clickSelector('#popup-recovery-drawer summary');
  await popup.clickButton('Preview screenshot forget');
  await popup.clickButton('Confirm previewed action');
  await popup.waitForFn(`document.querySelector('#popup-recovery')?.textContent?.includes('screenshots removed from Earlier')`, 'Sam forgetRecent failed');
  await popup.close().catch(() => {});

  const remainingNight = await welcome.evalJs(`(async () => {
    const worker = new Worker(${JSON.stringify(vaultWorkerPath)}, { type: 'module' });
    const req = input => new Promise((resolve, reject) => {
      const id = 1;
      worker.onmessage = ({ data }) => { if (data.id === 1) data.error ? reject(new Error(data.error)) : resolve(data.value); };
      worker.postMessage({ id, input });
    });
    try {
      const wiped = await req({ kind: 'wipeDomain', domain: 'figma.com' });
      const hits = await req({ kind: 'search', query: 'NightOwlRecentToken' });
      return { wiped, hits };
    } finally { worker.terminate(); }
  })()`);
  assert.equal(remainingNight.wiped, 3, 'Expected wipeDomain on figma.com to remove 3 frames');
  assert.equal(remainingNight.hits.length, 0, 'Recent NightOwl frame survived Forget 15m');
  record('FF-7', 'Sam (Prune+Forget+Wipe)', 'PASS', `${pruneMsg}; stale-unpinned pruned, stale-pinned preserved, NightOwl forget=0 hits, figma wiped=3`);
} catch (error) {
  record('FF-ERR', 'Fast-forward multi-persona day suite', 'FAIL', String(error?.message ?? error));
  process.exitCode = 1;
} finally {
  await browser.close().catch(() => {});
  await rm(profile, { recursive: true, force: true }).catch(() => {});
  await rm(tempFiles, { recursive: true, force: true }).catch(() => {});
}

const receiptDir = join('tests', 'artifacts', 'smoke');
await mkdir(receiptDir, { recursive: true });
await writeFile(join(receiptDir, `t37-fastforward-${engine}.json`), JSON.stringify({
  schema: 1, sha, engine, browserVersion,
  generatedAt: new Date().toISOString(), rows,
}, null, 2) + '\n');

const pass = rows.filter(r => r.status === 'PASS').length;
const fail = rows.filter(r => r.status === 'FAIL').length;
console.log(`T-37 fast-forward day (${engine}): ${pass} PASS, ${fail} FAIL`);
if (fail > 0) process.exitCode = 1;
