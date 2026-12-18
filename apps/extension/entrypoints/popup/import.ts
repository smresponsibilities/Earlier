export type ImportResult = { sites: string[]; ignored: number };
export const IMPORT_LIMIT = 256 * 1024;
const MAX_SITES = 100;
export function safeSite(input: unknown): string | undefined {
  if (typeof input !== 'string' || input.length > 2048) return;
  try {
    const u = new URL(input);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.origin.length > 256) return;
    return u.origin;
  } catch { return; }
}
/** A text-only fallback from the visible site origin. It never reads page icons. */
export function siteMonogram(input: unknown): string {
  const site = safeSite(input);
  if (!site) return '–';
  const host = new URL(site).hostname.replace(/\.$/, '').replace(/^www\./, '');
  if (host.startsWith('[') || /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host)) return 'IP';
  const label = host.split('.', 1)[0] ?? '';
  if (label.startsWith('xn--')) return 'ID';
  return label.match(/^[a-z0-9]{1,2}/i)?.[0].toUpperCase() ?? '–';
}
function csv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = '', quoted = false, endedQuote = false;
  const cell = () => { row.push(field); field = ''; endedQuote = false; if (row.length > 32) throw new Error('Too many columns'); };
  const line = () => { cell(); rows.push(row); row = []; if (rows.length > 2000) throw new Error('Too many rows'); };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') { quoted = false; endedQuote = true; }
      else field += ch;
    } else if (ch === ',') cell();
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i+1] === '\n') i++; line(); }
    else if (ch === '"' && !field && !endedQuote) quoted = true;
    else { if (endedQuote || ch === '"') throw new Error('Malformed CSV quotes'); field += ch; }
  }
  if (quoted) throw new Error('Unclosed CSV quote');
  if (row.length || field || endedQuote) line();
  return rows;
}
export function parseImport(raw: string, format: 'onetab' | 'session-json' | 'session-csv' | 'toby'): ImportResult {
  if (new TextEncoder().encode(raw).length > IMPORT_LIMIT) throw new Error('Import is larger than 256 KiB');
  const text = raw.replace(/^\uFEFF/, '').trim();
  if (!text) throw new Error('Empty import');
  const sites = new Set<string>();
  let ignored = 0, examined = 0;
  const take = (value: unknown) => {
    if (++examined > 2000) throw new Error('Too many links');
    const site = safeSite(value);
    if (!site || sites.has(site) || sites.size === MAX_SITES) ignored++;
    else sites.add(site);
  };
  if (format === 'onetab') {
    for (const line of text.split(/\r?\n/)) if (line.trim()) take(line.split(' | ', 1)[0]?.trim());
  } else if (format === 'session-csv') {
    const rows = csv(text);
    const column = rows.shift()?.findIndex(cell => cell.trim().toLowerCase() === 'url') ?? -1;
    if (column < 0) throw new Error('CSV needs a URL column');
    for (const row of rows) if (row.some(Boolean)) take(row[column]);
  } else {
    const root: unknown = JSON.parse(text);
    // Walk recognized collection containers only; favicons, descriptions and arbitrary strings are never imported.
    const children = format === 'toby' ? ['collections','lists','cards','tabs'] : ['collections','sessions','folders','windows','tabs','links'];
    let visited = 0;
    const walk = (value: unknown, depth: number): void => {
      if (++visited > 4000 || depth > 10) throw new Error('Import exceeds its structure budget');
      if (Array.isArray(value)) { for (const item of value) walk(item, depth + 1); return; }
      if (!value || typeof value !== 'object') { ignored++; return; }
      const item = value as Record<string, unknown>;
      if ('url' in item) { take(item.url); return; }
      const known = children.filter(key => key in item);
      if (!known.length) { ignored++; return; }
      for (const key of known) walk(item[key], depth+1);
    };
    walk(root, 0);
  }
  return {sites:[...sites], ignored};
}
