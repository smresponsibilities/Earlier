// Optional on-device summarization (T-18/T-36). Feature-detects Chrome's
// built-in Summarizer only after the user opts in (the popup toggle writes
// `segmentSummaries` into `earlier-privacy-v1`). Input is bounded text
// metadata — page titles and stored text snippets — never screenshot pixels,
// and the extension never fetches anything: `connect-src 'none'` is unchanged
// whether the feature is on or off. The browser-managed model download is
// disclosed at the opt-in toggle. Firefox and older Chromium simply report
// `unsupported` and the Overview hides the control.
export type SummarizerAvailability = 'unsupported' | 'unavailable' | 'downloadable' | 'downloading' | 'available';

type SummarizerInstance = { summarize(input: string): Promise<string>; destroy(): void };
type SummarizerConstructorOptions = {
  type: 'key-points' | 'tl;dr' | 'teaser';
  format: 'plain-text' | 'markdown';
  length: 'short' | 'medium' | 'long';
};
type SummarizerStatic = {
  availability?: () => Promise<SummarizerAvailability>;
  create: (options: SummarizerConstructorOptions) => Promise<SummarizerInstance>;
};

const globalScope = globalThis as { Summarizer?: SummarizerStatic };
export const SUMMARY_INPUT_LIMIT = 6000;
export const SUMMARY_OUTPUT_LIMIT = 2000;
const AVAILABILITY: SummarizerAvailability[] = ['unavailable', 'downloadable', 'downloading', 'available'];

function summarizerApi(): SummarizerStatic | undefined {
  const api = globalScope.Summarizer;
  return api && typeof api.create === 'function' ? api : undefined;
}

export async function summarizerAvailability(): Promise<SummarizerAvailability> {
  const api = summarizerApi();
  if (!api || typeof api.availability !== 'function') return 'unsupported';
  try {
    const reported = await api.availability();
    return AVAILABILITY.includes(reported) ? reported : 'unavailable';
  } catch { return 'unavailable'; }
}

export type SummaryInputItem = { title?: string; visibleText?: string };

function oneLine(value: string, limit: number): string {
  const collapsed = value.replace(/[\s\p{C}]+/gu, ' ').trim();
  return collapsed.length > limit ? collapsed.slice(0, limit - 1) + '…' : collapsed;
}

/**
 * Assemble the bounded, deterministic model input from persisted text
 * metadata only (titles and stored viewport excerpts). Frames without any
 * text contribute nothing; the result never includes URLs, hosts, pixels or
 * anything not already stored on the frame row.
 */
export function buildSummaryInput(items: readonly SummaryInputItem[]): string {
  const sections: string[] = [];
  let size = 0;
  for (const item of items) {
    if (size >= SUMMARY_INPUT_LIMIT) break;
    const lines: string[] = [];
    const title = item.title ? oneLine(item.title, 200) : '';
    if (title) lines.push('Title: ' + title);
    const excerpt = item.visibleText ? oneLine(item.visibleText, 600) : '';
    if (excerpt) lines.push('Excerpt: ' + excerpt);
    if (!lines.length) continue;
    const block = lines.join('\n');
    if (size + block.length > SUMMARY_INPUT_LIMIT) break;
    sections.push(block);
    size += block.length + 2;
  }
  return sections.join('\n\n');
}

export type SummaryResult = { ok: true; text: string } | { ok: false; reason: SummarizerAvailability | 'empty' | 'error' };

/** Run one on-device summary of the prepared text. Fails closed for every non-`available` state. */
export async function summarizeOnDevice(input: string): Promise<SummaryResult> {
  const availability = await summarizerAvailability();
  if (availability !== 'available') return { ok: false, reason: availability };
  const trimmed = input.trim();
  if (!trimmed) return { ok: false, reason: 'empty' };
  let summarizer: SummarizerInstance | undefined;
  try {
    summarizer = await summarizerApi()!.create({ type: 'key-points', format: 'plain-text', length: 'short' });
    const output = await summarizer.summarize(trimmed);
    const text = typeof output === 'string' ? oneLine(output, SUMMARY_OUTPUT_LIMIT) : '';
    return text ? { ok: true, text } : { ok: false, reason: 'error' };
  } catch { return { ok: false, reason: 'error' }; }
  finally { try { summarizer?.destroy(); } catch { /* already destroyed */ } }
}