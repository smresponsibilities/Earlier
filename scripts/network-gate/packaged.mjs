import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = await import(new URL('../../.test-tools/node_modules/playwright/index.mjs', import.meta.url).href);
const packagePath = fileURLToPath(new URL('../../apps/extension/.output/chrome-mv3/', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'earlier-network-'));
const fixtureHits = { neutral: 0, 'extension-page': 0, 'mv3-worker': 0 };
const http = createServer((req, res) => {
  // Only direct loopback requests to fixed fixture routes are served. This
  // server also acts as a non-forwarding proxy for other HTTP(S) destinations.
  const control = req.url?.match(/^\/fixture\/(neutral|extension-page|mv3-worker)$/)?.[1];
  if (req.method !== 'GET' || !control) { res.writeHead(403).end(); return; }
  fixtureHits[control]++;
  res.writeHead(200, {
    'access-control-allow-origin': '*',
    'cache-control': 'no-store',
    'content-type': 'text/plain',
  }).end('synthetic fixture only');
});
// Browsers may abort an unused speculative proxy/client connection during
// teardown. Ignore only that transport reset, never attributed observations,
// fixture counters, control failures, or server listen errors.
http.on('connection', socket => socket.on('error', error => {
  if (error.code !== 'ECONNRESET') throw error;
}));
http.on('connect', (_req, socket) => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'));
const component = raw => /^chrome-extension:\/\/([a-p]{32})(?:\/|$)/.exec(raw)?.[1];
const httpRequest = raw => /^https?:\/\//.test(raw);

function observe(context) {
  const samples = [];
  // Observe before running any fixture action; use only owner + whether the
  // target matches a known control. Do not retain URLs, headers, or payloads.
  context.on('request', request => {
    if (!httpRequest(request.url())) return;
    const worker = request.serviceWorker();
    let id;
    if (worker) id = component(worker.url());
    else {
      try {
        for (let frame = request.frame(); frame; frame = frame.parentFrame()) {
          id = component(frame.url());
          if (id) break;
        }
      } catch { /* A non-frame request has no attributed extension frame. */ }
    }
    samples.push({ id, owner: worker ? 'mv3-worker' : 'extension-page', neutralControl: request.url() === origin() + '/fixture/neutral' });
  });
  return {
    count(id, owner) { return samples.filter(sample => sample.id === id && sample.owner === owner).length; },
    sawNeutralControl() { return samples.some(sample => !sample.id && sample.neutralControl); },
  };
}

function assertQuiet(id, observations, owner) {
  const count = observations.count(id, owner);
  assert.equal(count, 0, `Earlier ${owner} made an HTTP(S) request in this packaged fixture`);
}

function origin() {
  const address = http.address();
  assert(address && typeof address !== 'string');
  return 'http://127.0.0.1:' + address.port;
}

async function launch(path, profile) {
  const executablePath = process.env.EARLIER_CHROMIUM_EXECUTABLE;
  return chromium.launchPersistentContext(join(temp, profile), {
    ...(executablePath ? { executablePath } : { channel: 'chromium' }),
    headless: true,
    args: [
      // Subtract Chromium's implicit loopback bypass before adding only our host.
      '--proxy-server=' + origin(),
      '--proxy-bypass-list=<-loopback>;127.0.0.1',
      '--disable-extensions-except=' + path,
      '--load-extension=' + path,
      '--disable-quic',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  });
}

async function waitForWorker(context) {
  return context.serviceWorkers().find(worker => component(worker.url())) ??
    context.waitForEvent('serviceworker', { predicate: worker => Boolean(component(worker.url())), timeout: 20_000 });
}

async function runSyntheticImage(popup) {
  const result = await popup.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 80;
    canvas.height = 80;
    canvas.getContext('2d').fillRect(0, 0, 80, 80);
    return chrome.runtime.sendMessage({
      route: 'synthetic-image',
      jpeg: canvas.toDataURL('image/jpeg', 0.9),
      navigation: { tabId: 1, openerTabId: null, navigationId: 'synthetic-net-check', url: 'https://fixture.test/' },
    });
  });
  assert(result && !result.error && (result.duplicate === true || result.mime === 'image/webp'),
    'Packaged MV3/offscreen image route did not respond');
}

async function exercisePackage(context, id, observations) {
  const base = 'chrome-extension://' + id;
  const neutral = await context.newPage();
  await neutral.goto(origin() + '/fixture/neutral');
  await neutral.getByText('synthetic fixture only').waitFor();
  assert.equal(fixtureHits.neutral, 1);
  assert(observations.sawNeutralControl(), 'Missing benign no-extension control');
  await neutral.close();

  const setup = context.pages().find(page => page.url() === base + '/welcome.html') ?? await context.newPage();
  await setup.goto(base + '/welcome.html');
  await setup.getByRole('heading', { name: 'Find the moment you remember.' }).waitFor();
  await setup.getByRole('button', { name: 'Next' }).click();
  await setup.getByRole('button', { name: 'Skip import' }).click();
  await setup.getByRole('button', { name: 'Next' }).click();
  await setup.getByRole('button', { name: 'Start Visual Timeline' }).click();
  await setup.getByRole('heading', { name: 'Your timeline' }).waitFor();
  assert.equal(await setup.evaluate(() => chrome.permissions.contains({ permissions: ['history'] })), false);

  const overview = await context.newPage();
  await overview.goto(base + '/rewind.html');
  await overview.getByText('No saved moments yet.').waitFor();
  await overview.reload();
  await overview.getByText('No saved moments yet.').waitFor();

  const popup = await context.newPage();
  await popup.goto(base + '/popup.html');
  await popup.getByRole('button', { name: 'Pause 15 min' }).click();
  await popup.getByText('Screenshot saving paused until', { exact: false }).waitFor();
  await popup.getByRole('button', { name: 'Resume manual saving' }).click();
  await popup.getByText('No eligible web tab').waitFor();
  await runSyntheticImage(popup);
  await popup.close();
  await overview.close();
  await setup.close();


}

async function negativeControls() {
  // Add only the temporary fixture port as a connect destination. Packaged
  // production files are not altered or used as a permissive negative target.
  const fixture = join(temp, 'negative-extension');
  await cp(packagePath, fixture, { recursive: true });
  const manifestPath = join(fixture, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  assert.match(manifest.content_security_policy.extension_pages, /\bconnect-src 'none'/);
  manifest.content_security_policy.extension_pages = manifest.content_security_policy.extension_pages
    .replace("connect-src 'none'", 'connect-src ' + origin());
  manifest.host_permissions = ['http://127.0.0.1/*'];
  await writeFile(manifestPath, JSON.stringify(manifest));
  const context = await launch(fixture, 'negative-profile');
  try {
    const observations = observe(context);
    const worker = await waitForWorker(context);
    const id = component(worker.url());
    const popup = await context.newPage();
    await popup.goto('chrome-extension://' + id + '/popup.html');
    await popup.getByText('No eligible web tab').waitFor();
    for (const [owner, target] of [['extension-page', popup], ['mv3-worker', worker]]) {
      assert.equal(await target.evaluate(async url => (await fetch(url, { cache: 'no-store' })).status, origin() + '/fixture/' + owner), 200);
      assert.equal(fixtureHits[owner], 1, 'Control did not reach its loopback endpoint');
      assert.equal(observations.count(id, owner), 1, 'Control did not reach its attributed monitor');
      // The exact check used by the production fixture must fail for each bad
      // owner independently; an unrelated ordinary-page request must not fail it.
      assert.throws(() => assertQuiet(id, observations, owner), error => error?.code === 'ERR_ASSERTION' && error.actual === 1 && error.expected === 0);
    }
  } finally { await context.close(); }
}

try {
  await new Promise((resolve, reject) => { http.once('error', reject); http.listen(0, '127.0.0.1', resolve); });
  const context = await launch(packagePath, 'production-profile');
  try {
    const observations = observe(context);
    const worker = await waitForWorker(context);
    const id = component(worker.url());
    await exercisePackage(context, id, observations);
    assertQuiet(id, observations, 'extension-page');
    assertQuiet(id, observations, 'mv3-worker');
    assert.equal(fixtureHits['extension-page'] + fixtureHits['mv3-worker'], 0);
  } finally { await context.close(); }
  // A closed browser context has no surviving MV3 execution context. Use the
  // same disposable profile in a fresh Chromium launch and check persistence
  // and the real image message again. Do not infer idle suspension from this.
  const reopened = await launch(packagePath, 'production-profile');
  try {
    const observations = observe(reopened);
    const worker = await waitForWorker(reopened);
    const id = component(worker.url());
    const popup = await reopened.newPage();
    await popup.goto('chrome-extension://' + id + '/popup.html');
    await popup.getByText('No eligible web tab').waitFor();
    assert.equal(await popup.evaluate(() => chrome.permissions.contains({ permissions: ['history'] })), false);
    await runSyntheticImage(popup);
    assertQuiet(id, observations, 'extension-page');
    assertQuiet(id, observations, 'mv3-worker');
  } finally { await reopened.close(); }
  await negativeControls();
  console.log(JSON.stringify({ fixture: 'packaged Chromium HTTP(S)', extensionPageRequests: 0, mv3WorkerRequests: 0,
    freshBrowserSameDisposableProfile: true, independentFailingControls: ['extension-page','mv3-worker'], benignLoopbackControl: true }));
} finally {
  http.closeAllConnections();
  await new Promise(resolve => http.close(resolve));
  await rm(temp, { recursive: true, force: true });
}
