import type { Draft, Segment } from './vault.ts';
export * from './vault.ts';
export { searchMonth } from './search-storage.ts';
type Request =
  | { kind: 'put'; frame: Draft; buffer: ArrayBuffer }
  | { kind: 'putBatch'; frames: {frame: Draft;buffer: ArrayBuffer}[]; durability?: 'strict' | 'relaxed' }
  | { kind: 'forget'; day: string; after: number; before: number }
  | { kind: 'segment'; segment: Segment }
  | { kind: 'delete'; segment: string }
  | { kind: 'repair' | 'estimate' | 'persist' };
export class VaultClient {
  private worker = new Worker(new URL('./vault-worker.ts', import.meta.url), { type: 'module' });
  private sequence = 0;
  private closed = false;
  private pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  constructor() {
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
  request(input: Request): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (this.closed) { reject(new Error('Storage worker is closed')); return; }
      const id = ++this.sequence;
      this.pending.set(id, { resolve, reject });
      try { this.worker.postMessage({ id, input }, input.kind === 'put' ? [input.buffer] : input.kind === 'putBatch' ? input.frames.map(item => item.buffer) : []); }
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
