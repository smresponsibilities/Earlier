import { PolicyEngine } from '@earlier/core';
import type { CaptureContext } from '@earlier/core';

export type CaptureSnapshot = CaptureContext & { readonly focusGeneration: number };
export type CaptureResult = 'stored' | 'blocked' | 'busy' | 'rate-limited' | 'invalidated' | 'duplicate' | 'unavailable';

export interface CapturePorts<Frame> {
  now(): number;
  snapshot(): Promise<CaptureSnapshot | null>;
  policy(): PolicyEngine;
  /** Returns an owned buffer; prepare must not retain a reference to the input. */
  acquire(windowId: number, options: { format: 'jpeg'; quality: 85 }): Promise<Uint8Array>;
  prepare(jpeg: Uint8Array): Promise<Frame | null>;
  /** Must invoke authorize after staging and immediately before enqueueing the durable transaction.
   * False, throw, or absent authorization requires discarding staged data without durable metadata. */
  commit(frame: Frame, authorize: () => Promise<boolean>): Promise<boolean>;
}

const MIN_INTERVAL_MS = 1500;
const MAX_DIAGNOSTICS = 50;

export class CaptureCoordinator<Frame> {
  private running = false;
  private lastCall: number | undefined;
  private readonly recent: CaptureResult[] = [];

  constructor(private readonly ports: CapturePorts<Frame>) {}

  diagnostics(): readonly CaptureResult[] {
    return this.recent.slice();
  }

  private remember(result: CaptureResult): CaptureResult {
    if (this.recent.length >= MAX_DIAGNOSTICS) this.recent.shift();
    this.recent.push(result);
    return result;
  }

  async capture(): Promise<CaptureResult> {
    if (this.running) return this.remember('busy');
    this.running = true;
    let jpeg: Uint8Array | undefined;
    try {
      const candidate = await this.ports.snapshot();
      const before = candidate && { ...candidate };
      if (!before || !Number.isSafeInteger(before.focusGeneration) || before.focusGeneration < 0 ||
          !this.ports.policy().shouldCapture(before)) return this.remember('blocked');

      const valid = async () => {
        const after = await this.ports.snapshot();
        return !!after && after.focusGeneration === before.focusGeneration &&
          this.ports.policy().verifyAfterCapture(before, after);
      };

      const now = this.ports.now();
      if (!Number.isFinite(now) || now < 0) return this.remember('unavailable');
      if (this.lastCall !== undefined && now - this.lastCall < MIN_INTERVAL_MS) return this.remember('rate-limited');
      this.lastCall = now;
      jpeg = await this.ports.acquire(before.windowId, { format: 'jpeg', quality: 85 });
      if (!await valid()) return this.remember('invalidated');
      const frame = await this.ports.prepare(jpeg);
      if (!await valid()) return this.remember('invalidated');
      if (frame === null) return this.remember('duplicate');

      let authorized = false;
      let requestedAuthorization = false;
      const committed = await this.ports.commit(frame, async () => {
        if (requestedAuthorization) return false;
        requestedAuthorization = true;
        authorized = await valid();
        return authorized;
      });
      return this.remember(committed && authorized ? 'stored' : 'invalidated');
    } catch {
      return this.remember('unavailable');
    } finally {
      jpeg?.fill(0);
      this.running = false;
    }
  }
}
