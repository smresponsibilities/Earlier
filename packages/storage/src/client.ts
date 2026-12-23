import type { Draft, Segment } from './vault.ts';

// The worker request surface and client live in their own module so
// capture/review UI can bundle the client without the search index code.
export type Request =
  | { kind: 'put'; frame: Draft; buffer: ArrayBuffer; ensureSegment?: { id: string; day: string; start: number } }
  | { kind: 'guardedPut'; frame: Draft; buffer: ArrayBuffer; authorization: MessagePort; guardStage?: true; ensureSegment?: { id: string; day: string; start: number } }
  | { kind: 'putBatch'; frames: {frame: Draft;buffer: ArrayBuffer}[]; durability?: 'strict' | 'relaxed'; ensureSegment?: { id: string; day: string; start: number } }
  | { kind: 'forget'; day: string; after: number; before: number }
  | { kind: 'segmentEnd'; segment: { id: string; end: number; dwellMs: number; openerTabId?: number } }
  | { kind: 'forgetRecent'; after: number; before: number }
  | { kind: 'wipeDomain'; domain: string }
  | { kind: 'segment'; segment: Segment }
  | { kind: 'delete'; segment: string }
  | { kind: 'deleteFrames'; ids: string[] }
  | { kind: 'search'; query: string; limit?: number }
  | { kind: 'maintenance'; retentionDays?: number }
  | { kind: 'health' }
  | { kind: 'repair' | 'estimate' | 'persist' };

export class VaultClient {
  private worker: Worker;
  private sequence = 0;
  private closed = false;
  private pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  constructor(worker = new Worker(new URL('./vault-worker.ts', import.meta.url), { type: 'module' })) {
    this.worker = worker;
    this.worker.onmessage = ({ data }) => {
      const entry = this.pending.get(data.id);
      if (!entry) return;
      this.pending.delete(data.id);
      if (data.error) entry.reject(new Error(data.error));
      else entry.resolve(data.value);
    };
    this.worker.onerror = () => this.close();
    this.worker.onmessageerror = () => this.close();
  }
  async guardedPut(frame: Draft, buffer: ArrayBuffer, authorize: () => Promise<boolean>,
    options?: {beforeStage: () => Promise<boolean>; ensureSegment?: { id: string; day: string; start: number }}): Promise<unknown> {
    const channel = new MessageChannel();
    const beforeStage = options?.beforeStage;
    let stage: 'initial' | 'checking' | 'allowed' | 'denied' = 'initial';
    let used = false;
    channel.port1.onmessage = async ({ data }) => {
      if (data === 'authorize-stage' && beforeStage && stage === 'initial') {
        stage = 'checking';
        let allowed = false;
        try { allowed = await beforeStage() === true; } catch { /* fail closed */ }
        stage = allowed ? 'allowed' : 'denied';
        channel.port1.postMessage({phase:'authorize-stage',allowed});
        return;
      }
      if (data !== 'authorize' || used || (beforeStage && stage !== 'allowed')) return;
      used = true;
      let allowed = false;
      try { allowed = await authorize() === true; } catch { /* fail closed */ }
      channel.port1.postMessage(beforeStage ? {phase:'authorize',allowed} : allowed);
    };
    try { return await this.request({kind:'guardedPut',frame,buffer,authorization:channel.port2,
      ...(beforeStage ? {guardStage:true as const} : {}),
      ...(options?.ensureSegment ? {ensureSegment:options.ensureSegment} : {})}); }
    finally { channel.port1.close(); channel.port2.close(); }
  }

  request(input: Request): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (this.closed) { reject(new Error('Storage worker is closed')); return; }
      const id = ++this.sequence;
      this.pending.set(id, { resolve, reject });
      try { this.worker.postMessage({ id, input }, input.kind === 'guardedPut' ? [input.buffer,input.authorization] : input.kind === 'put' ? [input.buffer] : input.kind === 'putBatch' ? input.frames.map(item => item.buffer) : []); }
      catch (error) { this.pending.delete(id); reject(error); }
    });
  }
  close(): void {
    this.closed = true;
    this.worker.terminate();
    for (const item of this.pending.values()) item.reject(new Error('Storage worker closed before confirmation'));
    this.pending.clear();
  }
}