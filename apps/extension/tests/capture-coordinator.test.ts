import { describe, expect, it, vi } from 'vitest';
import { PolicyEngine } from '@earlier/core';
import { CaptureCoordinator } from '../media/capture-coordinator';
import type { CaptureSnapshot } from '../media/capture-coordinator';

function fixture() {
  let time = 100;
  let state: CaptureSnapshot | null = {
    url: 'https://fixture.example/docs', tabId: 7, windowId: 12, navigationGeneration: 0,
    consentGeneration: 0, focusGeneration: 0, captureEnabled: true,
    foregroundGesture: true, focused: true, incognito: false, idleState: 'active', now: time,
  };
  let policy = new PolicyEngine();
  const snapshot = vi.fn(async () => state && ({ ...state, now: time }));
  const bytes = new Uint8Array([1, 2, 3]);
  const acquire = vi.fn(async (_windowId: number, _options: { format: 'jpeg'; quality: 85 }) => bytes);
  const prepare = vi.fn(async (_jpeg: Uint8Array): Promise<string | null> => 'synthetic frame');
  const durable = vi.fn((_frame: string) => undefined);
  const commit = vi.fn(async (frame: string, authorize: () => Promise<boolean>) => {
    if (!await authorize()) return false;
    durable(frame);
    return true;
  });
  return {
    coordinator: new CaptureCoordinator({ now: () => time, snapshot, policy: () => policy, acquire, prepare, commit }),
    acquire, prepare, commit, durable, bytes,
    change: (patch: Partial<CaptureSnapshot>) => { if (state) state = { ...state, ...patch }; },
    addTime: (ms: number) => { time += ms; },
    pause: () => { policy = new PolicyEngine({ pauseUntil: 5000 }); },
    missing: () => { state = null; },
  };
}

describe('T-07 synthetic capture coordinator', () => {
  it('calls the explicit window with JPEG 85, verifies near commit, and clears input bytes', async () => {
    const f = fixture();
    expect(await f.coordinator.capture()).toBe('stored');
    expect(f.acquire).toHaveBeenCalledExactlyOnceWith(12, { format: 'jpeg', quality: 85 });
    expect(f.durable).toHaveBeenCalledExactlyOnceWith('synthetic frame');
    expect([...f.bytes]).toEqual([0, 0, 0]);
  });

  it.each<Partial<CaptureSnapshot>>([
    { captureEnabled: false }, { foregroundGesture: false }, { focused: false }, { incognito: true },
    { idleState: 'idle' }, { idleState: 'locked' }, { url: 'https://fixture.example/login' },
    { url: 'about:config' }, { focusGeneration: -1 },
  ])('blocks unsafe context before any capture %s', async patch => {
    const f = fixture();
    f.change(patch);
    expect(await f.coordinator.capture()).toBe('blocked');
    expect(f.acquire).not.toHaveBeenCalled();
    expect(f.durable).not.toHaveBeenCalled();
  });

  it('fails closed on missing browser context and pause', async () => {
    const absent = fixture(), paused = fixture();
    absent.missing(); paused.pause();
    expect(await absent.coordinator.capture()).toBe('blocked');
    expect(await paused.coordinator.capture()).toBe('blocked');
    expect(absent.acquire).not.toHaveBeenCalled();
    expect(paused.acquire).not.toHaveBeenCalled();
  });

  it.each<Partial<CaptureSnapshot>>([
    { navigationGeneration: 1 }, { consentGeneration: 1 }, { focusGeneration: 1 },
    { tabId: 8 }, { windowId: 13 }, { url: 'https://fixture.example/checkout' },
  ])('drops results on active context races before preparing %s', async patch => {
    const f = fixture();
    f.acquire.mockImplementationOnce(async () => { f.change(patch); return f.bytes; });
    expect(await f.coordinator.capture()).toBe('invalidated');
    expect(f.prepare).not.toHaveBeenCalled();
    expect(f.durable).not.toHaveBeenCalled();
    expect([...f.bytes]).toEqual([0, 0, 0]);
  });

  it('rechecks policy following async image preparation and at the staged commit boundary', async () => {
    const processing = fixture(), staging = fixture();
    processing.prepare.mockImplementationOnce(async () => { processing.pause(); return 'frame'; });
    expect(await processing.coordinator.capture()).toBe('invalidated');
    expect(processing.commit).not.toHaveBeenCalled();
    staging.commit.mockImplementationOnce(async (_frame, authorize) => {
      staging.change({ consentGeneration: 2 });
      return authorize();
    });
    expect(await staging.coordinator.capture()).toBe('invalidated');
    expect(staging.durable).not.toHaveBeenCalled();
  });

  it('applies one global flight and a 1500 ms limit even when capture throws', async () => {
    const f = fixture();
    f.acquire.mockRejectedValueOnce(new Error('private diagnostics excluded'));
    const first = f.coordinator.capture();
    expect(await f.coordinator.capture()).toBe('busy');
    expect(await first).toBe('unavailable');
    f.change({ tabId: 19, windowId: 30 });
    f.addTime(1499);
    expect(await f.coordinator.capture()).toBe('rate-limited');
    f.addTime(1);
    expect(await f.coordinator.capture()).toBe('stored');
    expect(f.acquire).toHaveBeenCalledTimes(2);
    expect(f.coordinator.diagnostics()).toEqual(['busy','unavailable','rate-limited','stored']);
  });

  it('does not open commits for duplicates and bounds diagnostics', async () => {
    const f = fixture();
    f.prepare.mockResolvedValueOnce(null);
    expect(await f.coordinator.capture()).toBe('duplicate');
    expect(f.commit).not.toHaveBeenCalled();
    const work = Array.from({ length: 60 }, () => f.coordinator.capture());
    await Promise.all(work);
    expect(f.coordinator.diagnostics()).toHaveLength(50);
  });
});
