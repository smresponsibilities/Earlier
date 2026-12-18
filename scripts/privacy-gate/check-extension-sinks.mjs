import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../apps/extension/package.json', import.meta.url));
const ts = require('typescript');
const { parse } = require('svelte/compiler');
const prohibited = new Set(['innerHTML','outerHTML','insertAdjacentHTML','write','writeln','createContextualFragment','srcdoc']);
const fails = [];
function inspectScript(text, name) {
  const ast = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  function visit(node) {
    const member = ts.isPropertyAccessExpression(node) ? node.name.text
      : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : undefined;
    const isDocumentWrite = member === 'write' || member === 'writeln';
    if (member && prohibited.has(member) &&
        (!isDocumentWrite || node.expression.getText(ast) === 'document')) {
      const {line} = ast.getLineAndCharacterOfPosition(node.getStart(ast));
      fails.push(name + ':' + (line+1) + ': disallowed markup sink ' + member);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
}
function inspectMarkup(template, path) {
  if (!template || typeof template !== 'object') return;
  if (template.type === 'HtmlTag') fails.push(path + ': disallowed raw Svelte markup');
  if (template.type === 'Attribute' && template.name === 'srcdoc') fails.push(path + ': disallowed iframe srcdoc');
  for (const value of Object.values(template)) {
    if (Array.isArray(value)) for (const child of value) inspectMarkup(child,path);
    else inspectMarkup(value,path);
  }
}
async function scan(dir) {
  for (const entry of await readdir(dir,{withFileTypes:true})) {
    const url = new URL(entry.name + (entry.isDirectory() ? '/' : ''),dir);
    if (entry.isDirectory()) await scan(url);
    else if (entry.name.endsWith('.ts') || entry.name.endsWith('.svelte')) {
      const text = await readFile(url,'utf8');
      const name = fileURLToPath(url);
      if (entry.name.endsWith('.svelte')) {
        const ast = parse(text,{modern:true});
        inspectMarkup(ast.fragment,name);
        for (const script of [ast.instance, ast.module]) if (script?.content)
          inspectScript(text.slice(script.content.start,script.content.end),name);
      } else inspectScript(text,name);
    }
  }
}
for (const subdir of ['entrypoints','media']) await scan(new URL('../../apps/extension/'+subdir+'/',import.meta.url));
await scan(new URL('../../packages/ui/src/',import.meta.url));
if (fails.length) throw new Error(fails.join('\n'));
console.log('No direct markup sinks in extension entrypoints, media, and shared UI.');
