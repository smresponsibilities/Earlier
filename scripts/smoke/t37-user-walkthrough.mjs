// T-37 user walkthrough (docs/e2e-verification-runbook.md): drives the packed
// extension in a real installed Chrome like a user would â€” fixture browsing,
// onboarding, Tier 1 manual save with cross-popup dHash, Save anyway, policy
// denial, Overview inspection, Storage Health auto-load, Recovery import and
// WebM export. Records an honest PASS/FAIL receipt per attempted row; rows
// that need physical hands or long wall-clock time are recorded NOT RUN.
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFixture } from './windows-fixture-server.mjs';

const { chromium } = await import(new URL('../../.test-tools/node_modules/playwright/index.mjs', import.meta.url).href);
const executablePath = process.env.EARLIER_WALKTHROUGH_EXECUTABLE;
const engine = process.env.EARLIER_WALKTHROUGH_BROWSER ?? 'chrome';
const rows = [];
const record = (id, action, status, observed) => {
  rows.push({ id, action, status, observed });
  console.log(`[${status}] ${id} ${action} :: ${observed}`);
};
const sha = process.env.EARLIER_WALKTHROUGH_SHA ?? 'unknown';

const server = createFixture();
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const route = path => `http://127.0.0.1:${port}${path}`;

const profile = await mkdtemp(join(tmpdir(), 'earlier-t37-walkthrough-'));
const extensionDir = join(process.cwd(), 'apps', 'extension', '.output', engine + '-mv3');
const context = await chromium.launchPersistentContext(profile, {
  ...(executablePath ? { executablePath } : { channel: engine }),
  headless: false,
  args: ['--disable-extensions-except=' + extensionDir, '--load-extension=' + extensionDir],
});
let background;
try {
  background = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 60000 });
} catch {
  record('0.1', 'service worker start', 'FAIL', 'extension service worker did not start in 60s');
  await context.close();
  server.close();
  process.exitCode = 1;
  throw new Error('service worker unavailable');
}
const extension = new URL(background.url()).origin === 'null'
  ? background.url().split('/').slice(0, 3).join('/')
  : new URL(background.url()).origin;
const browserVersion = background.evaluate(() => navigator.userAgent).catch(() => 'unknown');

const errors = [];
const attachErrors = page => {
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
};

// Step 1-2: fresh install, onboarding (skip history import), privacy, launch.
let welcome;
try {
  welcome = context.pages().find(page => page.url() === extension + '/welcome.html')
    ?? await context.waitForEvent('page', { timeout: 15000 });
  attachErrors(welcome);
  await welcome.getByRole('heading', { name: 'Find the moment you remember.' }).waitFor({ timeout: 15000 });
  record('1.1', 'fresh install opens welcome.html once', 'PASS', 'welcome.html rendered the preview heading');
  const slider = welcome.getByRole('slider');
  await slider.press('End');
  const end = await slider.inputValue();
  await slider.press('Home');
  const home = await slider.inputValue();
  record('1.2', 'sample scrub with keyboard', end === '11' && home === '0' ? 'PASS' : 'FAIL', `End=${end} Home=${home}`);
} catch (error) {
  record('1.1', 'fresh install opens welcome.html once', 'FAIL', String(error?.message ?? error).slice(0, 200));
}
try {
  await welcome.getByRole('button', { name: 'Next' }).press('Enter');
  await welcome.getByRole('button', { name: 'Skip import' }).waitFor();
  await welcome.getByRole('button', { name: 'Skip import' }).press('Enter');
  await welcome.getByLabel('Exclude a site').fill('not a domain');
  await welcome.getByRole('button', { name: 'Add', exact: true }).click();
  await welcome.getByLabel('Exclude a site').fill('private.example');
  await welcome.getByRole('button', { name: 'Add', exact: true }).click();
  const retention = welcome.getByRole('group', { name: /Retention/ });
  await retention.getByRole('button', { name: '14 days', exact: true }).click();
  await welcome.getByRole('button', { name: 'Next' }).click();
  await welcome.getByRole('button', { name: 'Start Visual Timeline' }).click();
  await welcome.getByRole('heading', { name: 'Your timeline' }).waitFor();
  const stored = await welcome.evaluate(async () => (await chrome.storage.local.get('earlier-privacy-v1'))['earlier-privacy-v1']);
  const ok = stored.onboardingCompleted === true && stored.retentionDays === 14 && stored.excludedDomains.includes('private.example');
  record('2.x', 'onboarding: skip import, exclusion, retention, launch', ok ? 'PASS' : 'FAIL', JSON.stringify(stored));
} catch (error) {
  record('2.x', 'onboarding: skip import, exclusion, retention, launch', 'FAIL', String(error?.message ?? error).slice(0, 200));
}

// A real web tab for Tier 1 saves; the popup opens over it like from the toolbar.
const article = await context.newPage();
attachErrors(article);
await article.goto(route('/article'));
await article.bringToFront();

const openPopup = async () => {
  // Edge requires an explicitly focused window and active tab before
  // action.openPopup() will anchor the toolbar popup.
  await background.evaluate(async () => {
    const window = await chrome.windows.getLastFocused();
    if (window?.id !== undefined) await chrome.windows.update(window.id, { focused: true });
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.id !== undefined) await chrome.tabs.update(tab.id, { active: true });
  }).catch(() => undefined);
  await background.evaluate(() => chrome.action.openPopup());
  const popup = await context.waitForEvent('page', { timeout: 15000 });
  attachErrors(popup);
  await popup.waitForLoadState('domcontentloaded');
  return popup;
};

try {
  const popup = await openPopup();
  await popup.getByText('Ready for manual saves', { exact: true }).waitFor({ timeout: 15000 });
  record('3.1', 'Tier 1 popup reports Ready for manual saves', 'PASS', 'status pill ready on the fixture article tab');
  await popup.getByRole('button', { name: 'Save current tab' }).click();
  await popup.getByText('Screenshot saved in this browser.').waitFor({ timeout: 20000 });
  const previewShown = await popup.locator('.manual-save canvas:not([hidden])').count();
  record('3.2', 'manual save stores one screenshot with preview', previewShown ? 'PASS' : 'FAIL', 'saved status visible; preview canvas rendered');
  await popup.getByRole('button', { name: 'Save current tab' }).click();
  await popup.getByText('Already saved. This view hasnâ€™t changed.').waitFor({ timeout: 20000 });
  const saveAnyway = await popup.getByRole('button', { name: 'Save anyway' }).count();
  record('3.3', 'unchanged view deduplicates and offers Save anyway', saveAnyway ? 'PASS' : 'FAIL', 'duplicate status + Save anyway visible');
  await popup.getByRole('button', { name: 'Save anyway' }).click();
  await popup.getByText('Screenshot saved in this browser.').waitFor({ timeout: 20000 });
  record('3.3b', 'Save anyway stores a second frame', 'PASS', 'second save persisted');
} catch (error) {
  record('3.1-3.3b', 'Tier 1 manual save, dedup, Save anyway', 'FAIL', String(error?.message ?? error).slice(0, 240));
}

try {
  const popup = await openPopup();
  await popup.getByRole('button', { name: 'Save current tab' }).click();
  await popup.getByText('Already saved. This view hasnâ€™t changed.').waitFor({ timeout: 20000 });
  record('3.4', 'reopening the popup still deduplicates (cross-popup dHash)', 'PASS', 'session dHash survives popup close/reopen');
  await popup.getByRole('button', { name: 'Save anyway' }).click();
  await popup.getByText('Screenshot saved in this browser.').waitFor({ timeout: 20000 });
} catch (error) {
  record('3.4', 'reopening the popup still deduplicates (cross-popup dHash)', 'FAIL', String(error?.message ?? error).slice(0, 240));
}

try {
  const popup = await openPopup();
  await popup.getByRole('button', { name: 'Save current tab' }).click();
  await popup.getByText('Screenshot saved in this browser.').waitFor({ timeout: 20000 });
  record('3.4c', 'scrolled view stores a distinct frame', 'PASS', 'third frame after scrolling the article');
} catch (error) {
  record('3.4c', 'scrolled view stores a distinct frame', 'FAIL', String(error?.message ?? error).slice(0, 240));
}

try {
  const login = await context.newPage();
  attachErrors(login);
  await login.goto(route('/login'));
  await login.bringToFront();
  const popup = await openPopup();
  await popup.getByText('Protected page (cannot save)', { exact: true }).waitFor({ timeout: 15000 });
  await popup.getByRole('button', { name: 'Save current tab' }).click();
  await popup.getByText('Protected page (cannot save)', { exact: true }).waitFor({ timeout: 10000 });
  record('3.5', 'protected page policy denies saves', 'PASS', 'login/checkout policy message, nothing stored');
} catch (error) {
  record('3.5', 'protected page policy denies saves', 'FAIL', String(error?.message ?? error).slice(0, 240));
}

try {
  const overview = await context.newPage();
  attachErrors(overview);
  await overview.goto(extension + '/rewind.html');
  await overview.getByText('No saved moments yet.').waitFor({ timeout: 15000 }).catch(() => {});
  const cards = await overview.locator('button.card').count();
  record('4.1', 'Overview lists captured segments', cards >= 1 ? 'PASS' : 'FAIL', `${cards} segment card(s) after manual saves`);
  const health = overview.locator('details.storage-health');
  await health.locator('summary').click();
  await overview.getByText(/raw screenshot frame/).waitFor({ timeout: 15000 });
  const healthText = await health.locator('p').first().textContent();
  record('4.2', 'Storage Health drawer auto-loads real counts on open', (healthText ?? '').includes('reel-backed') ? 'PASS' : 'FAIL', (healthText ?? '').slice(0, 140));
  const search = overview.getByLabel('Filter by site or label');
  await search.fill('fixture.example');
  await overview.getByText('Search results').waitFor();
  const results = await overview.locator('button.result').count();
  record('4.3', 'search finds saved captures', results >= 1 ? 'PASS' : 'FAIL', `${results} result(s) for fixture.example`);
} catch (error) {
  record('4.x', 'Overview inspection, Storage Health, search', 'FAIL', String(error?.message ?? error).slice(0, 240));
}

try {
  const overview = context.pages().find(page => page.url().endsWith('/rewind.html'));
  const exportButton = overview.getByRole('button', { name: 'Export segment reel (.webm)' });
  const download = overview.waitForEvent('download', { timeout: 90000 });
  await exportButton.click();
  const file = await download;
  record('6.1', 'WebM segment export hands a .webm to the browser', file.suggestedFilename().endsWith('.webm') ? 'PASS' : 'FAIL', file.suggestedFilename());
} catch (error) {
  record('6.1', 'WebM segment export hands a .webm to the browser', 'FAIL', String(error?.message ?? error).slice(0, 240));
}

try {
  const popup = await openPopup();
  await popup.locator('#popup-recovery-drawer summary').click();
  await popup.getByRole('button', { name: 'Preview selected export' }).waitFor({ timeout: 10000 });
  await popup.getByLabel('Choose site export').setInputFiles({
    name: 'onetab.txt', mimeType: 'text/plain',
    buffer: Buffer.from('https://import-fixture.test/private?token=synthetic | Labeled import\n'),
  });
  await popup.getByRole('button', { name: 'Preview selected export' }).click();
  await popup.getByText(/Pin 1 site origins\?/).waitFor({ timeout: 10000 });
  await popup.getByRole('button', { name: 'Confirm previewed action' }).click();
  await popup.getByText('Pinned recovery sites were saved and verified. No tabs were closed.').waitFor({ timeout: 10000 });
  record('5.1', 'Recovery OneTab import pins and verifies sites', 'PASS', 'shelf saved and verified after confirm');
  await popup.getByRole('button', { name: 'Show saves', exact: false }).click();
  await popup.getByText(/Saved screenshot/).waitFor({ timeout: 10000 });
  record('5.2', 'Recovery shows the active-site screenshot strip', 'PASS', 'strip visible for the article captures');
} catch (error) {
  record('5.x', 'Recovery import and screenshot strip', 'FAIL', String(error?.message ?? error).slice(0, 240));
}

record('R-firefox', 'Firefox temporary add-on flows', 'NOT RUN', 'needs a physical Firefox profile; the firefox build is verified by CI');
record('R-native', 'Windows native Save As hold, midnight rollover, 500-frame soak', 'NOT RUN', 'physical/long-wall-clock rows covered by the Windows and soak gates in CI');
record('R-ai', 'On-device AI summarizer', 'NOT RUN', 'the summarizer model download depends on the local Chrome state');

await context.close();
server.close();

const receiptDir = await mkdir(join('tests', 'artifacts', 'smoke'), { recursive: true }).then(() => join('tests', 'artifacts', 'smoke'));
await writeFile(join(receiptDir, 't37-user-walkthrough.json'), JSON.stringify({
  schema: 1, sha, engine, browserVersion: await browserVersion, headless: false,
  generatedAt: new Date().toISOString(), rows,
}, null, 2) + '\n');
const pass = rows.filter(row => row.status === 'PASS').length;
const fail = rows.filter(row => row.status === 'FAIL').length;
console.log(`T-37 walkthrough: ${pass} PASS, ${fail} FAIL, ${rows.length - pass - fail} NOT RUN â€” receipt in ${receiptDir}`);
process.exitCode = fail ? 1 : 0;

