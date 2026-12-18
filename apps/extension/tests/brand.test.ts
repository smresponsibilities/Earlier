import { describe, expect, it } from 'vitest';
import { browser } from 'wxt/browser';
import { BRAND, FOUNDATION } from '@earlier/core';
import messages from '../public/_locales/en/messages.json';

describe('T-01 privacy and branding', () => {
  it('keeps manifest localization and runtime branding in parity', () => {
    expect(messages.extName.message).toBe(BRAND.name);
    expect(messages.extDesc.message).toBe(BRAND.description);
  });

  it('keeps recording, host access and page text off', () => {
    expect(FOUNDATION).toEqual({
      captureEnabled: false,
      hostAccessEnabled: false,
      pageTextEnabled: false,
    });
  });

  it('runs with the in-memory extension implementation', async () => {
    await browser.storage.local.set({ captureEnabled: false });
    try {
      expect(await browser.storage.local.get('captureEnabled')).toEqual({ captureEnabled: false });
    } finally {
      await browser.storage.local.remove('captureEnabled');
    }
  });
});
