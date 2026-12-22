// Removes a WXT target's build output before rebuilding it. WXT cleans its
// own target directory during `wxt build`, but cleaning a warm `.output` can
// race the writer and drop freshly emitted files (background.js) on Windows,
// failing `pnpm check:all` intermittently (T-36B). Deleting the target
// directory up front makes clean and warm runs behave identically.
import { rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const target = process.argv[2];
if (!['chrome', 'edge', 'firefox'].includes(target)) {
  console.error('Usage: node scripts/assets/clean-wxt-output.mjs <chrome|edge|firefox>');
  process.exit(1);
}
const dir = new URL(`../../apps/extension/.output/${target}-mv3/`, import.meta.url);
await rm(fileURLToPath(dir), { recursive: true, force: true });
console.log(`Cleaned apps/extension/.output/${target}-mv3`);