import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { inspectSource, scan } from './check-extension-sinks.mjs';

// These snippets are inert AST fixtures only; they are never executed.
test('reads JS/TS module and JSX/TSX variants in nested roots', async () => {
  const root = await mkdtemp(join(tmpdir(),'earlier-sink-'));
  try {
    const nested = join(root,'folder #1');
    await mkdir(nested);
    const extensions = ['.ts','.mts','.cts','.tsx','.js','.mjs','.cjs','.jsx'];
    for (const ext of extensions) {
      const jsx = ext.endsWith('x') ? 'const widget = <span />;\n' : '';
      await writeFile(join(nested,'member'+ext), jsx + 'node["innerHTML"] = "plain sample";');
    }
    await writeFile(join(nested,'notes.txt'), 'node.innerHTML = "plain sample";');
    await writeFile(join(nested,'ordinary.mjs'), 'node.textContent = "plain sample";');
    const results = await scan(root);
    assert.deepEqual(results.map(r => basename(r).split(':')[0]).sort(),extensions.map(ext => 'member'+ext).sort());
    for (const row of results) assert.match(row, /:[12]: disallowed markup sink innerHTML$/);
  } finally { await rm(root,{recursive:true,force:true}); }
});

test('preserves Svelte template and both script checks with inert literals', () => {
  const text = '<script module>let title = "plain sample"; node.outerHTML = title;</script>'
    + '<script>node.srcdoc = "plain sample";</script>'
    + '<div>{@html "plain sample"}</div>';
  const found = inspectSource(text,'test.svelte').join('\n');
  assert.match(found,/raw Svelte markup/);
  assert.match(found,/markup sink outerHTML/);
  assert.match(found,/markup sink srcdoc/);
  assert.deepEqual(inspectSource('<div>{"plain sample"}</div>','safe.svelte'),[]);
});

test('plain member-like strings and unrelated writers remain accepted', () => {
  assert.deepEqual(inspectSource('writer.write("innerHTML"); node.textContent = "plain sample";','safe.cjs'),[]);
});
