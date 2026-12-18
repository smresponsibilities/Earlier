// Serve instrumented fixture modules only from the Gate 7 loopback server.
// No pause or fault-injection hooks are present in the shipped extension.
const workerImport = "from './compaction-vault.ts';";
const stage = "    const row={id:key(snapshot.segmentId),";
const pruneCommit = "  await commit(db, [...STORE, ...SEARCH_STORES, 'settings'], tx => {";
const pruneUnlink = "  for (const frame of frames) await remove(dir, frame.file).catch(() => {});";
const publish = "    return row;\n  }catch(error){";

function replaceOnce(source, needle, replacement) {
  source = source.replaceAll('\r\n','\n');
  const at = source.indexOf(needle);
  if (at === -1 || source.indexOf(needle, at + needle.length) !== -1)
    throw new Error('Compaction crash fixture injection point changed');
  return source.slice(0,at) + replacement + source.slice(at+needle.length);
}

export function instrumentCrashFixture(path, point, source) {
  const pause = '    self.postMessage({ crashPoint: ' + JSON.stringify(point) + ' });\n' +
    '    await new Promise(() => {});\n';
  if (path === '/storage/vault-worker.ts' && point === 'prune-after-two') {
    const loop = '      for (const segment of selected) await purge(db, dir, bySegment.get(segment) ?? [], segment);';
    return replaceOnce(source, loop, `      let fixtureCompleted = 0;
      for (const segment of selected) {
        await purge(db, dir, bySegment.get(segment) ?? [], segment);
        if (++fixtureCompleted === 2) {
${pause}        }
      }`);
  }
  if (path === '/storage/vault-worker.ts' && ['prune-before-commit','prune-after-commit'].includes(point)) {
    const needle = point === 'prune-before-commit' ? pruneCommit : pruneUnlink;
    return replaceOnce(source,needle,pause+needle);
  }
  if (!['before-commit', 'after-commit'].includes(point)) throw new Error('Invalid crash fixture stage');
  if (path === '/storage/compaction-vault-worker.ts') {
    // Replace only the runtime import; the type-only import uses type syntax
    // but the same module string. Match the entire runtime declaration.
    const declaration = "import { captureReelSnapshot, inspectReel, publishReel } " + workerImport;
    return replaceOnce(source,declaration,declaration.replace("compaction-vault.ts'","compaction-vault.ts?crash="+point+"'"));
  }
  if (path !== '/storage/compaction-vault.ts') throw new Error('Invalid crash fixture module');
  const needle = point === 'before-commit' ? stage : publish;
  return replaceOnce(source,needle,pause+needle);
}

export function instrumentSoakTiming(source) {
  const lock = 'const value = await navigator.locks.request(DIRECTORY, async () => {';
  const handle = '        return handle(db, dir, input);';
  const begin = replaceOnce(source, lock, lock + '\n        const start = performance.now();');
  return replaceOnce(begin, handle, `        try { return await handle(db, dir, input); }
        finally { scope.postMessage({ fixtureLockMs: performance.now() - start, operation: input.kind }); }`);
}
