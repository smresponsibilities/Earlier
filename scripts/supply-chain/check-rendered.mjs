import { readFileSync } from 'node:fs';

const [, , report, licenseReport] = process.argv;
const inventory = JSON.parse(readFileSync(licenseReport, 'utf8'));
const allowed = new Set(inventory.packages
  .filter(p => !p.needsDistributionReviewIfBundled)
  .map(p => `${p.name}@${p.version}`));
const rendered = new Map();
for (const line of readFileSync(report, 'utf8').trim().split('\n')) {
  const { target, packages } = JSON.parse(line);
  const names = rendered.get(target) ?? new Set();
  packages.forEach(name => names.add(name));
  rendered.set(target, names);
}
for (const target of ['chrome', 'edge', 'firefox', 'demo']) {
  const names = rendered.get(target);
  const has = name => [...(names ?? [])].some(spec => spec.startsWith(name + '@'));
  if (!names || !has('svelte') || (target !== 'demo' && !has('mediabunny'))) {
    throw new Error(`Incomplete rendered module audit for ${target}`);
  }
  for (const name of names) {
    if (!allowed.has(name)) throw new Error(`Undocumented rendered dependency for ${target}: ${name}`);
  }
  console.log(`${target}: ${[...names].sort().join(', ')}`);
}
