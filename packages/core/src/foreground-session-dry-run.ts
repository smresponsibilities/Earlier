// Offline model only. It has no scheduler, browser, capture, or persistence adapter.
// Even a would-record decision cannot authorize native acquisition: the visible
// tab can change between validation and a window-targeted browser API call.
export const DRY_RUN_LIMITS = Object.freeze({
  durationMs: 10 * 60_000,
  frames: 30,
  intervalMs: 5_000,
});

export type DryRunContext = Readonly<{
  tabId: number;
  windowId: number;
  url: string;
  focused: boolean;
  visible: boolean;
  hasPermission: boolean;
  policyAllows: boolean;
}>;

export type DryRunStop = 'explicit' | 'expired' | 'limit' | 'context-changed' | 'clock-invalid';
export type DryRunEvent =
  | Readonly<{ kind: 'stopped'; reason: DryRunStop }>
  | Readonly<{ kind: 'ignored'; reason: 'off' | 'stale-generation' | 'rate-limit' | 'invalid-fingerprint' | 'duplicate' }>
  | Readonly<{ kind: 'would-record'; count: number }>;

type Active = {
  generation: object;
  pinned: DryRunContext;
  expires: number;
  observedAt: number;
  attemptedAt: number;
  fingerprints: Set<string>;
};

function eligible(context: DryRunContext): boolean {
  if (!Number.isSafeInteger(context.tabId) || context.tabId < 0 ||
      !Number.isSafeInteger(context.windowId) || context.windowId < 0 ||
      context.focused !== true || context.visible !== true ||
      context.hasPermission !== true || context.policyAllows !== true) return false;
  try {
    const url = new URL(context.url);
    return (url.protocol === 'https:' || url.protocol === 'http:') &&
      !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}

export class DryRunSessionCoordinator {
  #active: Active | null = null;
  #stopReason: DryRunStop | null = null;

  get running(): boolean { return this.#active !== null; }
  get stopReason(): DryRunStop | null { return this.#stopReason; }

  // Fresh explicit start is required even after a stop; no settings are saved.
  start(now: number, context: DryRunContext, explicitConsent: boolean): object | null {
    if (this.#active || explicitConsent !== true || !Number.isFinite(now) || now < 0 ||
        now > Number.MAX_SAFE_INTEGER - DRY_RUN_LIMITS.durationMs || !eligible(context)) return null;
    const generation = Object.freeze({});
    this.#stopReason = null;
    this.#active = {
      generation, pinned: { ...context }, expires: now + DRY_RUN_LIMITS.durationMs,
      observedAt: now, attemptedAt: now - DRY_RUN_LIMITS.intervalMs, fingerprints: new Set(),
    };
    return generation;
  }

  stop(): void {
    if (this.#active) this.#invalidate('explicit');
  }

  // Call on any synthetic context signal, not only frame opportunities.
  observe(generation: object, now: number, context: DryRunContext): DryRunEvent | null {
    const active = this.#active;
    if (!active) return { kind: 'ignored', reason: 'off' };
    if (active.generation !== generation) return { kind: 'ignored', reason: 'stale-generation' };
    if (!Number.isFinite(now) || now < active.observedAt) return this.#invalidate('clock-invalid');
    if (now >= active.expires) return this.#invalidate('expired');
    if (!eligible(context) || context.tabId !== active.pinned.tabId ||
        context.windowId !== active.pinned.windowId || context.url !== active.pinned.url) {
      return this.#invalidate('context-changed');
    }
    active.observedAt = now;
    return null;
  }

  offer(generation: object, now: number, context: DryRunContext, fingerprint: string): DryRunEvent {
    const decision = this.observe(generation, now, context);
    if (decision) return decision;
    const active = this.#active!;
    if (now - active.attemptedAt < DRY_RUN_LIMITS.intervalMs) {
      return { kind: 'ignored', reason: 'rate-limit' };
    }
    active.attemptedAt = now;
    if (typeof fingerprint !== 'string' || !/^[0-9a-f]{16}$/i.test(fingerprint)) {
      return { kind: 'ignored', reason: 'invalid-fingerprint' };
    }
    const key = fingerprint.toLowerCase();
    if (active.fingerprints.has(key)) return { kind: 'ignored', reason: 'duplicate' };
    active.fingerprints.add(key);
    const count = active.fingerprints.size;
    if (count >= DRY_RUN_LIMITS.frames) this.#invalidate('limit');
    return { kind: 'would-record', count };
  }

  #invalidate(reason: DryRunStop): DryRunEvent {
    this.#active = null;
    this.#stopReason = reason;
    return { kind: 'stopped', reason };
  }
}
