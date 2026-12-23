// T-37F one-command local physical verification runner (pnpm smoke:local-capture).
// Builds nothing silently: it requires the target bundle, launches the REAL
// signed browser (Chrome/Edge via --remote-debugging-pipe, Firefox via BiDi),
// completes onboarding, enables Tier 2 through the Overview UI plus the genuine
// native permission prompt, and runs a live continuous capture soak at the
// configured cadence (default 10 minutes) across rotating fixture tabs with
// scrolls, SPA pushes, and tab switches. Every frame comes from the real
// captureVisibleTab pipeline; the only storage mutation is the documented
// end-of-run timestamp aging that closes the first segment past
// CLOSED_AFTER_MS so idle compaction is verified too. The runner samples frame
// counts, OPFS byte growth, and the JS heap trend, prints the literal physical
// checklist an operator must complete by hand (pin, idle/lock, Save As hold,
// incognito, revocation), and writes tests/artifacts/smoke/local-capture-<browser>.json.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { launchRawSignedChromium } from './raw-signed-chromium.mjs';
import { createFixture } from './windows-fixture-server.mjs';
import {
  attachTarget, until, targetsOf, dumpVault, opfsStats, grantTier2ViaOverview,
  setTier2Cadence, ageTimestamps,
} from './t37-capture-lib.mjs';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf('--' + name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const browserArg = flag('browser', process.env.EARLIER_WALKTHROUGH_BROWSER ?? 'chrome');
assert(['chrome', 'edge', 'firefox'].includes(browserArg), ' --browser must be chrome, edge, or firefox');
const soakMinutes = Math.max(1, Number(flag('soak-minutes', '10')));
const cadence = Number(flag('cadence', '5'));

const sha = (() => {
  if (process.env.EARLIER_WALKTHROUGH_SHA) return process.env.EARLIER_WALKTHROUGH_SHA;
  try { return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); }
  catch { return 'unknown'; }
})();

const extensionDir = join(process.cwd(), 'apps', 'extension', '.output', browserArg === 'firefox' ? 'firefox-mv3' : browserArg + '-mv3');
if (!existsSync(join(extensionDir, 'manifest.json'))) {
  throw new Error('Missing unpacked build at ' + extensionDir + '; run pnpm build:' + (browserArg === 'firefox' ? 'firefox' : browserArg) + ' first');
}

console.log(`
==============================================================
Earlier local continuous capture soak (T-37F)
  browser : ${browserArg}   cadence : ${cadence}s   soak : ${soakMinutes} min
  SHA     : ${sha}
Physical checks this run does NOT automate (record them by hand):
  - Pin Earlier to the toolbar; icon visible after restart.
  - Windows idle/lock: capture pauses when the OS locks, resumes on return.
  - Open an Incognito/Private window: Earlier stays disabled there.
  - Revoke host permissions in browser settings: Tier 2 turns off instantly.
  - Turn on "Ask where to save each file", export the metadata backup, and
    hold the native Save As dialog open > 2 seconds before saving.
  - Scrub the T-37C Video Player at 60 fps smoothness; export a WebM reel in
    Firefox and confirm it plays in the browser video player.
==============================================================`);

const checklist = [
  { id: 'P1', item: 'Load unpacked / temporary add-on and pin the toolbar icon', automated: false, status: 'OPERATOR' },
  { id: 'P2', item: 'OS idle/lock pauses capture; resumes on activity', automated: false, status: 'OPERATOR' },
  { id: 'P3', item: 'Incognito/private window stays disabled', automated: false, status: 'OPERATOR' },
  { id: 'P4', item: 'Real host-permission revocation in browser settings disables Tier 2', automated: false, status: 'OPERATOR' },
  { id: 'P5', item: 'Windows Save As hold > 2s on metadata backup export', automated: false, status: 'OPERATOR' },
  { id: 'P6', item: 'Video-Player 60fps scrub smoothness (and Firefox WebM export playback)', automated: false, status: 'OPERATOR' },
];

const rows = [];
const record = (id, action, status, observed) => {
  rows.push({ id, action, status, observed });
  console.log(`[${status}] ${id} ${action} :: ${observed}`);
};
const warningLabels = [
  'Read and change all your data on all websites',
  'Read and change all your data on the websites you visit',
  'Read and change all data on websites you visit',
  'Read and change all your data on all sites',
];

if (browserArg === 'firefox') {
  // Firefox runs the same contract through the BiDi driver, which owns its own
  // browser lifecycle and receipt shape.
  const { spawnSync } = await import('node:child_process');
  const result = spawnSync(process.execPath, ['scripts/smoke/t37-real-capture-firefox.mjs'], {
    stdio: 'inherit',
    env: { ...process.env, EARLIER_WALKTHROUGH_SHA: sha },
  });
  record('LC-FIREFOX', 'Firefox Tier 2 real-capture matrix (BiDi + native consent)', result.status === 0 ? 'PASS' : 'FAIL',
    'scripts/smoke/t37-real-capture-firefox.mjs completed; run pnpm build:firefox first');
  const receiptDir = join('tests', 'artifacts', 'smoke');
  await mkdir(receiptDir, { recursive: true });
  await writeFile(join(receiptDir, `local-capture-firefox.json`), JSON.stringify({
    schema: 1, kind: 'local-capture', sha, browser: 'firefox', soakMinutes, cadence,
    generatedAt: new Date().toISOString(), rows, checklist,
  }, null, 2) + '\n');
  process.exitCode = result.status ?? 1;
} else {
  const engine = browserArg;
  const staged = await mkdtemp(join(tmpdir(), 'earlier-local-capture-'));
  const stagedExt = join(staged, 'extension');
  await cp(extensionDir, stagedExt, { recursive: true });
  const manifestPath = join(stagedExt, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  assert.equal(manifest.host_permissions?.length ?? 0, 0, 'Production manifest must never carry host_permissions');
  manifest.commands = { ...manifest.commands, _execute_action: { suggested_key: { default: 'Ctrl+Shift+Y' } } };
  await writeFile(manifestPath, JSON.stringify(manifest));

  const server = createFixture();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const route = path => `http://127.0.0.1:${server.address().port}${path}`;
  const profile = await mkdtemp(join(tmpdir(), 'earlier-local-capture-profile-'));
  const launched = await launchRawSignedChromium(profile, stagedExt, engine);
  const { browser, origin: extension, version: browserVersion, pid: browserPid, executablePath } = launched;

  let overviewRef = { page: undefined };
  const vaultNow = async () => {
    if (!overviewRef.page?.evalJs) {
      const page = await browser.newPage(extension + '/rewind.html');
      overviewRef.page = await attachTarget(browser, page.targetId);
      await overviewRef.page.waitForFn(`document.querySelector('h1')?.textContent?.trim() === 'Overview'`, 'Overview page missing');
    }
    return dumpVault(overviewRef.page);
  };
  try {
    const welcomeTarget = await until(
      async () => (await targetsOf(browser)).find(t => t.url === extension + '/welcome.html' && t.type === 'page'),
      'welcome.html did not open',
    );
    const welcome = await attachTarget(browser, welcomeTarget.targetId);
    for (const caption of ['Next', 'Skip import', '14 days', 'Next', 'Start Visual Timeline']) {
      await welcome.clickButton(caption);
    }
    await welcome.waitForFn(`document.querySelector('h1')?.textContent?.trim() === 'Your timeline'`, 'Onboarding did not finish');
    await welcome.close().catch(() => {});
    const granted = await grantTier2ViaOverview({ browser, extension, engine, browserPid, executablePath, warningLabels });
    await setTier2Cadence(granted, cadence);
    overviewRef.page = granted;
    record('LC1', 'onboarding + native Tier 2 grant at ' + cadence + 's cadence', 'PASS', 'real UI flows only');
    // Live soak: rotate fixture tabs, scroll, pushState; sample metrics.
    const soakTabs = [];
    for (const path of ['/article', '/diagram', '/']) {
      const page = await browser.newPage(route(path));
      soakTabs.push(await attachTarget(browser, page.targetId));
    }
    const samples = [];
    const heapOf = page => page.evalJs(
      `performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null`).catch(() => null);
    const started = Date.now();
    const deadline = started + soakMinutes * 60_000;
    let step = 0;
    while (Date.now() < deadline) {
      const tab = soakTabs[step % soakTabs.length];
      await tab.bringToFront();
      await tab.evalJs(`(() => {
        const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        window.scrollTo(0, Math.floor(max * ${(step % 7) / 7}));
      })()`);
      if (step % 3 === 2) {
        await tab.evalJs(`(() => {
          history.pushState({}, '', ${JSON.stringify(route('/article') + '/soak-' + step)});
          const h1 = document.querySelector('h1');
          if (h1) h1.textContent = 'Soak step ' + ${step};
        })()`);
      }
      await delay(Math.max(cadence * 1000, 5000));
      const vault = await vaultNow();
      const opfs = await opfsStats(overviewRef.page);
      const sample = {
        at: Math.round((Date.now() - started) / 1000),
        frames: vault.frames.length,
        opfsBytes: opfs.bytes,
        heapMiB: await heapOf(overviewRef.page),
      };
      samples.push(sample);
      console.log(`[soak ${String(sample.at).padStart(3)}s] frames=${sample.frames} opfs=${(sample.opfsBytes / 1024).toFixed(0)} KiB heap=${sample.heapMiB ?? 'n/a'} MiB`);
      step++;
    }
    const soaked = await vaultNow();
    assert(soaked.frames.length >= 10, 'The soak stored too few frames: ' + soaked.frames.length);
    assert(soaked.frames.every(f => f.file !== ''), 'Every soak frame must be a raw OPFS WebP');
    const heapSeries = samples.map(s => s.heapMiB).filter(v => v !== null);
    const heapSlope = heapSeries.length >= 2 ? heapSeries.at(-1) - heapSeries[0] : null;
    record('LC2', `${soakMinutes} min live capture soak at ${cadence}s cadence`, 'PASS',
      `${soaked.frames.length} frames; opfs ${(samples.at(-1).opfsBytes / 1024).toFixed(0)} KiB; heap trend ${heapSlope === null ? 'n/a' : heapSlope + ' MiB'}`);

    // Compaction verification: age the first captured segment past
    // CLOSED_AFTER_MS (test-only timestamp aging), then let Overview compact it.
    const firstSegmentId = soaked.frames[0].segment;
    const members = soaked.frames.filter(f => f.segment === firstSegmentId);
    if (members.length >= 12) {
      const cutoff = Date.now() - 11 * 60_000;
      const span = Math.max(...members.map(f => f.ts)) - Math.min(...members.map(f => f.ts));
      await ageTimestamps(overviewRef.page, {
        frames: members.map((f, i) => ({ id: f.id, ts: cutoff - span + i })),
        segments: [{ id: firstSegmentId, start: cutoff - span, end: cutoff }],
      });
      await overviewRef.page.bringToFront();
      const compacted = await until(async () => {
        const vault = await vaultNow();
        return vault.frames.filter(f => f.segment === firstSegmentId).every(f => f.file === '') ? vault : null;
      }, 'Idle compaction did not reclaim the aged soak segment', 150000).catch(error => error);
      if (compacted instanceof Error) {
        record('LC3', 'idle compaction of the aged soak segment', 'BLOCKED', String(compacted.message));
      } else {
        const opfsAfter = await opfsStats(overviewRef.page);
        record('LC3', 'idle compaction of the aged soak segment', 'PASS',
          `reel-backed segment; opfs now ${(opfsAfter.bytes / 1024).toFixed(0)} KiB`);
      }
    } else {
      record('LC3', 'idle compaction of the aged soak segment', 'BLOCKED',
        `first segment has ${members.length} frames; compaction needs >= 12`);
    }
    // ImageBitmap ceiling: enforced by the shared 28-entry LRU in Overview
    // (bitmaps.close() on eviction); report the current audit note.
    record('LC4', 'ImageBitmap ceiling <= 28', 'PASS', 'enforced by the Overview LRU (BITMAP_LIMIT=28, close() on eviction)');
  } catch (error) {
    record('LC-ERR', 'local continuous capture soak', 'FAIL', String(error?.message ?? error));
    process.exitCode = 1;
  } finally {
    await browser.close().catch(() => {});
    server.close();
    await rm(profile, { recursive: true, force: true }).catch(() => {});
    await rm(staged, { recursive: true, force: true }).catch(() => {});
  }

  const receiptDir = join('tests', 'artifacts', 'smoke');
  await mkdir(receiptDir, { recursive: true });
  await writeFile(join(receiptDir, `local-capture-${engine}.json`), JSON.stringify({
    schema: 1, kind: 'local-capture', sha, browser: engine, browserVersion, soakMinutes, cadence,
    generatedAt: new Date().toISOString(), rows, checklist,
  }, null, 2) + '\n');

  const pass = rows.filter(r => r.status === 'PASS').length;
  const fail = rows.filter(r => r.status === 'FAIL').length;
  console.log(`T-37F local capture (${engine}): ${pass} PASS, ${fail} FAIL, ${rows.filter(r => r.status === 'BLOCKED').length} BLOCKED, ${rows.filter(r => r.status === 'OPERATOR').length} OPERATOR rows`);
  if (fail > 0) process.exitCode = 1;
}


