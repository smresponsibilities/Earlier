import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';

export default defineConfig({
  // The test-only packages live under scripts/storage-gate, not the app root.
  test: {
    testTimeout: 20_000,
    teardownTimeout: 5_000,
    include: ['scripts/storage-gate/vault.browser.test.ts'],
    browser: { enabled: true, provider: playwright(), api: { host:'127.0.0.1' }, connectTimeout:30_000, headless: true, instances: [{ browser: 'chromium' }] },
  },
});
