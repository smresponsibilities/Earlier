import { mount } from 'svelte';
import Overview from './Overview.svelte';
import { checkVaultMaintenance } from './data';
import { loadOnboarding } from '../welcome/state';
const target = document.getElementById('app');
if (!target) throw new Error('Missing overview mount');
// A normal extension-page worker does not require an alarms or offscreen permission.
async function start() {
  try {
    const settings = await loadOnboarding();
    if (settings?.onboardingCompleted) return await checkVaultMaintenance();
  } catch { /* Best effort: a storage refusal must not prevent opening the overview. */ }
  return undefined;
}
mount(Overview, { target, props: { startupMaintenance: start() } });
