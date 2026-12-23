// T-37D Firefox lane: the same real-capture contract as t37-real-capture.mjs,
// driven through Firefox WebDriver BiDi against the temporary firefox-mv3
// build. Tier 2 is enabled through the real Overview drawer click performed
// with trusted BiDi input events, and the genuine Firefox permission doorhanger
// is accepted by a native OS mouse click (firefox-consent.ps1 UIA) — never by
// pre-granted manifests or API-level grants. Every persisted frame must come
// from the real tabs.captureVisibleTab pipeline; no seeded blobs anywhere.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFixture } from './windows-fixture-server.mjs';

const sha = process.env.EARLIER_WALKTHROUGH_SHA ??
  execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const executable = assertDefined(process.env.EARLIER_FIREFOX_EXECUTABLE, 'EARLIER_FIREFOX_EXECUTABLE');
assert.equal(process.platform, 'win32', 'The Firefox real-capture lane runs on the signed Windows runner');

function assertDefined(value, label) {
  if (!value) throw new Error(label + ' is required');
  return value;
}

const sourceDir = fileURLToPath(new URL('../../apps/extension/.output/firefox-mv3/', import.meta.url));
if (!existsSync(join(sourceDir, 'manifest.json'))) {
  throw new Error('Missing firefox-mv3 build; run pnpm build:firefox first');
}
const addonId = 'earlier@shivammahajan.com';
const uuid = 'ef020455-4501-47d0-97e5-ba6189d6f498';

const rows = [];
const record = (id, action, status, observed) => {
  rows.push({ id, action, status, observed });
  console.log(`[${status}] ${id} ${action} :: ${observed}`);
};

const profile = await mkdtemp(join(tmpdir(), 'earlier-t37-firefox-capture-'));
const prefs = {
  'extensions.webextensions.uuids': JSON.stringify({ [addonId]: uuid }),
  'browser.download.folderList': 2,
  'browser.download.dir': join(profile, 'downloads'),
  'browser.download.useDownloadDir': true,
};
mkdirSync(join(profile, 'downloads'));
await writeFile(join(profile, 'user.js'), Object.entries(prefs).map(([key, value]) =>
  `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`).join('\n') + '\n');

const childEnv = { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' };
const child = spawn(executable, ['--no-remote', '--profile', profile, '--remote-debugging-port', '0', 'about:blank'],
  { stdio: ['ignore', 'pipe', 'pipe'], env: childEnv });

let ws, command, server, browserVersion = '';
try {
  const endpoint = await new Promise((resolve, reject) => {
    const read = buffer => {
      const url = /WebDriver BiDi listening on (ws:\/\/127[.]0[.]0[.]1:\d+)/.exec(String(buffer))?.[1];
      if (url) resolve(url);
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.once('error', reject);
    child.once('exit', code => reject(new Error('Firefox exited: ' + code)));
    setTimeout(() => reject(new Error('Firefox BiDi did not start')), 25000);
  });
  ws = new WebSocket(endpoint + '/session');
  await Promise.race([once(ws, 'open'), once(ws, 'error').then(() => { throw new Error('BiDi websocket failed'); })]);
  let next = 0;
  command = (method, params) => {
    const id = ++next;
    return new Promise((resolve, reject) => {
      const done = event => {
        const msg = JSON.parse(event.data);
        if (msg.id !== id) return;
        cleanup();
        if (msg.type === 'success') resolve(msg.result);
        else reject(new Error(method + ': ' + msg.error + ' ' + msg.message));
      };
      const limit = setTimeout(() => { cleanup(); reject(new Error(method + ' timed out')); }, 25000);
      const cleanup = () => { clearTimeout(limit); ws.removeEventListener('message', done); };
      ws.addEventListener('message', done);
      ws.send(JSON.stringify({ id, method, params }));
    });
  };
  await command('session.new', { capabilities: { alwaysMatch: {} } });
  // Extension-attributable network observation runs for the whole session.
  const extensionContexts = new Set();
  const extensionHttpRequests = [];
  await command('session.subscribe', { events: ['network.beforeRequestSent', 'browsingContext.contextCreated'] });
  ws.addEventListener('message', event => {
    const msg = JSON.parse(event.data);
    if (msg.method === 'browsingContext.contextCreated' && msg.params.url?.startsWith('moz-extension://' + uuid + '/')) {
      extensionContexts.add(msg.params.context);
    }
    if (msg.method !== 'network.beforeRequestSent' || !/^https?:/.test(msg.params.request.url)) return;
    const owner = msg.params.context;
    const attributed = extensionContexts.has(owner) ||
      [msg.params.request.initiator?.url, msg.params.initiator?.stackTrace?.callFrames?.[0]?.url]
        .some(url => typeof url === 'string' && url.startsWith('moz-extension://' + uuid + '/'));
    if (attributed && !msg.params.request.url.startsWith('http://127.0.0.1:')) extensionHttpRequests.push(true);
  });

  await command('webExtension.install', { extensionData: { type: 'path', path: sourceDir } });
  const origin = 'moz-extension://' + uuid;

  const evaluate = async (context, expression) => {
    const result = await command('script.evaluate', { target: { context }, expression, awaitPromise: true });
    assert.equal(result.type, 'success', 'Firefox fixture evaluation failed');
    return result.result.value;
  };
  const poll = async (read, label, timeout = 20000) => {
    const deadline = Date.now() + timeout;
    do {
      const value = await read().catch(() => undefined);
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 150));
    } while (Date.now() < deadline);
    throw new Error(label);
  };
  const navigate = (context, url) => command('browsingContext.navigate', { context, url, wait: 'complete' });
  const clickButton = async (context, label) => {
    const coords = await poll(async () => evaluate(context, `(() => {
      const target = ${JSON.stringify(label)};
      const el = [...document.querySelectorAll('button')].find(
        node => !node.disabled && !node.hidden && node.getClientRects().length > 0 &&
          (node.textContent ?? '').trim().includes(target),
      );
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      const rect = el.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`), 'Button not clickable: ' + label);
    // Trusted input only: BiDi mouse events carry the user-gesture bit that
    // permissions.request requires (script.click() would be rejected).
    await command('browsingContext.performActions', {
      context,
      actions: [{
        type: 'pointer', id: 'mouse', actions: [
          { type: 'pointerMove', x: Math.round(coords.x), y: Math.round(coords.y), duration: 80 },
          { type: 'pointerDown', button: 0 },
          { type: 'pointerUp', button: 0 },
        ],
      }],
    });
  };
  // Onboarding through the real welcome.html controls.
  server = createFixture();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const route = path => `http://127.0.0.1:${server.address().port}${path}`;
  const welcome = await poll(async () => {
    const tree = await command('browsingContext.getTree', { maxDepth: 0 });
    return tree.contexts.find(tab => tab.url === origin + '/welcome.html')?.context ?? null;
  }, 'welcome.html did not open on fresh install', 30000);
  for (const caption of ['Next', 'Skip import', '14 days', 'Next', 'Start Visual Timeline']) {
    await poll(async () => evaluate(welcome, `(() => {
      const target = [...document.querySelectorAll('button')].find(e =>
        e.textContent.trim() === ${JSON.stringify(caption)} && !e.disabled && e.getClientRects().length);
      if (!target) return false;
      target.click();
      return true;
    })()`), 'Welcome fixture step not available: ' + caption);
  }
  await poll(() => evaluate(welcome, `document.querySelector('h1')?.textContent?.trim() === 'Your timeline'`), 'Onboarding did not finish');
  const preFrames = await evaluate(welcome, `(async () => {
    const dbs = (await indexedDB.databases?.()) ?? [];
    if (!dbs.some(entry => entry.name === 'earlier-vault-v1')) return 0;
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('earlier-vault-v1');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      if (!db.objectStoreNames.contains('frames')) return 0;
      return await new Promise((resolve, reject) => {
        const req = db.transaction('frames').objectStore('frames').count();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    } finally { db.close(); }
  })()`);
  assert.equal(preFrames, 0, 'Fresh install must store 0 frames');
  record('F1', 'onboarding with 0 frames and 0 host grants', 'PASS', 'welcome.html completed with an empty vault');
  // Tier 2 enable through the Overview drawer with a trusted BiDi click, then
  // accept the genuine Firefox doorhanger with a native OS mouse click.
  const overviewContext = (await command('browsingContext.create', { type: 'tab' })).context;
  await navigate(overviewContext, origin + '/rewind.html');
  await poll(() => evaluate(overviewContext, `document.querySelector('h1')?.textContent?.trim() === 'Overview'`), 'Overview heading missing');
  await poll(() => evaluate(overviewContext, `(() => {
    const drawer = document.querySelector('details.auto-capture-drawer');
    if (!drawer) return false;
    if (!drawer.open) drawer.querySelector('summary').click();
    return drawer.open;
  })()`), 'Tier 2 drawer did not open');
  await poll(() => evaluate(overviewContext, `document.body.textContent.includes('Tier 2 auto-capture is off.')`), 'Tier 2 off state missing');
  await clickButton(overviewContext, 'Enable auto-capture');
  const consentHelper = fileURLToPath(new URL('../bounded-session-gate/firefox-consent.ps1', import.meta.url));
  const frameworkPowerShell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0');
  const consent = spawnSync(join(frameworkPowerShell, 'powershell.exe'), [
    '-STA', '-NoProfile', '-NonInteractive', '-File', consentHelper,
    '-BrowserPid', String(child.pid), '-BrowserExecutable', executable,
    '-ProfileDirectory', profile, '-Decision', 'allow',
  ], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 60000,
       env: { ...process.env, PSModulePath: join(frameworkPowerShell, 'Modules') } });
  if (consent.status !== 0) {
    throw new Error('Firefox native consent helper failed: ' + (consent.stderr ?? '').slice(0, 400));
  }
  await poll(() => evaluate(overviewContext,
    `browser.storage.local.get('earlier-auto-capture-v1').then(m => m['earlier-auto-capture-v1']?.enabled === true)`),
    'Native grant accepted but Tier 2 enable did not persist', 25000);
  record('F2', 'Tier 2 granted via Overview UI + native Firefox doorhanger click', 'PASS',
    (consent.stdout ?? '').includes('firefox-consent-input=mouse') ? 'native UIA mouse click on Allow' : 'native click');
  // Cadence 5s through the drawer select (a settings change, not a capture act).
  await evaluate(overviewContext, `(() => {
    const select = document.querySelector('.auto-capture-drawer select');
    select.value = '5';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await poll(() => evaluate(overviewContext,
    `browser.storage.local.get('earlier-auto-capture-v1').then(m => m['earlier-auto-capture-v1']?.cadenceSeconds === 5)`),
    'Cadence change did not persist');

  // Real multi-tab capture: three fixture tabs dwell under the 5s cadence.
  const vaultCount = async () => evaluate(overviewContext, `(async () => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('earlier-vault-v1');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      if (!db.objectStoreNames.contains('frames')) return { count: 0, raw: 0, segments: 0 };
      const read = store => new Promise((resolve, reject) => {
        const req = db.transaction(store).objectStore(store).getAll();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const [frames, segments] = await Promise.all([read('frames'), read('segments')]);
      return {
        count: frames.length,
        raw: frames.filter(f => f.file && f.bytes > 0).length,
        segments: segments.length,
      };
    } finally { db.close(); }
  })()`);
  const captureTabs = [];
  for (const path of ['/article', '/diagram', '/']) {
    const context = (await command('browsingContext.create', { type: 'tab' })).context;
    await navigate(context, route(path));
    await command('browsingContext.activate', { context }).catch(() => {});
    captureTabs.push(context);
  }
  for (const [index, context] of captureTabs.entries()) {
    await evaluate(context, `(() => {
      const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo(0, Math.floor(max * ${0.3 + index * 0.2}));
    })()`);
    await new Promise(resolve => setTimeout(resolve, 7000));
  }
  const captured = await poll(async () => {
    const vault = await vaultCount();
    return vault.count >= 3 ? vault : null;
  }, 'Firefox Tier 2 stored fewer than 3 frames from the multi-tab dwell', 30000);
  assert.equal(captured.raw, captured.count, 'Every Firefox Tier 2 frame must be a raw OPFS WebP with bytes');
  record('F3', 'real multi-tab captureVisibleTab frames persisted', 'PASS',
    `${captured.count} frames across 3 tabs; ${captured.segments} segment(s); all raw WebP`);
  // Protected route must store nothing.
  const preProtected = await vaultCount();
  const loginContext = (await command('browsingContext.create', { type: 'tab' })).context;
  await navigate(loginContext, route('/login'));
  await command('browsingContext.activate', { context: loginContext }).catch(() => {});
  await new Promise(resolve => setTimeout(resolve, 7000));
  assert.equal(await vaultCount().then(v => v.count), preProtected.count, 'Protected /login stored frames in Firefox');
  await command('browsingContext.close', { context: loginContext }).catch(() => {});
  record('F4', 'protected /login stores 0 frames', 'PASS', 'policy engine held in Firefox');

  // Revocation: removing host permissions must fail closed immediately.
  await evaluate(overviewContext, `browser.permissions.remove({ origins: ['http://*/*', 'https://*/*'] })`);
  await poll(() => evaluate(overviewContext,
    `browser.storage.local.get('earlier-auto-capture-v1').then(m => m['earlier-auto-capture-v1']?.enabled === false)`),
    'Revoking hosts did not disable Tier 2 in Firefox');
  const preRevoke = await vaultCount();
  await command('browsingContext.activate', { context: captureTabs[0] }).catch(() => {});
  await evaluate(captureTabs[0], `(() => {
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    window.scrollTo(0, Math.floor(max * 0.9));
  })()`);
  await new Promise(resolve => setTimeout(resolve, 8000));
  assert.equal(await vaultCount().then(v => v.count), preRevoke.count, 'Frames were stored after revocation in Firefox');
  record('F5', 'host revocation fails closed with 0 further frames', 'PASS', 'Tier 2 disabled via permissions.onRemoved');

  assert.equal(extensionHttpRequests.length, 0, 'Firefox BiDi observed extension-attributed HTTP(S) traffic');
  record('F6', 'zero extension-attributable outbound HTTP(S)', 'PASS', 'BiDi network observation counted 0 attributed requests');
} catch (error) {
  record('F-ERR', 'Firefox real-capture matrix', 'FAIL', String(error?.message ?? error));
  process.exitCode = 1;
} finally {
  if (ws?.readyState === WebSocket.OPEN && command) {
    await Promise.race([command('browser.close', {}).catch(() => {}), new Promise(resolve => setTimeout(resolve, 2500))]);
  }
  if (server?.listening) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  ws?.close();
  if (child.exitCode === null) {
    child.kill();
    await Promise.race([once(child, 'exit'), new Promise(resolve => setTimeout(resolve, 2500))]);
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
}

const receiptDir = join('tests', 'artifacts', 'smoke');
await mkdir(receiptDir, { recursive: true });
await writeFile(join(receiptDir, 't37-real-capture-firefox.json'), JSON.stringify({
  schema: 1, sha, engine: 'signed-mozilla-firefox', browserVersion,
  generatedAt: new Date().toISOString(), rows,
}, null, 2) + '\n');

const pass = rows.filter(r => r.status === 'PASS').length;
const fail = rows.filter(r => r.status === 'FAIL').length;
console.log(`T-37 real capture (firefox): ${pass} PASS, ${fail} FAIL`);
if (fail > 0) process.exitCode = 1;





