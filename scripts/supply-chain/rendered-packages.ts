import { appendFileSync, readFileSync } from 'node:fs';

// Activated only in evidence builds. Module IDs stay local; the report contains package names and versions only.
export function renderedPackages(target: string) {
  const receipt = process.env.EARLIER_MODULE_REPORT;
  return {
    name: 'earlier-rendered-packages',
    generateBundle(_options: unknown, bundle: Record<string, { type: 'asset' } | {
      type: 'chunk'; modules: Record<string, { renderedLength: number }>;
    }>) {
      if (!receipt) return;
      const names = new Set<string>();
      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk') continue;
        for (const [id, module] of Object.entries(output.modules)) {
          if (module.renderedLength <= 0) continue;
          const normalized = id.replaceAll('\\', '/');
          const index = normalized.lastIndexOf('/node_modules/');
          if (index < 0) continue;
          const match = /^((?:@[^/]+\/)?[^/]+)/.exec(normalized.slice(index + 14));
          if (!match?.[1]) throw new Error('Cannot identify rendered dependency');
          const directory = normalized.slice(0, index + 14 + match[1].length);
          const pkg = JSON.parse(readFileSync(directory + '/package.json', 'utf8'));
          if (pkg.name !== match[1] || typeof pkg.version !== 'string') throw new Error('Invalid rendered package metadata');
          names.add(`${pkg.name}@${pkg.version}`);
        }
      }
      appendFileSync(receipt, JSON.stringify({ target, packages: [...names].sort() }) + '\n');
    },
  };
}
