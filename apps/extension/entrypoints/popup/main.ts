import { PolicyEngine, canonicalCaptureHost, parseCaptureUrl } from '@earlier/core';
import './site-monogram.css';
import { browser } from 'wxt/browser';
import { flushSync, mount } from 'svelte';
import '../../../../packages/ui/src/tokens.css';
import './popup.css';
import Popup from './Popup.svelte';
import { resolveActiveTab } from './active-tab';
import { exclusionHost } from './exclusion';
import { mountManualCapture } from './manual-capture';
import { mountForegroundSession } from './foreground-session';
import { mountRecovery } from './recovery';

const KEY = 'earlier-privacy-v1';
type Settings = { pauseUntil?: number; excludedDomains?: string[]; pageTextIndexing?: boolean };
const target = document.getElementById('app');
if (!target) throw new Error('Missing popup mount');

mount(Popup,{target});
flushSync();
function anchor(id: string): HTMLElement {
  const element = document.getElementById(id);
  if (!element) throw new Error('Missing popup control');
  return element;
}
const state = anchor('popup-status');
const domain = anchor('popup-domain');
const actions = anchor('popup-controls');
const drawer = anchor('popup-recovery-drawer') as HTMLDetailsElement;
const controls: HTMLButtonElement[] = [];
const setSessionScope = mountForegroundSession(anchor('popup-foreground-session'));
const action = (label: string, fn: () => Promise<void>) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  controls.push(button);
  button.addEventListener('click', event => {
    if (!event.isTrusted || button.disabled) return;
    for (const control of controls) control.disabled = true;
    void fn().then(refresh).catch(() => { state.textContent = 'Could not update local capture settings.'; }).finally(() => {
      for (const control of controls) control.disabled = false;
    });
  });
  actions.append(button, ' ');
};
async function settings(): Promise<Settings> {
  const raw = (await browser.storage.local.get(KEY))[KEY];
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Settings : {};
}
async function update(patch: (prior: Settings) => Settings) {
  if (!navigator.locks) throw new Error('Settings lock unavailable');
  await navigator.locks.request('earlier-popup-settings', async () => {
    const prior = await settings();
    await browser.storage.local.set({[KEY]: {...prior, ...patch(prior)}});
  });
}
let refreshGeneration = 0;
async function refresh() {
  const generation = ++refreshGeneration;
  const targetTab = () => resolveActiveTab().catch(() => null);
  let tab = await targetTab();
  // Popup focus and the toolbar's temporary tab grant can arrive after mount.
  // Retry status reads only; no capture, permission, or policy behavior changes.
  for (let i = 0; !tab && i < 6 && generation === refreshGeneration; i++) {
    await new Promise(resolve => window.setTimeout(resolve,100));
    if (generation !== refreshGeneration) return;
    tab = await targetTab();
  }
  const prior = await settings();
  if (generation !== refreshGeneration) return;
  const url = tab && parseCaptureUrl(tab.url);
  const now = Date.now();
  const paused = typeof prior.pauseUntil === 'number' && Number.isFinite(prior.pauseUntil) && prior.pauseUntil > now;
  const policy = new PolicyEngine({block:prior.excludedDomains,pauseUntil:prior.pauseUntil});
  const result = url && tab ? policy.decide({...tab,captureEnabled:true,foregroundGesture:true,
    focused:true,incognito:false,idleState:'active',navigationGeneration:0,consentGeneration:0,now}) : null;
  domain.textContent = url ? canonicalCaptureHost(url) : 'Switch to a web tab to save';
  state.dataset.mode = paused ? 'paused' : result === 'user-block' ? 'excluded'
    : result === 'allowed' ? 'ready' : result ? 'restricted' : 'unavailable';
  setSessionScope(tab, !paused && result === 'allowed');
  state.textContent = paused ? 'Screenshot saving paused until '+new Date(prior.pauseUntil!).toLocaleTimeString()
    : result === 'user-block' ? 'Excluded site'
    : result === 'allowed' ? 'Ready for manual saves'
    : result ? 'Protected page (cannot save)' : 'No eligible web tab';
  for (const b of controls) {
    if (b.textContent?.startsWith('Pause')) b.hidden = paused;
    if (b.textContent === 'Resume manual saving') b.hidden = !paused;
  }
  indexingBox.checked = prior.pageTextIndexing === true;
}
action('Pause 15 min', () => update(() => ({pauseUntil: Date.now() + 900_000})));
action('Pause 1 hour', () => update(() => ({pauseUntil: Date.now() + 3_600_000})));
action('Pause today', () => update(() => {
  const next = new Date();
  next.setHours(24, 0, 0, 0);
  return {pauseUntil: next.getTime()};
}));
action('Resume manual saving', () => update(() => ({pauseUntil: 0})));
action('Exclude this site', async () => {
  const tab = await resolveActiveTab();
  if (!tab) throw new Error('No eligible site');
  const host = exclusionHost(tab.url);
  await update(prior => ({excludedDomains: [...new Set([...(Array.isArray(prior.excludedDomains) ? prior.excludedDomains : []), host])]}));
});
// Opt-in page-context indexing (T-33): default off and independent of screenshots.
const indexingLabel = document.createElement('label');
indexingLabel.className = 'popup-indexing';
const indexingBox = document.createElement('input');
indexingBox.type = 'checkbox';
indexingLabel.append(indexingBox, document.createTextNode(' Index visible page text & scroll position'));
indexingBox.addEventListener('change', event => {
  if (!event.isTrusted) { event.preventDefault(); return; }
  const next = (event.target as HTMLInputElement).checked;
  void update(() => ({pageTextIndexing: next})).then(refresh).catch(() => {
    state.textContent = 'Could not update local capture settings.';
  });
});
actions.append(indexingLabel);
mountManualCapture(anchor('popup-manual-capture'));
mountRecovery(anchor('popup-recovery'));
action('Forget 15m',async () => {
  drawer.open = true;
  const preview = drawer.querySelector<HTMLButtonElement>('[data-quick-forget]');
  if (!preview) throw new Error('Missing local recovery control');
  preview.focus();
});
void refresh().catch(() => { state.dataset.mode = 'unavailable'; state.textContent = 'Could not read local capture settings.'; });
const refreshVisible = () => {
  if (document.visibilityState === 'visible') void refresh().catch(() => {});
};
window.addEventListener('focus',refreshVisible);
document.addEventListener('visibilitychange',refreshVisible);
