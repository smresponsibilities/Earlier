// Local civil-day key shared by capture and review surfaces. Kept apart from
// the rewind model so the popup does not pull the clustering graph.
export function dayKey(ts: number): string {
  const d = new Date(ts);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}