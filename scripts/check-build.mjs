import { readFile, readdir, stat } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import assert from 'node:assert/strict';

const output = new URL('../apps/extension/.output/', import.meta.url);
const csp = "script-src 'self'; object-src 'self'; worker-src 'self'; connect-src 'none'";
const blocked = ['content_scripts', 'externally_connectable', 'web_accessible_resources', 'host_permissions', 'optional_host_permissions'];
const maxBackgroundBytes = 40 * 1024;
const locale = JSON.parse(await readFile(new URL('../apps/extension/public/_locales/en/messages.json', import.meta.url), 'utf8'));

for (const browser of ['chrome', 'edge', 'firefox']) {
  const firefox = browser === 'firefox';
  const folder = new URL(browser + '-mv3/', output);
  const manifest = JSON.parse(await readFile(new URL('manifest.json', folder), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, '0.1.0');
  assert.equal(locale.extName.message, 'Earlier');
  assert.equal(manifest.default_locale, 'en');
  assert.equal(manifest.name, '__MSG_extName__');
  assert.equal(manifest.description, '__MSG_extDesc__');
  assert.equal(manifest.incognito, 'not_allowed');
  assert.equal(manifest.content_security_policy.extension_pages, csp);
  for (const key of blocked) assert(!manifest[key]?.length && (Array.isArray(manifest[key]) || manifest[key] === undefined), browser + ': unexpected ' + key);
  assert.deepEqual((manifest.permissions ?? []).toSorted(), firefox ? ['activeTab', 'storage'] : ['activeTab', 'offscreen', 'storage'], browser + ': unexpected mandatory permission');
  assert.deepEqual(manifest.optional_permissions?.toSorted(), firefox ? ['history'] : ['history', 'tabGroups']);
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
  const scripts = background.scripts ?? [background.service_worker];
  let gzip = 0;
  for (const script of scripts) {
    const bytes = await readFile(new URL(script, folder));
    assert.doesNotMatch(bytes.toString(), /captureVisibleTab|registerContentScripts|permissions\.request|onUpdated\.addListener/);
    gzip += gzipSync(bytes).length;
  }
  assert(gzip <= maxBackgroundBytes);
  assert(await stat(new URL(manifest.action.default_popup, folder)));
  const dirs = await readdir(folder);
  assert.equal(dirs.includes('image-offscreen.html'), !firefox);
  assert((await readdir(new URL('assets/', folder))).some(file => /^image-worker-.*[.]js$/.test(file)));
  const assets = await readdir(new URL('assets/', folder));
  const storageWorker = assets.find(file => /^vault-worker-.*[.]js$/.test(file));
  assert(storageWorker, browser + ': missing bundled storage worker');
  const chunks = new URL('chunks/', folder);
  const code = (await Promise.all((await readdir(chunks)).filter(file => file.endsWith('.js'))
    .map(file => readFile(new URL(file, chunks), 'utf8')))).join('\n');
  assert(code.includes('/assets/' + storageWorker), browser + ': storage worker loader does not point to the bundled asset');
  if (!firefox) {
    const chunkDir = new URL('chunks/', folder);
    const loader = (await readdir(chunkDir)).find(file => /^image-offscreen-.*[.]js$/.test(file));
    assert(loader, browser + ': missing offscreen loader');
    const body = await readFile(new URL(loader, chunkDir), 'utf8');
    assert.match(body, /\/assets\/image-worker-[^"']+[.]js/);
    assert.doesNotMatch(body, /image-worker[.]ts/);
  }
  console.log(browser + ': MV3, exact permissions, strict CSP; background ' + gzip + ' bytes gzip; ' + dirs.length + ' output entries');
}
