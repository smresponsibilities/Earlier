// Regenerate `apps/extension/public/_locales/en/messages.json` from the typed
// English catalog in `packages/core/src/ui-strings.ts` (T-17/T-36). Chrome
// locale keys are [a-z0-9_] and substitutions are $1,$2,…; the catalog's
// {0},{1},… placeholders are converted here. Non-catalog keys (the manifest
// brand strings) are preserved verbatim. A unit test asserts exact parity, so
// an out-of-sync checkout fails `pnpm check:all` instead of shipping.
import { readFile, writeFile } from 'node:fs/promises';

const locale = new URL('../../apps/extension/public/_locales/en/messages.json', import.meta.url);
const existing = JSON.parse(await readFile(locale, 'utf8'));
const { UI_STRINGS } = await import('../../packages/core/src/ui-strings.ts');

const messages = {};
for (const [key, value] of Object.entries(existing)) if (!(key in UI_STRINGS)) messages[key] = value;
for (const [key, template] of Object.entries(UI_STRINGS)) {
  if (!/^[a-z0-9_]+$/u.test(key)) throw new Error('Invalid locale key: ' + key);
  if (template.includes('$')) throw new Error('Literal $ is not locale-safe: ' + key);
  messages[key] = { message: template.replace(/\{(\d+)\}/gu, (_, index) => '$' + (Number(index) + 1)) };
}
await writeFile(locale, JSON.stringify(messages, null, 2) + '\n');
console.log('Synced ' + Object.keys(UI_STRINGS).length + ' catalog keys into _locales/en/messages.json.');