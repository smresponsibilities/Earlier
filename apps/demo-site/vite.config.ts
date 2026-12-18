import { renderedPackages } from '../../scripts/supply-chain/rendered-packages';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

export default defineConfig({ base: './', plugins: [renderedPackages('demo'), svelte({
    compilerOptions: {
      // Ignore the checkout location so an extracted Firefox source ZIP builds identically.
      cssHash: ({ filename, name, css, hash }) => {
        const normalized = filename.replaceAll('\\', '/');
        const workspaceComponent = Math.max(normalized.lastIndexOf('/apps/'), normalized.lastIndexOf('/packages/'));
        const key = workspaceComponent >= 0 ? normalized.slice(workspaceComponent + 1) : name;
        return 'earlier-' + hash(key + '\\0' + css);
      },
    },
  })] });
