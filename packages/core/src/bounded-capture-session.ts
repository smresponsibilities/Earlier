import { PolicyEngine, type PolicyOptions } from './policy.ts';

export const SESSION_LIMITS = Object.freeze({ durationMs: 600_000, intervalMs: 5_000, frames: 30 });
export type SessionClock = Readonly<{ wall: number; mono: number }>;
export type DocumentBinding = Readonly<{ tabId: number; windowId: number; url: string; documentId: string }>;
export type SessionObservation = Readonly<{
  binding: DocumentBinding;
  permitted: boolean;
  focused: boolean;
  incognito: boolean;
  captureEnabled: boolean;
  idleState: 'active' | 'idle' | 'locked';
  policy?: PolicyOptions;
}>;
export type SessionToken = Readonly<{ kind: 'session' }>;
export type SampleTicket = Readonly<{ kind: 'sample' }>;
type Active = {
  token: SessionToken;
  binding: DocumentBinding;
  start: SessionClock;
  observed: SessionClock;
  lastSample: SessionClock;
  taken: number;
  ticket: SampleTicket | undefined;
  commitUsed: boolean;
};
function valid(clock: SessionClock): boolean {
  return Number.isFinite(clock.wall) && Number.isFinite(clock.mono) && clock.wall >= 0 && clock.mono >= 0 &&
    clock.wall <= Number.MAX_SAFE_INTEGER - SESSION_LIMITS.durationMs &&
    clock.mono <= Number.MAX_SAFE_INTEGER - SESSION_LIMITS.durationMs;
}
function allowed(observation: SessionObservation, now: SessionClock): boolean {
  if (observation.permitted !== true || typeof observation.binding.documentId !== 'string' ||
      observation.binding.documentId.trim().length === 0 || observation.binding.documentId.length > 256) return false;
  try {
    return new PolicyEngine(observation.policy).shouldCapture({
      ...observation.binding, captureEnabled: observation.captureEnabled, foregroundGesture: true, focused: observation.focused,
      incognito: observation.incognito, idleState: observation.idleState, now: now.wall,
      navigationGeneration: 0, consentGeneration: 0,
    });
  } catch { return false; }
}
/** RAM-only gate. The browser adapter alone attests the trusted explicit invocation,
 * reads fresh foreground/document/permission evidence, owns the media lease,
 * and calls stop immediately on invalidation. This does not bind browser buffers. */
export class BoundedCaptureSession {
  #active: Active | undefined;
  readonly #onStop: (token: SessionToken) => void;
  constructor(onStop: (token: SessionToken) => void = () => {}) { this.#onStop = onStop; }
  start(observation: SessionObservation, now: SessionClock, trustedInvocation: boolean): SessionToken | null {
    if (this.#active || trustedInvocation !== true || !valid(now) || !allowed(observation, now)) return null;
    const token = Object.freeze({ kind: 'session' as const });
    this.#active = {token,binding:{...observation.binding},start:{...now},observed:{...now},
      lastSample:{...now},taken:0,ticket:undefined,commitUsed:false};
    return token;
  }
  stop(token?: SessionToken): boolean {
    const active=this.#active;
    if(!active || (token!==undefined && token!==active.token))return false;
    this.#active=undefined;
    this.#onStop(active.token);
    return true;
  }
  authorize(token: SessionToken, observation: SessionObservation, now: SessionClock): boolean {
    const a=this.#active;
    if (!a || a.token!==token) return false;
    const b=observation.binding;
    if (!valid(now) || now.wall<a.observed.wall || now.mono<a.observed.mono ||
      now.wall-a.start.wall>=SESSION_LIMITS.durationMs || now.mono-a.start.mono>=SESSION_LIMITS.durationMs ||
      b.tabId!==a.binding.tabId || b.windowId!==a.binding.windowId || b.documentId!==a.binding.documentId ||
      b.url!==a.binding.url || !allowed(observation, now)) {
      this.stop(token);
      return false;
    }
    a.observed={...now};
    return true;
  }
  sample(token: SessionToken, observation: SessionObservation, now: SessionClock): SampleTicket | null {
    if(!this.authorize(token,observation,now))return null;
    const a=this.#active!;
    if(a.ticket || a.taken>=SESSION_LIMITS.frames || now.wall-a.lastSample.wall<SESSION_LIMITS.intervalMs ||
      now.mono-a.lastSample.mono<SESSION_LIMITS.intervalMs)return null;
    a.taken++;
    a.lastSample={...now};
    a.commitUsed=false;
    return a.ticket=Object.freeze({kind:'sample' as const});
  }
  commit(token: SessionToken, ticket: SampleTicket, observation: SessionObservation, now: SessionClock): boolean {
    const a=this.#active;
    if(!a || a.token!==token || a.ticket!==ticket || a.commitUsed || !this.authorize(token,observation,now))return false;
    a.commitUsed=true;
    return true;
  }
  finish(token: SessionToken, ticket: SampleTicket): boolean {
    const a=this.#active;
    if(!a || a.token!==token || a.ticket!==ticket)return false;
    a.ticket=undefined;
    if(a.taken>=SESSION_LIMITS.frames)this.stop(token);
    return true;
  }
}
