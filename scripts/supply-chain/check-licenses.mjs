import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ALLOWED = new Set(['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'Apache-2.0',
  'MPL-2.0', 'LGPL-3.0-or-later', 'GPL-3.0-or-later', 'AGPL-3.0-only']);
const SCOPE = 'installed workspace production dependency graph (conservative; not bundle attribution)';
const MPL_SHA256 = '3f3d9e0024b1921b067d6f7f88deb4a60cbe7a78e76c64e3f1d7fc3b779b9d04';
const NAME = /^(?:@[a-z\d._~-]+\/)?[a-z\d][a-z\d._~-]*$/;
const VERSION = /^\d+\.\d+\.\d+(?:[-+][a-z\d.+-]+)?$/i;
const NOTICE = /^(?:licen[cs]e|notice|copying|copyright)(?:[._ -].*)?$/i;
const MANUAL = new Map([
  ['is-reference@3.0.3', 'https://www.npmjs.com/package/is-reference/v/3.0.3'],
  ['locate-character@3.0.0', 'https://www.npmjs.com/package/locate-character/v/3.0.0'],
]);
const ROOT_NOTICE = 'THIRD_PARTY_NOTICES.md';
const PUBLIC_NOTICE = 'apps/extension/public/third-party/THIRD_PARTY_NOTICES.txt';
const MPL_NOTICE = 'apps/extension/public/third-party/mediabunny-MPL-2.0.txt';
const WXT_LICENSE_SHA256 = '7b0b00fcdbc6a036078aad84d0bc0fae240ac67144b86c911149c2daa37c9f85';
const WXT_SOURCE = 'https://github.com/wxt-dev/wxt/blob/f04974ce8f1152b158a599321ef66999f526e5f9/LICENSE';
const WXT_LICENSE = fileURLToPath(new URL('./wxt-0.21.5-LICENSE.txt', import.meta.url));
const sort = (a,b) => a < b ? -1 : a > b ? 1 : 0;
const lf = value => value.replace(/\r\n/g, '\n');
const hash = data => createHash('sha256').update(data).digest('hex');

export function parseLicense(expression) {
  if (typeof expression !== 'string' || expression.length > 300 ||
      !/^[A-Za-z0-9.() +\t-]+$/.test(expression)) throw new Error('Missing or malformed SPDX expression');
  const tokens = expression.match(/[A-Za-z0-9.+-]+|[()]/g) ?? [];
  let position = 0;
  const ids = new Set();
  if (tokens.includes('WITH')) throw new Error('SPDX WITH exceptions need separate review');
  function atom(depth) {
    if (depth > 18) throw new Error('SPDX nesting limit exceeded');
    const token = tokens[position++];
    if (token === '(') {
      or(depth + 1);
      if (tokens[position++] !== ')') throw new Error('Unbalanced SPDX parentheses');
    } else {
      if (!ALLOWED.has(token)) throw new Error('Unreviewed SPDX license: ' + (token ?? '(missing)'));
      ids.add(token);
    }
  }
  function and(depth) {
    atom(depth);
    while (tokens[position] === 'AND') { position++; atom(depth); }
  }
  function or(depth) {
    and(depth);
    while (tokens[position] === 'OR') { position++; and(depth); }
  }
  or(0);
  if (position !== tokens.length) throw new Error('Malformed SPDX expression');
  return {
    expression: tokens.join(' ').replace(/\( /g, '(').replace(/ \)/g, ')'),
    ids: [...ids].sort(sort),
  };
}

export function assertNoExhibitBAttachment(text, file) {
  const normalized = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
  if (normalized.includes('this source code form is incompatible with secondary licenses') ||
      /spdx-license-identifier\s*:\s*mpl-2\.0-no-copyleft-exception/i.test(text))
    throw new Error('Mediabunny Exhibit B attachment in ' + file);
}

async function listFiles(dir, relativeDir = '') {
  const found = [];
  for (const entry of (await readdir(join(dir, relativeDir), { withFileTypes: true }))
    .sort((a,b) => sort(a.name,b.name))) {
    const name = relativeDir ? relativeDir + '/' + entry.name : entry.name;
    if (entry.isDirectory()) found.push(...await listFiles(dir, name));
    else if (entry.isFile()) found.push(name);
    else throw new Error('Unexpected non-regular Mediabunny package entry: ' + name);
  }
  return found;
}

async function mediabunnyReview(directory, version, license) {
  if (version !== '1.66.8' || license !== 'MPL-2.0') throw new Error('Unreviewed Mediabunny package or license');
  const rawLicense = await readFile(join(directory, 'LICENSE'));
  if (hash(rawLicense) !== MPL_SHA256) throw new Error('Mediabunny exact MPL text changed; re-review required');
  // The hashed full license includes Exhibit B's template. The template is not
  // itself attaching it to Covered Software; scan the rest of the exact package.
  const files = await listFiles(directory);
  if (!files.some(name => name.startsWith('src/') && name.endsWith('.ts')))
    throw new Error('Mediabunny Source Code Form is missing');
  for (const file of files) {
    if (file === 'LICENSE') continue;
    const bytes = await readFile(join(directory, file));
    assertNoExhibitBAttachment(bytes.toString('utf8'), file);
    // Maps can contain newline-escaped source text. Decode strings to catch
    // an attached notice across the normal source line/comment boundary.
    if (file.endsWith('.map')) {
      const map = JSON.parse(bytes.toString('utf8'));
      for (const content of map.sourcesContent ?? []) if (typeof content === 'string')
        assertNoExhibitBAttachment(content, file + ' sourcesContent');
    }
  }
  return { exhibitB: 'not-attached-in-scanned-package', filesScanned: files.length - 1, licenseSha256: MPL_SHA256 };
}

const json = async file => JSON.parse(await readFile(file, 'utf8'));
const inside = (root, child) => {
  const rel = relative(root, child);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
};
async function resolvePackage(root, parent, name) {
  if (!NAME.test(name)) throw new Error('Unsupported npm package name: ' + name);
  for (let current = parent; inside(root,current); current = dirname(current)) {
    if (basename(current) !== 'node_modules') {
      try { return await realpath(join(current, 'node_modules', name)); }
      catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error; }
    }
    if (current === root) break;
  }
}

async function packageNotices(directory, packageId, license) {
  const names = (await readdir(directory, { withFileTypes: true })).filter(entry => NOTICE.test(entry.name));
  const files = [];
  for (const entry of names.sort((a,b) => sort(a.name,b.name))) {
    if (!entry.isFile()) throw new Error('Unexpected license-file entry in ' + packageId + ': ' + entry.name);
    const text = await readFile(join(directory, entry.name), 'utf8');
    if (!text.trim() || text.includes('\0') || text.includes('\uFFFD')) throw new Error('Unreadable license file: ' + packageId + '/' + entry.name);
    files.push({ file: entry.name, sha256: hash(lf(text)), text: lf(text) });
  }
  if (files.some(file => /^(?:licen[cs]e|copying)(?:[._ -]|$)/i.test(file.file))) return { files };
  if (packageId === 'wxt@0.21.5' && license === 'MIT') {
    const text = lf(await readFile(WXT_LICENSE,'utf8'));
    if (hash(text) !== WXT_LICENSE_SHA256) throw new Error('Pinned WXT MIT text differs from reviewed upstream');
    return { files:[{ file:'upstream LICENSE', sha256:hash(text), text }], upstreamLicenseSource: WXT_SOURCE };
  }
  const source = MANUAL.get(packageId);
  if (!source || license !== 'MIT' ||
      !/^## License\s+MIT\s*$/im.test(await readFile(join(directory, 'README.md'), 'utf8')))
    throw new Error('Missing shipped license text: ' + packageId);
  return { files, metadataOnly: source };
}

function lockVersions(lock) {
  const lfLock = lf(lock);
  const start = lfLock.indexOf('\npackages:\n');
  const end = lfLock.indexOf('\nsnapshots:\n', start);
  if (start < 0 || end < 0) throw new Error('Unrecognized pnpm v9 lockfile layout');
  return new Set([...lfLock.slice(start,end).matchAll(/^  (?:'([^']+)'|([\w@/.-][^:\n]*)):\s*$/gm)]
    .map(match => match[1] ?? match[2]));
}

export async function inventory(directory) {
  const root = await realpath(directory);
  const lock = await readFile(join(root, 'pnpm-lock.yaml'), 'utf8');
  const locked = lockVersions(lock);
  const workspaces = new Set([root]);
  for (const group of ['apps', 'packages']) {
    for (const child of await readdir(join(root,group), { withFileTypes:true })) {
      if (!child.isDirectory()) continue;
      const dir = join(root,group,child.name);
      try { await lstat(join(dir,'package.json')); workspaces.add(await realpath(dir)); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }

  const visited = new Set(), inventory = new Map(), omittedPeers = new Set();
  async function visit(dir, bundledTooling = false) {
    if (visited.has(dir)) return;
    if (!inside(root,dir)) throw new Error('Production resolution escaped the workspace');
    visited.add(dir);
    const m = await json(join(dir,'package.json'));
    if (typeof m.name !== 'string' || !NAME.test(m.name)) throw new Error('Invalid production package identity');
    const id = m.name + '@' + m.version;
    if (!workspaces.has(dir)) {
      if (!VERSION.test(m.version) || !locked.has(id)) throw new Error('Installed production package absent from lockfile: ' + id);
      if (m.os?.length || m.cpu?.length || m.libc?.length) throw new Error('Platform-specific production package needs review: ' + id);
      const parsed = parseLicense(m.license);
      const { files, metadataOnly, upstreamLicenseSource } = await packageNotices(dir, id, parsed.expression);
      if (bundledTooling && (!['wxt@0.21.5','@wxt-dev/browser@0.3.10'].includes(id) || parsed.expression !== 'MIT'))
        throw new Error('Unreviewed rendered tooling package: ' + id);
      const review = m.name === 'mediabunny' ? await mediabunnyReview(dir,m.version,parsed.expression) : undefined;
      const value = {
        name:m.name, version:m.version, license:parsed.expression, licenseIds:parsed.ids,
        source:'https://registry.npmjs.org/' + m.name + '/-/' + m.name.split('/').at(-1) + '-' + m.version + '.tgz',
        licenseFiles:files.map(({ file,sha256 }) => ({ file,sha256 })),
        ...(metadataOnly ? { metadataOnly, needsDistributionReviewIfBundled:true } : {}),
        ...(review ? { review } : {}),
        ...(bundledTooling ? { bundledTooling:true } : {}),
        ...(upstreamLicenseSource ? { upstreamLicenseSource } : {}),
        files,
      };
      const prior = inventory.get(id);
      if (prior && JSON.stringify(prior) !== JSON.stringify(value)) throw new Error('Conflicting installed license evidence: ' + id);
      inventory.set(id,value);
    }
    if (bundledTooling) return;
    if (Object.keys(m.optionalDependencies ?? {}).length)
      throw new Error('Runtime optional dependencies need a portable-inventory review: ' + id);
    const names = new Set([...Object.keys(m.dependencies ?? {}), ...Object.keys(m.peerDependencies ?? {})]);
    for (const name of [...names].sort(sort)) {
      const target = await resolvePackage(root,dir,name);
      if (!m.dependencies?.[name] && m.peerDependenciesMeta?.[name]?.optional) {
        if (id !== 'esrap@2.4.2' || name !== '@typescript-eslint/types' || target)
          throw new Error('Optional production peer needs a portable-inventory review: ' + id + ' → ' + name);
        omittedPeers.add(id + ' → ' + name + ' (absent optional type peer)');
        continue;
      }
      if (!target) throw new Error('Missing installed production dependency: ' + id + ' → ' + name);
      if ((await json(join(target,'package.json'))).name !== name)
        throw new Error('Unreviewed npm alias: ' + id + ' → ' + name);
      await visit(target);
    }
  }
  for (const dir of [...workspaces].sort(sort)) await visit(dir);

  // Separately reviewed build-module provenance identifies these two dev-graph
  // runtime modules. Do not treat WXT's full compiler/tooling graph as shipped.
  const tooling = await resolvePackage(root,join(root,'apps','extension'),'wxt');
  if (!tooling) throw new Error('Installed WXT provenance package unavailable');
  await visit(tooling,true);
  const toolingBrowser = await resolvePackage(root,tooling,'@wxt-dev/browser');
  if (!toolingBrowser) throw new Error('Installed WXT browser runtime unavailable');
  await visit(toolingBrowser,true);

  const packages = [...inventory.keys()].sort(sort).map(key => inventory.get(key));
  const bunny = packages.find(p => p.name === 'mediabunny');
  if (!bunny?.review) throw new Error('Reviewed Mediabunny dependency vanished from production inventory');
  const publicMpl = await readFile(join(root,MPL_NOTICE));
  if (hash(lf(publicMpl.toString('utf8'))) !== MPL_SHA256) throw new Error('Packaged Mediabunny MPL notice differs from reviewed text');
  return { schemaVersion:1, scope:SCOPE, lockfileSha256:hash(lf(lock)), omittedOptionalPeers:[...omittedPeers].sort(sort), packages };
}

function markdown(proof) {
  const rows = proof.packages.map(p => '| ' + p.name + ' | ' + p.version + ' | `' + p.license + '` | ' +
    (p.metadataOnly ? '[Published metadata only](' + p.metadataOnly + '); review full text if bundled' :
      '[' + p.licenseFiles.map(f=>f.file).join(', ') + '](' + (p.upstreamLicenseSource ?? p.source) + ')' +
      (p.bundledTooling ? ' (rendered tooling exception)' : '')) + ' |');
  return [
    '# Third-party notices', '', 'Generated by `node scripts/supply-chain/check-licenses.mjs --write`.', '',
    'This is a conservative inventory of the installed workspace production graph, not a claim that each package contributes bytes to each artifact. Non-package assets and unrendered dev-only tooling are outside this inventory; WXT runtime modules confirmed by build-module provenance are explicitly labeled. Nothing here changes the license applicable to Earlier’s own files.',
    '', 'Packaged license texts and exceptions: [THIRD_PARTY_NOTICES.txt](' + PUBLIC_NOTICE + ').',
    'Mediabunny 1.66.8: [upstream](https://github.com/Vanilagy/mediabunny), [exact package with source](https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.8.tgz), [MPL-2.0 text](' + MPL_NOTICE + '). The installed package was checked separately for an attached Exhibit B notice; the standard template in the MPL itself is not an attachment.',
    '', '| Package | Version | Declared SPDX expression | Evidence |','| --- | --- | --- | --- |', ...rows,
    '', 'Platform portability: ' + (proof.omittedOptionalPeers.join('; ') || 'no omitted optional production peers') + '.',
    'Metadata-only entries lack a shipped full license text; verify the correct notices if they are included in a distribution. This mechanical audit is not a legal sign-off.', '',
  ].join('\n');
}
function packaged(proof) {
  const parts = [
    'EARLIER THIRD-PARTY LICENSE INVENTORY', 'Conservative production graph; not a declaration of bundled components.',
    'No change to Earlier’s own license. License evidence is reproduced where supplied by the package.',
    'For declarations without shipped license text, review complete notices separately if bundled.',
  ];
  for (const p of proof.packages) {
    parts.push('', p.name + ' ' + p.version + ' — ' + p.license, 'Exact package source: ' + p.source);
    if (p.upstreamLicenseSource) parts.push('Pinned upstream license: ' + p.upstreamLicenseSource);
    if (p.metadataOnly) parts.push('Publisher declaration (no full license shipped): ' + p.metadataOnly);
    if (p.review) parts.push('Upstream: https://github.com/Vanilagy/mediabunny', 'Unmodified MPL text: mediabunny-MPL-2.0.txt');
    for (const file of p.files) {
      if (p.review && file.file === 'LICENSE') continue;
      parts.push('', p.name + ' ' + p.version + ' / ' + file.file, file.text.replace(/\n$/, ''));
    }
  }
  return parts.join('\n') + '\n';
}

async function main() {
  const [action, option, output, ...rest] = process.argv.slice(2);
  if (!['--check','--write'].includes(action) || rest.length ||
      (option !== undefined && (option !== '--json-output' || !output))) throw new Error('Usage: check-licenses.mjs --check|--write [--json-output FILE]');
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const state = await inventory(root);
  for (const [name,expected] of [[ROOT_NOTICE, markdown(state)],[PUBLIC_NOTICE, packaged(state)]]) {
    const location = join(root,name);
    if (action === '--write') await writeFile(location,expected);
    else if (lf(await readFile(location,'utf8')) !== expected) throw new Error('Stale generated notices: ' + name + '; use --write');
  }
  if (output) await writeFile(resolve(output),JSON.stringify({
    ...state, packages:state.packages.map(({files:_files,...p})=>p),
  },null,2)+'\n');
  console.log('Verified ' + state.packages.length + ' production and reviewed tooling package versions; generated notices and exact Mediabunny MPL checked.');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main().catch(error => { console.error(error.message); process.exitCode = 1; });
