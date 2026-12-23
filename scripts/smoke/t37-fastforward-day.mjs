// RETIRED (T-37E): this script used to seed synthetic blobs straight into
// vault-worker to simulate a 24h+ multi-persona day, which bypassed
// captureVisibleTab, tier2-capture, pageContextScript, dHash, PolicyEngine,
// and real browser focus transitions. The seeded-only simulation is gone.
// The replacement is scripts/smoke/t37-real-capture-day.mjs: every retained
// frame now originates from genuine browser.tabs.captureVisibleTab through
// the real Tier 2 pipeline while Alex, Maya, and Sam browse live fixture
// tabs, and the only storage mutation is the documented test-only timestamp
// aging of already-captured genuine frames. This shim keeps the old command
// line working by delegating to the real-capture suite.
import { spawnSync } from 'node:child_process';

const engine = process.env.EARLIER_WALKTHROUGH_BROWSER === 'edge' ? 'edge' : 'chrome';
console.warn(`[retired] t37-fastforward-day.mjs is a delegator; running the real-capture persona day for ${engine}...`);
const result = spawnSync(process.execPath, ['scripts/smoke/t37-real-capture-day.mjs'], {
  stdio: 'inherit',
  env: { ...process.env, EARLIER_WALKTHROUGH_BROWSER: engine },
});
process.exitCode = result.status ?? 1;
