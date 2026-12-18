import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../apps/extension/package.json', import.meta.url));
const ts = require('typescript');
const { parse } = require('svelte/compiler');
const prohibited = new Set(['innerHTML','outerHTML','insertAdjacentHTML','write','writeln','createContextualFragment','srcdoc']);
const scriptKinds = new Map([
  ['.ts', ts.ScriptKind.TS], ['.mts', ts.ScriptKind.TS], ['.cts', ts.ScriptKind.TS],
  ['.tsx', ts.ScriptKind.TSX],
  ['.js', ts.ScriptKind.JS], ['.mjs', ts.ScriptKind.JS], ['.cjs', ts.ScriptKind.JS],
  ['.jsx', ts.ScriptKind.JSX],
]);
function inspectScript(text, name, fails, kind) {
  const ast = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, kind);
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
function inspectMarkup(template, path, fails) {
  if (!template || typeof template !== 'object') return;
  if (template.type === 'HtmlTag') fails.push(path + ': disallowed raw Svelte markup');
  if (template.type === 'Attribute' && template.name === 'srcdoc') fails.push(path + ': disallowed iframe srcdoc');
  for (const value of Object.values(template)) {
    if (Array.isArray(value)) for (const child of value) inspectMarkup(child,path,fails);
    else inspectMarkup(value,path,fails);
  }
}
// These AST rules detect literal/direct source patterns only. They do not prove
// runtime sanitizer behavior or cover aliases and dynamically calculated members.
export function inspectSource(text, name) {
  const fails = [];
  const extension = extname(name);
  if (extension === '.svelte') {
    const ast = parse(text,{modern:true});
    inspectMarkup(ast.fragment,name,fails);
    for (const script of [ast.instance, ast.module]) if (script?.content)
      inspectScript(text.slice(script.content.start,script.content.end),name,fails,ts.ScriptKind.TS);
  } else if (scriptKinds.has(extension)) {
    inspectScript(text,name,fails,scriptKinds.get(extension));
  }
  return fails;
}

export async function scan(dir) {
  const fails = [];
  const entries = await readdir(dir,{withFileTypes:true});
  for (const entry of entries.sort((a,b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1)) {
    const path = join(dir,entry.name);
    if (entry.isDirectory()) fails.push(...await scan(path));
    else if (entry.isFile() && (scriptKinds.has(extname(path)) || extname(path) === '.svelte'))
      fails.push(...inspectSource(await readFile(path,'utf8'),path));
  }
  return fails;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const roots = ['../../apps/extension/entrypoints/', '../../apps/extension/media/', '../../packages/ui/src/'];
  const fails = (await Promise.all(roots.map(root => scan(fileURLToPath(new URL(root,import.meta.url)))))).flat();
  if (fails.length) throw new Error(fails.join('\n'));
  console.log('No direct markup sinks in extension entrypoints, media, and shared UI.');
}
