import { describe, expect, it } from 'vitest';
import { UI_STRINGS, formatString } from '../../../packages/core/src/ui-strings';
import { setStringFallback, t } from '../../../packages/ui/src/i18n';
import locale from '../public/_locales/en/messages.json';

describe('UI string catalog and _locales parity (T-17/T-36)', () => {
  it('keeps every catalog key in _locales/en with $n placeholders', () => {
    const messages = locale as unknown as Record<string, {message?: string}>;
    for (const [key, template] of Object.entries(UI_STRINGS)) {
      expect(messages[key], 'missing locale key ' + key).toBeDefined();
      const expected = template.replace(/\{(\d+)\}/gu, (_, index: string) => '$' + (Number(index) + 1));
      expect(messages[key]?.message, 'mismatched message for ' + key).toBe(expected);
    }
  });
  it('keeps the locale file free of unknown catalog keys', () => {
    const messages = locale as unknown as Record<string, {message?: string}>;
    const known = new Set([...Object.keys(UI_STRINGS), 'extName', 'extDesc']);
    for (const key of Object.keys(messages)) expect(known.has(key), 'unexpected locale key ' + key).toBe(true);
  });
  it('formats positional substitutions and falls back to the registered catalog', () => {
    expect(formatString('Pin {0} to local recovery? No tabs will close.', ['a.example'])).toBe('Pin a.example to local recovery? No tabs will close.');
    expect(formatString('{0} days', [7])).toBe('7 days');
    expect(formatString('{2} stays', [1])).toBe('{2} stays');
    setStringFallback({test_key_only: 'Fallback {0} text'});
    expect(t('test_key_only', 'demo')).toBe('Fallback demo text');
    expect(t('missing_key_xyz')).toBe('missing_key_xyz');
    setStringFallback(undefined);
  });
});