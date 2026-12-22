import { validExclusion } from '../entrypoints/welcome/history';

export const AUTO_CAPTURE_KEY = 'earlier-auto-capture-v1';
/** Tier 2 runs only on explicit runtime-granted host access; nothing is mandatory. */
export const AUTO_CAPTURE_ORIGINS = ['http://*/*', 'https://*/*'] as const;
/** Scheduling surfaces: alarms drive the cadence, idle pauses on inactivity or lock. */
export const AUTO_CAPTURE_PERMISSIONS = ['alarms', 'idle'] as const;
export const AUTO_CAPTURE_GRANT = { origins: AUTO_CAPTURE_ORIGINS, permissions: AUTO_CAPTURE_PERMISSIONS } as const;

export type AutoCaptureCadence = 5 | 10 | 30;

export interface AutoCaptureState {
  enabled: boolean;
  cadenceSeconds: AutoCaptureCadence;
  allowlistOnly: boolean;
  allow: readonly string[];
  enabledAt?: number;
}

/**
 * Everything Tier 2 touches must already be optional: host origins, alarms and
 * idle live behind a runtime request, so a fresh install captures nothing and
 * holds no standing grants.
 */
export interface AutoCapturePort {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  /** Only package pages may hold this; the background never requests grants. */
  request?(grant: { origins: readonly string[]; permissions: readonly string[] }): Promise<boolean>;
  contains(origins: readonly string[]): Promise<boolean>;
  clearAlarms(): Promise<void>;
}

const CADENCES: readonly AutoCaptureCadence[] = [5, 10, 30];

function sanitize(raw: unknown): AutoCaptureState {
  if (!raw || typeof raw !== 'object') return { enabled: false, cadenceSeconds: 10, allowlistOnly: false, allow: [] };
  const value = raw as Record<string, unknown>;
  return {
    enabled: value.enabled === true,
    cadenceSeconds: CADENCES.includes(value.cadenceSeconds as AutoCaptureCadence)
      ? value.cadenceSeconds as AutoCaptureCadence : 10,
    allowlistOnly: value.allowlistOnly === true,
    allow: Array.isArray(value.allow)
      ? value.allow.filter((rule): rule is string => typeof rule === 'string' && rule.length > 0 && rule.length <= 255).slice(0, 64)
      : [],
    ...(typeof value.enabledAt === 'number' && Number.isFinite(value.enabledAt) && value.enabledAt > 0
      ? { enabledAt: value.enabledAt } : {}),
  };
}

export function createAutoCaptureState(port: AutoCapturePort) {
  const read = async (): Promise<AutoCaptureState> => sanitize(await port.get(AUTO_CAPTURE_KEY));
  const write = async (state: AutoCaptureState): Promise<void> => {
    await port.set(AUTO_CAPTURE_KEY, state);
  };
  return {
    /** Sanitized load; malformed or absent state is the off state. */
    load: read,
    /**
     * Enables Tier 2 only when the runtime grant actually succeeded. The user
     * gesture is checked by the calling surface; a denied or gesture-less
     * request persists the preferences with capture disabled (fail closed).
     */
    async enable(preferences: Partial<Pick<AutoCaptureState, 'cadenceSeconds' | 'allowlistOnly' | 'allow'>> = {}):
      Promise<{ state: AutoCaptureState; granted: boolean }> {
      if (!port.request) throw new Error('Tier 2 can only be enabled from a package page');
      const granted = await port.request({ origins: AUTO_CAPTURE_ORIGINS, permissions: AUTO_CAPTURE_PERMISSIONS }) === true;
      const current = await read();
      const state: AutoCaptureState = {
        enabled: granted,
        cadenceSeconds: preferences.cadenceSeconds !== undefined
          ? sanitize({ cadenceSeconds: preferences.cadenceSeconds }).cadenceSeconds
          : current.cadenceSeconds,
        allowlistOnly: preferences.allowlistOnly === true,
        allow: preferences.allow ?? current.allow,
        ...(granted ? { enabledAt: Date.now() } : {}),
      };
      await write(state);
      if (!granted) await port.clearAlarms();
      return { state, granted };
    },
    /** Turns Tier 2 off and clears every alarm, whatever caused the stop. */
    async disable(): Promise<AutoCaptureState> {
      const state = { ...await read(), enabled: false };
      delete (state as { enabledAt?: number }).enabledAt;
      await write(state);
      await port.clearAlarms();
      return state;
    },
    /** Re-checks the stored grants; a lost host permission fails closed. */
    async enforce(): Promise<AutoCaptureState> {
      const state = await read();
      if (!state.enabled) return state;
      if (await port.contains(AUTO_CAPTURE_ORIGINS) !== true) return this.disable();
      return state;
    },
    /**
     * permissions.onRemoved handler: any revoked piece of the Tier 2 grant
     * (host origins or the alarms/idle permissions) disables capture at once.
     */
    async revoke(removed: { permissions?: readonly unknown[]; origins?: readonly unknown[] }): Promise<AutoCaptureState | undefined> {
      const state = await read();
      if (!state.enabled) return undefined;
      const origins = removed.origins?.map(String) ?? [];
      const permissions = removed.permissions?.map(String) ?? [];
      const relevant = origins.some(origin => (AUTO_CAPTURE_ORIGINS as readonly string[]).includes(origin)) ||
        permissions.some(name => (AUTO_CAPTURE_PERMISSIONS as readonly string[]).includes(name));
      if (!relevant) return undefined;
      return this.disable();
    },
  };
}

/** Normalizes one user-typed allowlist rule; throws on invalid input like exclusions do. */
export function validAllowlistRule(input: string): string {
  return validExclusion(input);
}
