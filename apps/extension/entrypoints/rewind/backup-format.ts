import { safeOrigin } from './model';
import { exclusionHost } from '../popup/exclusion';

export const MAX_BACKUP_BYTES = 10 * 1024 * 1024;
export type Backup = {version: 1; exclusions: string[]; labels: {frameId: string; title: string}[]; pins: string[]};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const backupId = (id: unknown): id is string => typeof id === 'string' && uuid.test(id);
const keys = (v: unknown, expected: string[]): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) &&
  Object.keys(v).length === expected.length && expected.every(k => Object.hasOwn(v, k));
const invalid = () => new Error('Not a valid Earlier metadata backup (version 1).');
export function parseBackup(text: string): Backup {
  const raw: unknown = JSON.parse(text);
  if (!keys(raw, ['version','exclusions','labels','pins']) || raw.version !== 1 ||
      !Array.isArray(raw.exclusions) || !Array.isArray(raw.labels) || !Array.isArray(raw.pins)) throw invalid();
  const exclusions = raw.exclusions.map((v: unknown): string => {
    if (typeof v !== 'string' || v.length > 320 || safeOrigin(v) !== v ||
        v !== 'https://' + exclusionHost(v)) throw invalid();
    return v;
  });
  const labels = raw.labels.map((v: unknown): Backup['labels'][number] => {
    if (!keys(v, ['frameId','title']) || !backupId(v.frameId) || typeof v.title !== 'string' ||
        v.title.length > 100) throw invalid();
    for (const ch of v.title) {
      const code = ch.codePointAt(0);
      if (code !== undefined && (code <= 0x1f || code === 0x7f)) throw invalid();
    }
    return { frameId: v.frameId, title: v.title };
  });
  const pins = raw.pins.map((v: unknown): string => {
    if (!backupId(v)) throw invalid();
    return v;
  });
  if (new Set(exclusions).size !== exclusions.length || new Set(pins).size !== pins.length ||
      new Set(labels.map(v => v.frameId)).size !== labels.length) throw invalid();
  return {version:1, exclusions, labels, pins};
}
export async function readBackup(file: Pick<File,'size'|'text'>): Promise<Backup> {
  if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > MAX_BACKUP_BYTES)
    throw new Error('Choose a metadata backup no larger than 10 MiB.');
  return parseBackup(await file.text());
}
