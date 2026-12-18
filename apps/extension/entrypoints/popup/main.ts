import { browser } from 'wxt/browser';
import { mountManualCapture } from './manual-capture';

const KEY = 'earlier-privacy-v1';
type Settings = { pauseUntil?: number; excludedDomains?: string[] };
const target = document.getElementById('app');
if (!target) throw new Error('Missing popup mount');

const heading = document.createElement('h1');
heading.textContent = 'Earlier';
const summary = document.createElement('p');
summary.textContent = 'Organizes saved screenshots and imported visits. Capture is manual.';
const quick = document.createElement('section');
quick.setAttribute('aria-label', 'Capture controls');
const state = document.createElement('p');
state.setAttribute('role', 'status');
const actions = document.createElement('p');
const controls: HTMLButtonElement[] = [];
const action = (label: string, fn: () => Promise<void>) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  controls.push(button);
  button.addEventListener('click', event => {
    if (!event.isTrusted || controls.some(control => control.disabled && control === button)) return;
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
async function refresh() {
  const prior = await settings();
  state.textContent = typeof prior.pauseUntil === 'number' && prior.pauseUntil > Date.now()
    ? 'Screenshot saving paused until ' + new Date(prior.pauseUntil).toLocaleTimeString()
    : 'Ready for manual saves';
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
  const win = await browser.windows.getCurrent();
  if (win.type !== 'normal' || !win.focused || win.incognito !== false || win.id === undefined) throw new Error('No eligible window');
  const [tab] = await browser.tabs.query({active:true, windowId:win.id});
  if (!tab?.url || tab.incognito !== false) throw new Error('No eligible site');
  const url = new URL(tab.url);
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) throw new Error('No eligible site');
  const host = url.hostname;
  await update(prior => ({excludedDomains: [...new Set([...(Array.isArray(prior.excludedDomains) ? prior.excludedDomains : []), host])]}));
});
quick.append(state, actions);
target.append(heading, summary, quick);
mountManualCapture(target);
void refresh().catch(() => { state.textContent = 'Could not read local capture settings.'; });
