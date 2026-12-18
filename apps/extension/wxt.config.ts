import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'wxt';

export default defineConfig({
  zip: {
    sourcesRoot: fileURLToPath(new URL('../..', import.meta.url)),
    includeSources: ['LICENSE', 'TRADEMARKS.md', 'THIRD_PARTY_NOTICES.md', 'README.md', 'docs/roadmap.md', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
      'apps/extension/{entrypoints,public,media}/**', 'apps/extension/*.{json,ts}',
      'apps/demo-site/{src/**,*.html,*.json,*.ts}', 'packages/*/{package.json,src/**}'],
  },
  vite: () => ({ plugins: [svelte({
    compilerOptions: {
      // Ignore the checkout location so an extracted Firefox source ZIP builds identically.
      cssHash: ({ filename, name, css, hash }) => {
        const normalized = filename.replaceAll('\\', '/');
        const workspaceComponent = Math.max(normalized.lastIndexOf('/apps/'), normalized.lastIndexOf('/packages/'));
        const key = workspaceComponent >= 0 ? normalized.slice(workspaceComponent + 1) : name;
        return 'earlier-' + hash(key + '\\0' + css);
      },
    },
  })] }),
  manifest: ({ browser }) => ({
    name: '__MSG_extName__',
    description: '__MSG_extDesc__',
    default_locale: 'en',
    incognito: 'not_allowed',
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'self'; worker-src 'self'; connect-src 'none'",
    },
    // Session-only dedup, plus Chromium offscreen image processing. No host access. These optional capabilities
    // cannot be requested by this build; consent entry points come later.
    permissions: browser === 'firefox' ? ['storage', 'activeTab'] : ['storage', 'offscreen', 'activeTab'],
    optional_permissions: browser === 'firefox' ? ['history'] : ['history', 'tabGroups'],
    ...(browser === 'firefox' ? {
      browser_specific_settings: {
        gecko: {
          id: 'daystrip-dev@shivammahajan.com',
          strict_min_version: '126.0',
          data_collection_permissions: { required: ['none'] },
        },
      },
    } : {}),
  }),
});
