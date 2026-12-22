import { describe, expect, it } from 'vitest';
import { AUTO_CAPTURE_ORIGINS, AUTO_CAPTURE_KEY, createAutoCaptureState, validAllowlistRule, type AutoCapturePort } from '../media/auto-capture';

function fakePort(options: { grant?: boolean; holdsOrigins?: boolean } = {}) {
  const store = new Map<string, unknown>();
  const requested: { origins: string[]; permissions: string[] }[] = [];
  let alarmClears = 0;
  const port: AutoCapturePort = {
    get: async key => store.get(key),
    set: async (key, value) => { store.set(key, value); },
    request: async grant => {
      requested.push({ origins: [...grant.origins], permissions: [...grant.permissions] });
      return options.grant === true;
    },
    contains: async () => options.holdsOrigins !== false,
    clearAlarms: async () => { alarmClears += 1; },
  };
  return { port, store, requested, clears: () => alarmClears };
}

describe('Tier 2 auto-capture consent state', () => {
  it('loads a sanitized off state when nothing is stored', async () => {
    const fake = fakePort();
    const state = createAutoCaptureState(fake.port);
    expect(await state.load()).toEqual({ enabled: false, cadenceSeconds: 10, allowlistOnly: false, allow: [] });
    fake.store.set(AUTO_CAPTURE_KEY, { enabled: 'yes', cadenceSeconds: 7, allowlistOnly: 'x', allow: ['ok.test', 42, ''], enabledAt: -5 });
    expect(await state.load()).toEqual({ enabled: false, cadenceSeconds: 10, allowlistOnly: false, allow: ['ok.test'] });
  });

  it('persists an enabled state only after the runtime grant succeeds', async () => {
    const fake = fakePort({ grant: true });
    const state = createAutoCaptureState(fake.port);
    const { state: enabled, granted } = await state.enable({ cadenceSeconds: 30, allowlistOnly: true, allow: ['work.example.org'] });
    expect(granted).toBe(true);
    expect(enabled.enabled).toBe(true);
    expect(enabled.cadenceSeconds).toBe(30);
    expect(enabled.allowlistOnly).toBe(true);
    expect(enabled.allow).toEqual(['work.example.org']);
    expect(typeof enabled.enabledAt).toBe('number');
    expect(fake.requested).toEqual([{ origins: ['http://*/*', 'https://*/*'], permissions: ['alarms', 'idle'] }]);
    expect(fake.clears()).toBe(0);
    expect(fake.store.get(AUTO_CAPTURE_KEY)).toMatchObject({ enabled: true });
  });

  it('fails closed on a denied request: preferences persist, capture stays off, alarms clear', async () => {
    const fake = fakePort({ grant: false });
    const state = createAutoCaptureState(fake.port);
    const { state: stored, granted } = await state.enable({ cadenceSeconds: 5, allowlistOnly: true });
    expect(granted).toBe(false);
    expect(stored.enabled).toBe(false);
    expect(stored.cadenceSeconds).toBe(5);
    expect(stored.enabledAt).toBeUndefined();
    expect(fake.clears()).toBe(1);
  });

  it('keeps the stored cadence when enable() is called without one and rejects background misuse', async () => {
    const fake = fakePort({ grant: true });
    const state = createAutoCaptureState(fake.port);
    await state.enable({ cadenceSeconds: 5 });
    const { state: second } = await state.enable({ allowlistOnly: false });
    expect(second.cadenceSeconds).toBe(5);
    const background = createAutoCaptureState({
      get: async () => undefined, set: async () => undefined, contains: async () => true, clearAlarms: async () => undefined,
    });
    await expect(background.enable()).rejects.toThrow('package page');
  });

  it('disable turns capture off and clears alarms', async () => {
    const fake = fakePort({ grant: true });
    const state = createAutoCaptureState(fake.port);
    await state.enable({ cadenceSeconds: 10 });
    const after = await state.disable();
    expect(after.enabled).toBe(false);
    expect(after.enabledAt).toBeUndefined();
    expect(fake.clears()).toBe(1);
  });

  it('enforce fails closed when the stored host grants are gone', async () => {
    const store = new Map<string, unknown>();
    let clears = 0;
    const state = createAutoCaptureState({
      get: async key => store.get(key),
      set: async (key, value) => { store.set(key, value); },
      contains: async () => false,
      clearAlarms: async () => { clears += 1; },
    });
    store.set(AUTO_CAPTURE_KEY, { enabled: true, cadenceSeconds: 30, allowlistOnly: false, allow: [], enabledAt: 1 });
    expect((await state.enforce()).enabled).toBe(false);
    expect(clears).toBe(1);
    const holdingState = createAutoCaptureState({
      get: async key => store.get(key),
      set: async (key, value) => { store.set(key, value); },
      contains: async () => true,
      clearAlarms: async () => { clears += 1; },
    });
    store.set(AUTO_CAPTURE_KEY, { enabled: true, cadenceSeconds: 30, allowlistOnly: false, allow: [], enabledAt: 1 });
    expect((await holdingState.enforce()).enabled).toBe(true);
    expect(clears).toBe(1);
  });

  it('revoke disables only for relevant removals and ignores disabled state', async () => {
    const store = new Map<string, unknown>();
    let clears = 0;
    const state = createAutoCaptureState({
      get: async key => store.get(key),
      set: async (key, value) => { store.set(key, value); },
      contains: async () => true,
      clearAlarms: async () => { clears += 1; },
    });
    store.set(AUTO_CAPTURE_KEY, { enabled: true, cadenceSeconds: 10, allowlistOnly: false, allow: [], enabledAt: 1 });
    expect(await state.revoke({ permissions: ['history'] })).toBeUndefined();
    expect(await state.revoke({ origins: ['https://unrelated.example/*'] })).toBeUndefined();
    expect(clears).toBe(0);
    expect((await state.revoke({ origins: ['http://*/*'] }))?.enabled).toBe(false);
    expect(clears).toBe(1);
    store.set(AUTO_CAPTURE_KEY, { enabled: true, cadenceSeconds: 10, allowlistOnly: false, allow: [], enabledAt: 1 });
    expect((await state.revoke({ permissions: ['idle'] }))?.enabled).toBe(false);
    expect(clears).toBe(2);
    store.set(AUTO_CAPTURE_KEY, { enabled: false, cadenceSeconds: 10, allowlistOnly: false, allow: [] });
    expect(await state.revoke({ origins: ['https://*/*'] })).toBeUndefined();
    expect(clears).toBe(2);
    expect(AUTO_CAPTURE_ORIGINS).toEqual(['http://*/*', 'https://*/*']);
  });

  it('normalizes allowlist rules with the exclusion validator', () => {
    expect(validAllowlistRule(' *.WORK.Example.ORG ')).toBe('*.work.example.org');
    expect(() => validAllowlistRule('https://work.example.org/private')).toThrow();
  });
});
