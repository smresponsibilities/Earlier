import { readFile, readdir, stat } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const output = new URL('../apps/extension/.output/', import.meta.url);
const csp = "script-src 'self'; object-src 'self'; worker-src 'self'; connect-src 'none'";
const blocked = ['content_scripts', 'externally_connectable', 'web_accessible_resources', 'host_permissions'];
const maxBackgroundBytes = 40 * 1024;
// Popup budget (T-10/T-36): the action popup must stay under 25 KiB gzipped.
// Mirroring the background gate (which counts its scripts only), the budget
// covers popup.html plus every JS file the popup loads synchronously on open —
// including the shared Svelte runtime chunk. The stylesheet bytes (design
// tokens shared with Welcome/Overview) are measured, logged, and watched by
// the total-load guard, but budgeted like CSS elsewhere in the workspace.
// Lazily import()-ed chunks (capture pipeline, recovery drawer, workers) load
// on user action and are excluded on purpose.
const maxPopupBytes = 25 * 1024;
const maxPopupTotalBytes = 32 * 1024;
async function popupPayload(folder) {
  // WXT HTML references web-root-absolute assets ('/chunks/...'), while
  // bundled JS uses import specifiers relative to the importing file.
  const resolveTarget = (specifier, file) =>
    specifier.startsWith('/') ? new URL('.' + specifier, folder) : new URL(specifier, file);
  const files = new Map([[new URL('popup.html', folder).href, new URL('popup.html', folder)]]);
  const pending = [...files.values()];
  let css = 0;
  while (pending.length) {
    const file = pending.pop();
    const refs = [];
    if (file.href.endsWith('.html')) {
      const html = await readFile(file, 'utf8');
      for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) refs.push(resolveTarget(match[1], file));
    } else if (file.href.endsWith('.js')) {
      const source = await readFile(file, 'utf8');
      for (const match of source.matchAll(/(?:^|[;\s}])(?:import|from)\s*\.?"([^"]+)"/g)) refs.push(resolveTarget(match[1], file));
    }
    for (const target of refs) {
      if (!/\.(?:js|css)$/.test(target.href) || files.has(target.href)) continue;
      files.set(target.href, target);
      if (target.href.endsWith('.css')) css += gzipSync(await readFile(target)).length;
      else pending.push(target);
    }
  }
  let total = 0;
  let js = 0;
  for (const file of files.values()) {
    const gz = gzipSync(await readFile(file)).length;
    total += gz;
    if (file.href.endsWith('.js') || file.href.endsWith('.html')) js += gz;
  }
  return {files: [...files.values()].map(file => fileURLToPath(file).slice(fileURLToPath(folder).length)).sort(), js, css, total};
}
const locale = JSON.parse(await readFile(new URL('../apps/extension/public/_locales/en/messages.json', import.meta.url), 'utf8'));

for (const browser of ['chrome', 'edge', 'firefox']) {
  const firefox = browser === 'firefox';
  const folder = new URL(browser + '-mv3/', output);
  const manifest = JSON.parse(await readFile(new URL('manifest.json', folder), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, '0.1.0');
  assert.equal(locale.extName.message, 'Earlier');
  assert.equal(manifest.default_locale, 'en');
  const icons = Object.fromEntries([16, 32, 48, 128].map(size => [size, 'icons/icon-' + size + '.png']));
  assert.deepEqual(manifest.icons, icons, browser + ': wrong or missing manifest icons');
  assert.deepEqual(manifest.action.default_icon, icons, browser + ': wrong or missing default toolbar icons');
  for (const [size, path] of Object.entries(icons)) {
    const png = await readFile(new URL(path, folder));
    assert(png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])));
    assert.equal(png.toString('ascii', 12, 16), 'IHDR');
    assert.equal(png.readUInt32BE(16), Number(size));
    assert.equal(png.readUInt32BE(20), Number(size));
    assert(png.equals(await readFile(new URL('../apps/extension/public/' + path, import.meta.url))));
  }

  assert.equal(manifest.name, '__MSG_extName__');
  assert.equal(manifest.description, '__MSG_extDesc__');
  assert.equal(manifest.incognito, 'not_allowed');
  assert.equal(manifest.content_security_policy.extension_pages, csp);
  for (const key of blocked) assert(!manifest[key]?.length && (Array.isArray(manifest[key]) || manifest[key] === undefined), browser + ': unexpected ' + key);
  assert.deepEqual((manifest.permissions ?? []).toSorted(), firefox ? ['activeTab', 'scripting', 'storage'] : ['activeTab', 'offscreen', 'scripting', 'storage'], browser + ': unexpected mandatory permission');
  // Tier 2 continuous capture is strictly opt-in: hosts, alarms and idle are
  // optional and requested at runtime; mandatory host permissions stay banned.
  assert.deepEqual(manifest.optional_permissions?.toSorted(), firefox ? ['alarms', 'history', 'idle'] : ['alarms', 'history', 'idle', 'tabCapture'], browser + ': unexpected optional permission');
  assert.deepEqual(manifest.optional_host_permissions?.toSorted(), ['http://*/*', 'https://*/*'], browser + ': unexpected optional host permissions');
  assert.deepEqual(JSON.parse(await readFile(new URL('_locales/en/messages.json', folder), 'utf8')), locale);
  const background = manifest.background;
  if (firefox) {
    assert.equal(manifest.browser_specific_settings.gecko.id, 'earlier@shivammahajan.com');
    assert.deepEqual(manifest.browser_specific_settings.gecko.data_collection_permissions.required, ['none']);
    assert.ok(background.scripts?.length);
    assert.equal(background.service_worker, undefined);
  } else {
    assert.ok(background.service_worker);
    assert.equal(background.scripts, undefined);
  }
  if (firefox) assert.equal(manifest.commands, undefined, 'Firefox must not expose a recording command');
  else assert.deepEqual(manifest.commands, {
    'stop-session': { description: 'Stop the active Earlier recording session' },
  }, browser + ': stop-session must be the only command and must ship unbound');
  const scripts = background.scripts ?? [background.service_worker];
  let gzip = 0;
  let tabUpdates = 0;
  for (const script of scripts) {
    const bytes = await readFile(new URL(script, folder));
    const source = bytes.toString();
    // Tier 2 (T-32) captures the visible tab from the background under the
    // optional host grant; grants are still requested only on package pages.
    assert.doesNotMatch(source, /registerContentScripts|permissions\.request/);
    const welcomeEntry = await readFile(new URL('welcome.html', folder), 'utf8')
      .then(html => [...html.matchAll(/src="([^"]+\.js)"/g)].map(match => match[1]), () => []);
    const welcomeSource = (await Promise.all(welcomeEntry.map(src => readFile(new URL(src.replace(/^\.?\//, ''), folder))
      .then(bytes => bytes.toString(), () => '')))).join('\n');
    assert.match(welcomeSource, /permissions\.request/, browser + ': Welcome must own the Tier 2 runtime permission request');
    // Chromium may watch one tab-update stream to invalidate an explicitly
    // started session, and one more for the Tier 2 900 ms settle sampling.
    // Firefox's opt-in Tier 2 needs exactly the settle watcher; anything more
    // than that is a passive listener regression.
    tabUpdates += Array.from(source.matchAll(/onUpdated\.addListener/g)).length;
    gzip += gzipSync(bytes).length;
  }
  assert(tabUpdates <= (firefox ? 1 : 2), browser + ': unexpected tab-update listeners');
  assert(gzip <= maxBackgroundBytes);
  assert(await stat(new URL(manifest.action.default_popup, folder)));
  const popup = await popupPayload(folder);
  assert(popup.js <= maxPopupBytes, browser + ': popup HTML+JS payload is ' + popup.js + ' gzip bytes, over the ' + maxPopupBytes + ' budget: ' + popup.files.join(', '));
  assert(popup.total <= maxPopupTotalBytes, browser + ': popup total load-at-open is ' + popup.total + ' gzip bytes, over the ' + maxPopupTotalBytes + ' guard: ' + popup.files.join(', '));
  const dirs = await readdir(folder);
  assert.equal(dirs.includes('image-offscreen.html'), !firefox);
  assert((await readdir(new URL('assets/', folder))).some(file => /^image-worker-.*[.]js$/.test(file)));
  const assets = await readdir(new URL('assets/', folder));
  // Vite emits one worker asset per importing entry (the background service
  // worker and the offscreen document each bundle their own copy), so match
  // the gate's intent — a bundled storage worker exists AND a loader chunk
  // references one of the emitted assets — instead of relying on readdir
  // order picking the referenced copy.
  const storageWorkers = assets.filter(file => /^vault-worker-.*[.]js$/.test(file));
  assert(storageWorkers.length > 0, browser + ': missing bundled storage worker');
  const chunks = new URL('chunks/', folder);
  const code = (await Promise.all((await readdir(chunks)).filter(file => file.endsWith('.js'))
    .map(file => readFile(new URL(file, chunks), 'utf8')))).join('\n');
  assert(storageWorkers.some(worker => code.includes('/assets/' + worker)), browser + ': storage worker loader does not point to the bundled asset');
  if (!firefox) {
    const chunkDir = new URL('chunks/', folder);
    const loader = (await readdir(chunkDir)).find(file => /^image-offscreen-.*[.]js$/.test(file));
    assert(loader, browser + ': missing offscreen loader');
    const body = await readFile(new URL(loader, chunkDir), 'utf8');
    assert.match(body, /\/assets\/image-worker-[^"']+[.]js/);
    assert.doesNotMatch(body, /image-worker[.]ts/);
  }
  console.log(browser + ': MV3, exact permissions, strict CSP; background ' + gzip + ' bytes gzip; popup HTML+JS ' +
    popup.js + ' bytes gzip (+' + popup.css + ' css) across ' + popup.files.length + ' file(s); ' + dirs.length + ' output entries');
}
