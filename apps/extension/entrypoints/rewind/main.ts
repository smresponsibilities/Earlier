import { mount } from 'svelte';
import Overview from './Overview.svelte';
import { makeVaultClient } from '../../media/vault-client';
import { loadOnboarding } from '../welcome/state';
const target = document.getElementById('app');
if (!target) throw new Error('Missing overview mount');
// A normal extension-page worker does not require an alarms or offscreen permission.
async function start() {
  try {
    const settings = await loadOnboarding();
    if (settings?.onboardingCompleted) {
      const vault = makeVaultClient();
      try { return (await vault.request({kind:'maintenance'}) as {missingCount?: number}).missingCount ?? 0; }
      finally { vault.close(); }
    }
  } catch { /* Best effort: a storage refusal must not prevent opening the overview. */ }
  return 0;
}
mount(Overview, { target, props: { startupMissing: start() } });
