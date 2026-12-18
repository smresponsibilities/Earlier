import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';

export default defineConfig({
  // Standalone storage CI intentionally has no generated WXT project.
  esbuild: { tsconfigRaw: { compilerOptions: { target: 'ES2022' } } },
  resolve: { alias: { '@earlier/core': fileURLToPath(new URL('../../packages/core/src/policy.ts', import.meta.url)) } },
  // The test-only packages live under scripts/storage-gate, not the app root.
  test: {
    testTimeout: 20_000,
    teardownTimeout: 5_000,
    include: ['scripts/storage-gate/vault.browser.test.ts'],
    browser: { enabled: true, provider: playwright(), api: { host:'127.0.0.1' }, connectTimeout:30_000, headless: true, instances: [{ browser: 'chromium' }] },
  },
});
