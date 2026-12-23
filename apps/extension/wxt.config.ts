import { renderedPackages } from '../../scripts/supply-chain/rendered-packages';
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'wxt';

const icons = { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png', 48: 'icons/icon-48.png', 128: 'icons/icon-128.png' };

export default defineConfig({
  zip: {
    sourcesRoot: fileURLToPath(new URL('../..', import.meta.url)),
    includeSources: ['LICENSE', 'TRADEMARKS.md', 'THIRD_PARTY_NOTICES.md', 'README.md', 'docs/roadmap.md', 'scripts/assets/generate-icons.mjs', 'scripts/assets/clean-wxt-output.mjs', 'scripts/supply-chain/rendered-packages.ts', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
      'apps/extension/{entrypoints,public,media}/**', 'apps/extension/*.{json,ts}',
      'apps/demo-site/{src/**,public/**,*.html,*.json,*.ts}', 'packages/*/{package.json,src/**}'],
  },
  vite: ({ browser }) => ({ plugins: [renderedPackages(browser), svelte({
    compilerOptions: {
      // Ignore the checkout location so an extracted Firefox source ZIP builds identically.
      cssHash: ({ filename, name, css, hash }) => {
        const normalized = filename.replaceAll('\\', '/');
        const workspaceComponent = Math.max(normalized.lastIndexOf('/apps/'), normalized.lastIndexOf('/packages/'));
        const key = workspaceComponent >= 0 ? normalized.slice(workspaceComponent + 1) : name;
        return 'earlier-' + hash(key + '\\0' + css);
      },
    },
  })],
  // Extension pages run on evergreen browsers with native modulepreload, so
  // the Vite preload polyfill chunk is dead weight in the popup budget.
  build: { modulePreload: false },
  // Module workers (the vault client spawns {type:'module'} workers) so the
  // lazy mediabunny load inside reel-redact can code-split.
  worker: { format: 'es' } }),
  manifest: ({ browser }) => ({
    name: '__MSG_extName__',
    description: '__MSG_extDesc__',
    default_locale: 'en',
    icons,
    action: { default_icon: icons },
    incognito: 'not_allowed',
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'self'; worker-src 'self'; connect-src 'none'",
    },
    // Toolbar capture uses activeTab; scripting injects the opt-in page-context
    // helper (T-33) and restores jump-back scroll. History and Chromium tab
    // capture require runtime consent; no host permissions.
    permissions: browser === 'firefox' ? ['storage', 'activeTab', 'scripting'] : ['storage', 'offscreen', 'activeTab', 'scripting'],
    optional_permissions: browser === 'firefox' ? ['history', 'alarms', 'idle'] : ['history', 'tabCapture', 'alarms', 'idle'],
    optional_host_permissions: ['http://*/*', 'https://*/*'],
    ...(browser === 'firefox' ? {
      browser_specific_settings: {
        gecko: {
          id: 'earlier@shivammahajan.com',
          strict_min_version: '126.0',
          data_collection_permissions: { required: ['none'] },
        },
      },
    } : { commands: { 'stop-session': { description: 'Stop the active Earlier recording session' } } }),
  }),
});
