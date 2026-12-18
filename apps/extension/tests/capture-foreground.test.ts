import { describe, expect, it, vi } from 'vitest';
import { readCaptureForeground } from '../entrypoints/popup/capture-foreground';

const one = { id: 1, focused: true, type: 'normal', incognito: false, width: 320, height: 200 };
const two = { ...one, id: 2 };
const tab = { id: 5, windowId: 1, active: true, status: 'complete', incognito: false, url: 'https://fixture.example/article' };

describe('T-16 foreground capture sampling', () => {
  it('uses the same explicit window before and after the tab lookup', async () => {
    const current = vi.fn(async () => one);
    const activeTabs = vi.fn(async (_id: number) => [tab]);
    expect(await readCaptureForeground({ current, activeTabs })).toEqual({ tabId: 5, windowId: 1, url: tab.url });
    expect(current).toHaveBeenCalledTimes(2);
    expect(activeTabs).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('rejects focused-window changes during lookup, even for the same page URL', async () => {
    const current = vi.fn(async () => one).mockResolvedValueOnce(one).mockResolvedValueOnce(two);
    expect(await readCaptureForeground({ current, activeTabs: async () => [tab] })).toBeNull();
    expect(await readCaptureForeground({ current: async () => two, activeTabs: async () => [tab] })).toBeNull();
    expect(await readCaptureForeground({
      current: async () => two, activeTabs: async () => [{ ...tab, id: 9, windowId: 2 }],
    })).toEqual({ tabId: 9, windowId: 2, url: tab.url });
  });

  it.each([
    { focused: false }, { type: 'popup' }, { incognito: true }, { id: -1 },
    { width: 319 }, { height: 199 }, { width: undefined }, { height: Infinity }, { state: 'minimized' },
  ])('rejects ineligible window before querying tabs %j', async patch => {
    const activeTabs = vi.fn(async () => [tab]);
    expect(await readCaptureForeground({ current: async () => ({ ...one, ...patch }), activeTabs })).toBeNull();
    expect(activeTabs).not.toHaveBeenCalled();
  });

  it('rejects absent, ambiguous, inactive and malformed tab responses', async () => {
    for (const tabs of [[], [tab, tab], [{ ...tab, active: false }], [{ ...tab, url: 'invalid' }]]) {
      expect(await readCaptureForeground({ current: async () => one, activeTabs: async () => tabs })).toBeNull();
    }
  });
});
