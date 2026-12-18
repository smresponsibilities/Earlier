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

async function waitUntil(fn, message) {
  const deadline = performance.now() + 15_000;
  do {
    const result = await fn();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (performance.now() < deadline);
  throw new Error(message);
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

async function exercisePackage(context, id, worker, observations) {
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
  await popup.getByText('Ready for manual saves').waitFor();
  await runSyntheticImage(popup);
  await popup.close();
  await overview.close();
  await setup.close();

  // Playwright can reuse the Worker handle across execution contexts. The
  // reload receipt must observe actual Chromium targets, not JS object identity.
  const probe = await context.newPage();
  await probe.goto('about:blank');
  const cdp = await context.newCDPSession(probe);
  const workerIds = async () => (await cdp.send('Target.getTargets')).targetInfos
    .filter(target => target.type === 'service_worker' && component(target.url) === id)
    .map(target => target.targetId);
  try {
    const original = await waitUntil(async () => (await workerIds())[0], 'Original MV3 worker target absent');
    await worker.evaluate(() => { setTimeout(() => chrome.runtime.reload(), 30); });
    await waitUntil(async () => !(await workerIds()).includes(original), 'MV3 worker target did not stop after reload');
    const after = await context.newPage();
    await after.goto(base + '/popup.html');
    await after.getByText('Ready for manual saves').waitFor();
    await runSyntheticImage(after);
    await waitUntil(async () => (await workerIds()).find(target => target !== original), 'Reloaded MV3 worker target absent');
    await after.close();
  } finally { await cdp.detach(); await probe.close(); }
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
    await popup.getByText('Ready for manual saves').waitFor();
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
    await exercisePackage(context, id, worker, observations);
    assertQuiet(id, observations, 'extension-page');
    assertQuiet(id, observations, 'mv3-worker');
    assert.equal(fixtureHits['extension-page'] + fixtureHits['mv3-worker'], 0);
  } finally { await context.close(); }
  await negativeControls();
  console.log(JSON.stringify({ fixture: 'packaged Chromium HTTP(S)', extensionPageRequests: 0, mv3WorkerRequests: 0,
    restartExercised: true, independentFailingControls: ['extension-page','mv3-worker'], benignLoopbackControl: true }));
} finally {
  http.closeAllConnections();
  await new Promise(resolve => http.close(resolve));
  await rm(temp, { recursive: true, force: true });
}
