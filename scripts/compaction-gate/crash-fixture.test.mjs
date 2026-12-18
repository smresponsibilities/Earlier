import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { Script } from 'node:vm';
import { instrumentCrashFixture, instrumentSoakTiming } from './crash-fixture.mjs';

const fetchSource = name => readFile(new URL('../../packages/storage/src/'+name,import.meta.url),'utf8');
test('interruptions wrap real worker source at the two distinct publication points',async()=>{
  const [worker,publisher]=await Promise.all([fetchSource('compaction-vault-worker.ts'),fetchSource('compaction-vault.ts')]);
  for (const point of ['before-commit','after-commit']) {
    const wired=stripTypeScriptTypes(instrumentCrashFixture('/storage/compaction-vault-worker.ts',point,worker),{mode:'transform'});
    assert.equal(wired.split('compaction-vault.ts?crash='+point).length,2);
    const injected=stripTypeScriptTypes(instrumentCrashFixture('/storage/compaction-vault.ts',point,publisher.replace(/\r?\n/g,'\r\n')),{mode:'transform'});
    const pause=injected.indexOf('crashPoint: "'+point+'"');
    const firstWrite=injected.indexOf("await write('strip', strip)");
    const transaction=injected.indexOf('const committed = await');
    const returns=injected.indexOf('return row;');
    assert.ok(firstWrite>0 && transaction>firstWrite && returns>transaction);
    assert.ok(pause>firstWrite && pause<returns);
    assert.equal(pause<transaction,point==='before-commit');
    const match=/^import .+;$/gm;
    const clean=injected.replace(match,'').replace(/^export /gm,'');
    assert.doesNotThrow(()=>new Script(clean));
  }
  assert.doesNotMatch(publisher,/crashPoint/);
});
test('missing or duplicated source anchors fail closed, and only known fixture routes are allowed',()=>{
  assert.throws(()=>instrumentCrashFixture('/storage/compaction-vault.ts','after-commit',''),/injection point changed/);
  assert.throws(()=>instrumentCrashFixture('/storage/compaction-vault.ts','after-commit','    return row;\n  }catch(error){\n    return row;\n  }catch(error){'),/injection point changed/);
  assert.throws(()=>instrumentCrashFixture('/storage/vault-worker.ts','after-commit',''),/Invalid crash fixture module/);
  assert.throws(()=>instrumentCrashFixture('/storage/compaction-vault.ts','elsewhere',''),/Invalid crash fixture stage/);
});

test('prune interruption points wrap metadata commit without touching unlink order',async()=>{
  const publisher=await fetchSource('vault-worker.ts');
  for(const point of ['prune-before-commit','prune-after-commit']){
    const injected=instrumentCrashFixture('/storage/vault-worker.ts',point,publisher);
    const pause=injected.indexOf('crashPoint: "'+point+'"');
    const begins=injected.indexOf("await commit(db, [...STORE, ...SEARCH_STORES, 'settings']");
    const unlinks=injected.indexOf('for (const frame of frames) await remove(dir, frame.file)');
    assert.ok(pause>0&&begins>0&&unlinks>begins);
    assert.equal(pause<begins,point==='prune-before-commit');
    assert.ok(pause<unlinks);
    assert.doesNotThrow(()=>stripTypeScriptTypes(injected,{mode:'transform'}));
  }
  assert.doesNotMatch(publisher,/crashPoint/);
});

test('lock timing instrumentation wraps the real handler and stays outside production', async () => {
  const source = await fetchSource('vault-worker.ts');
  const timed = instrumentSoakTiming(source);
  const lock = timed.indexOf('await navigator.locks.request(DIRECTORY');
  const start = timed.indexOf('const start = performance.now()');
  const report = timed.indexOf('scope.postMessage({ fixtureLockMs');
  assert.ok(lock >= 0 && start > lock && report > start);
  assert.doesNotMatch(source, /fixtureLockMs/);
  assert.throws(() => instrumentSoakTiming(''), /injection point changed/);
  assert.doesNotThrow(() => stripTypeScriptTypes(timed, {mode:'transform'}));
});

test('multi-prune interruption waits for two complete purges including unlinks', async () => {
  const source = await fetchSource('vault-worker.ts');
  const staged = instrumentCrashFixture('/storage/vault-worker.ts','prune-after-two',source);
  const loop = staged.slice(staged.indexOf('let fixtureCompleted = 0'));
  assert.ok(loop.indexOf('await purge(') < loop.indexOf('++fixtureCompleted === 2'));
  assert.ok(loop.indexOf('++fixtureCompleted === 2') < loop.indexOf('crashPoint: "prune-after-two"'));
  assert.doesNotThrow(() => stripTypeScriptTypes(staged,{mode:'transform'}));
});
