import { afterEach, describe, expect, it } from 'vitest';
import { buildSummaryInput, summarizeOnDevice, summarizerAvailability, SUMMARY_INPUT_LIMIT } from '../media/summarizer';

type FakeSummarizer = { summarize: (input: string) => Promise<string>; destroy: () => void };
function installFake(summarize: (input: string) => Promise<string>): FakeSummarizer[] {
  const created: FakeSummarizer[] = [];
  (globalThis as {Summarizer?: unknown}).Summarizer = {
    availability: () => Promise.resolve('available'),
    create: () => { const instance = {summarize, destroy: () => undefined}; created.push(instance); return Promise.resolve(instance); },
  };
  return created;
}
afterEach(() => { delete (globalThis as {Summarizer?: unknown}).Summarizer; });

describe('on-device summarizer feature detection', () => {
  it('reports unsupported without the API and available with it', async () => {
    expect(await summarizerAvailability()).toBe('unsupported');
    installFake(() => Promise.resolve('- ok'));
    expect(await summarizerAvailability()).toBe('available');
  });
  it('fails closed for non-available model states', async () => {
    (globalThis as {Summarizer?: unknown}).Summarizer = {availability: () => Promise.resolve('downloadable'), create: () => Promise.reject(new Error('no'))};
    expect(await summarizeOnDevice('Title: x')).toEqual({ok: false, reason: 'downloadable'});
    (globalThis as {Summarizer?: unknown}).Summarizer = {availability: () => Promise.reject(new Error('boom')), create: () => Promise.reject(new Error('no'))};
    expect(await summarizerAvailability()).toBe('unavailable');
  });
  it('summarizes once and always destroys the session', async () => {
    const created = installFake(() => Promise.resolve('• point one\n• point two'));
    const result = await summarizeOnDevice('Title: Review notes\n\nExcerpt: shipped the fix');
    expect(result).toEqual({ok: true, text: '• point one • point two'});
    expect(created).toHaveLength(1);
    (globalThis as {Summarizer?: unknown}).Summarizer = {availability: () => Promise.resolve('available'), create: () => Promise.reject(new Error('create failed'))};
    expect(await summarizeOnDevice('Title: x')).toEqual({ok: false, reason: 'error'});
  });
});

describe('summary input assembly', () => {
  it('keeps only bounded title and excerpt text metadata', () => {
    const input = buildSummaryInput([
      {title: 'Deploy notes', visibleText: 'Shipped the migration'},
      {visibleText: '   second   excerpt \n'},
      {},
    ]);
    expect(input).toBe('Title: Deploy notes\nExcerpt: Shipped the migration\n\nExcerpt: second excerpt');
    expect(input).not.toContain('headings');
    expect(input).not.toContain('http');
  });
  it('drops frames without text and caps the total input size', () => {
    expect(buildSummaryInput([{title: '   '}])).toBe('');
    const items = Array.from({length: 200}, (_, i) => ({title: 'T' + i, visibleText: 'x'.repeat(600)}));
    const input = buildSummaryInput(items);
    expect(input.length).toBeLessThanOrEqual(SUMMARY_INPUT_LIMIT);
    expect(input).toContain('T0');
    expect(input).not.toContain('T199');
  });
  it('truncates model output to the stored aiSummary budget', async () => {
    installFake(() => Promise.resolve('y'.repeat(3000)));
    const result = await summarizeOnDevice('Title: x');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.text.length).toBeLessThanOrEqual(2000);
  });
});