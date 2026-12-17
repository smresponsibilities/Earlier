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
  assert.equal(manifest.default_locale, 'en');
  assert.equal(manifest.name, '__MSG_extName__');
  assert.equal(manifest.description, '__MSG_extDesc__');
  assert.equal(manifest.incognito, 'not_allowed');
  assert.equal(manifest.content_security_policy.extension_pages, csp);
  for (const key of blocked) assert(!manifest[key]?.length && (Array.isArray(manifest[key]) || manifest[key] === undefined), browser + ': unexpected ' + key);
  assert.deepEqual(manifest.permissions ?? [], [], browser + ': unexpected mandatory permission');
  assert.deepEqual(manifest.optional_permissions?.toSorted(), firefox ? ['history'] : ['history', 'tabGroups']);
  assert.deepEqual(JSON.parse(await readFile(new URL('_locales/en/messages.json', folder), 'utf8')), locale);
  const background = manifest.background;
  if (firefox) {
    assert.equal(manifest.browser_specific_settings.gecko.id, 'daystrip-dev@shivammahajan.com');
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
  console.log(browser + ': MV3, permission-free, strict CSP; background ' + gzip + ' bytes gzip; ' + dirs.length + ' output entries');
}
