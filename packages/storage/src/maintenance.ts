export const RETENTION_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const RETENTION_BYTE_TARGET = 512 * 1024 * 1024;
export const RETENTION_BATCH = 5;
export type RetentionRow = { id: string; latest: number; bytes: number; pinned: boolean };

export function selectRetentionBatch(
  rows: readonly RetentionRow[], cutoff: number, byteTarget: number,
): string[] {
  let bytes = 0;
  for (const row of rows) {
    if (!Number.isSafeInteger(row.bytes) || row.bytes < 0 || !Number.isSafeInteger(bytes + row.bytes))
      throw new Error('Invalid vault byte accounting');
    bytes += row.bytes;
  }
  const eligible = rows.filter(row => !row.pinned && row.bytes > 0)
    .sort((a,b) => a.latest - b.latest || (a.id < b.id ? -1 : a.id === b.id ? 0 : 1));
  const result: string[] = [];
  for (const row of eligible) {
    if (row.latest >= cutoff && bytes <= byteTarget) break;
    result.push(row.id);
    bytes -= row.bytes;
    if (result.length === RETENTION_BATCH) break;
  }
  return result;
}
