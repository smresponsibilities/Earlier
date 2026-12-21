// Builds the three store packages from clean exports of the exact candidate
// commit, records content hashes, and — with --compare — rebuilds a second
// independent export and proves the extension content is identical. It writes
// a local receipt plus sha256 checksums; it never uploads, tags, or publishes.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const browsers = ['chrome', 'edge', 'firefox'];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const isWindows = process.platform === 'win32';

const args = process.argv.slice(2);
const option = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
const expectedSha = option('--expected-sha');
const compare = args.includes('--compare');
const outArg = option('--out') ?? 'tests/artifacts/release';
const outDir = isAbsolute(outArg) ? outArg : join(repoRoot, outArg);

function run(file, argv, cwd, timeout = 900_000) {
  execFileSync(file, argv, { cwd, stdio: 'inherit', timeout });
}

// pnpm ships as a command shim on Windows; go through the command interpreter
// with a fixed argument list instead of an ad-hoc shell string.
function runPnpm(argv, cwd) {
  if (isWindows) run('cmd.exe', ['/d', '/c', 'pnpm', ...argv], cwd);
  else run('pnpm', argv, cwd);
}

async function wxtCli(root) {
  const packageJsonPath = join(root, 'apps', 'extension', 'node_modules', 'wxt', 'package.json');
  const { bin } = JSON.parse(await readFile(packageJsonPath, 'utf8'));
  assert(bin?.wxt, 'The pinned wxt package does not expose its CLI binary.');
  return join(dirname(packageJsonPath), bin.wxt);
}

// Same definition as scripts/smoke/run-windows-smoke.ps1 Tree-Hash: ordinal
// sorted "posix-relative-path sha256" lines, newline terminated.
async function treeHash(directory) {
  const files = [];
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const child = join(current, entry.name);
      if (entry.isDirectory()) await walk(child);
      else files.push(child);
    }
  }
  await walk(directory);
  const lines = [];
  for (const file of files) {
    const rel = relative(directory, file).replaceAll('\\', '/');
    lines.push(rel + ' ' + sha256(await readFile(file)));
  }
  lines.sort();
  return sha256(Buffer.from(lines.join('\n') + '\n', 'utf8'));
}

async function buildPass(root) {
  const cli = await wxtCli(root);
  const outBase = join(root, 'apps', 'extension', '.output');
  const records = {};
  for (const browser of browsers) {
    run(process.execPath, [cli, 'zip', '-b', browser, '--mv3'], join(root, 'apps', 'extension'));
    const buildDir = join(outBase, browser + '-mv3');
    const manifest = await readFile(join(buildDir, 'manifest.json'));
    assert(manifest.length > 0, browser + ': packaged manifest is missing.');
    const zips = (await readdir(outBase)).filter(name => name.endsWith('-' + browser + '.zip'));
    assert.equal(zips.length, 1, browser + ': expected exactly one package zip, found ' + zips.length);
    records[browser] = {
      build_tree_sha256: await treeHash(buildDir),
      manifest_sha256: sha256(manifest),
      package_zip: zips[0],
      package_zip_sha256: sha256(await readFile(join(outBase, zips[0]))),
    };
  }
  const sources = (await readdir(outBase)).filter(name => name.endsWith('-sources.zip'));
  assert.equal(sources.length, 1, 'Expected exactly one AMO sources zip, found ' + sources.length);
  records.sources_zip = {
    package_zip: sources[0],
    package_zip_sha256: sha256(await readFile(join(outBase, sources[0]))),
  };
  return records;
}

async function exportTree() {
  const root = await mkdtemp(join(tmpdir(), 'earlier-release-'));
  const archive = join(root, 'candidate.tar');
  run('git', ['archive', '--format=tar', '--output', archive, 'HEAD'], repoRoot);
  const tree = join(root, 'candidate');
  await mkdir(tree);
  run('tar', ['-xf', archive, '-C', tree]);
  await rm(archive);
  runPnpm(['install', '--frozen-lockfile'], tree);
  return { root, tree };
}

const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
assert(/^[0-9a-f]{40}$/.test(head), 'HEAD is not a full commit SHA.');
if (expectedSha) assert.equal(head, expectedSha, 'Checked-out HEAD must equal the expected candidate SHA.');

await mkdir(outDir, { recursive: true });
const first = await exportTree();
const primary = await buildPass(first.tree);
const receipt = {
  candidate_sha: head,
  expected_sha: expectedSha ?? null,
  node: process.version,
  platform: process.platform + ' ' + process.arch,
  passes: { primary },
  verdict: null,
};

if (compare) {
  const second = await exportTree();
  const rebuild = await buildPass(second.tree);
  receipt.passes.rebuild = rebuild;
  const verdict = {};
  for (const browser of browsers) {
    const a = primary[browser];
    const b = rebuild[browser];
    verdict[browser] = {
      build_tree_identical: a.build_tree_sha256 === b.build_tree_sha256,
      manifest_identical: a.manifest_sha256 === b.manifest_sha256,
      package_zip_bytes_identical: a.package_zip_sha256 === b.package_zip_sha256,
    };
    assert(verdict[browser].build_tree_identical && verdict[browser].manifest_identical,
      browser + ': the second clean export produced different extension content.');
  }
  verdict.sources_zip = {
    package_zip_bytes_identical: primary.sources_zip.package_zip_sha256 === rebuild.sources_zip.package_zip_sha256,
  };
  receipt.verdict = verdict;
  await rm(second.root, { recursive: true, force: true });
}

// The uploaded artifact set: package zips copied next to the receipt.
const artifacts = [...browsers.map(browser => primary[browser].package_zip), primary.sources_zip.package_zip];
const lines = [];
for (const name of artifacts) {
  await cp(join(first.tree, 'apps', 'extension', '.output', name), join(outDir, name));
  const record = name.endsWith('-sources.zip')
    ? primary.sources_zip
    : primary[browsers.find(browser => name.endsWith('-' + browser + '.zip'))];
  lines.push(record.package_zip_sha256 + '  ' + name);
}
await rm(first.root, { recursive: true, force: true });
await writeFile(join(outDir, 'packages.sha256'), lines.join('\n') + '\n');
await writeFile(join(outDir, 'release-packages.json'), JSON.stringify(receipt, null, 2) + '\n');

const markdown = [
  '# Earlier release package receipt (DRAFT)', '',
  '- Candidate SHA: ' + head,
  '- Node: ' + process.version,
  '- Platform: ' + receipt.platform,
  '- Dual clean-export compare: ' + (compare ? 'run' : 'not requested'),
  '- Package zip timestamps may differ between exports; the build tree and manifest hashes are the reproducibility verdict.',
  '- This receipt packages and hashes store artifacts. It is not an upload, tag, Pages, or publication authorization.', '',
  '| Package | Build tree SHA-256 | Manifest SHA-256 | Package zip SHA-256 |',
  '| --- | --- | --- | --- |',
  ...browsers.map(browser => {
    const record = primary[browser];
    return '| ' + browser + ' | ' + record.build_tree_sha256 + ' | ' + record.manifest_sha256 + ' | ' + record.package_zip_sha256 + ' |';
  }),
  '| firefox sources | n/a | n/a | ' + primary.sources_zip.package_zip_sha256 + ' |',
  '',
  ...(receipt.verdict ? [
    '| Reproducibility verdict | Build tree | Manifest | Package zip |', '| --- | --- | --- | --- |',
    ...browsers.map(browser => '| ' + browser + ' | ' + (receipt.verdict[browser].build_tree_identical ? 'identical' : 'DIFFERENT')
      + ' | ' + (receipt.verdict[browser].manifest_identical ? 'identical' : 'DIFFERENT')
      + ' | ' + (receipt.verdict[browser].package_zip_bytes_identical ? 'identical' : 'container timestamps differ') + ' |'),
    '',
  ] : []),
  'Verify locally with `sha256sum --check packages.sha256` inside this directory.',
];
await writeFile(join(outDir, 'release-packages.md'), markdown.join('\n') + '\n');

console.log('Release packages written to ' + outDir);
for (const line of lines) console.log('  ' + line);

