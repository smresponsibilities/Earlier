import { PolicyEngine, parseCaptureUrl } from '@earlier/core';

export const historyLimit = 2000;
export const dayMs = 86_400_000;
export interface HistoryRow { url?: string; lastVisitTime?: number }
export interface HistoryMoment { origin: string; ts: number }
export type Retention = 7 | 14 | 30;

// Keep only origin and time. Paths/queries/fragments/titles can contain confidential material.
export function prepareHistory(rows: readonly HistoryRow[], now: number, blocked: readonly string[]): HistoryMoment[] {
  const engine = new PolicyEngine({ block: blocked });
  const output: HistoryMoment[] = [];
  const seen = new Set<string>();
  for (const row of rows.slice(0, historyLimit)) {
    if (!row.url || row.lastVisitTime === undefined || !Number.isFinite(row.lastVisitTime) ||
        row.lastVisitTime < now - 7 * dayMs || row.lastVisitTime > now) continue;
    const decision = engine.shouldCapture({
      url: row.url, tabId: 0, windowId: 0, navigationGeneration: 0, consentGeneration: 0,
      captureEnabled: true, foregroundGesture: true, focused: true, incognito: false,
      idleState: 'active', now,
    });
    if (!decision) continue;
    const url = parseCaptureUrl(row.url);
    if (!url) continue;
    const key = url.origin + "\n" + row.lastVisitTime;
    if (seen.has(key)) continue;
    seen.add(key);
    output.push({ origin: url.origin, ts: row.lastVisitTime });
  }
  return output.sort((a, b) => b.ts - a.ts);
}

export function validExclusion(input: string): string {
  const value = input.trim().toLowerCase();
  new PolicyEngine({ block: [value] });
  return value;
}

export function groupDays(moments: readonly HistoryMoment[]) {
  const result = new Map<string, number>();
  for (const moment of moments) {
    const dt = new Date(moment.ts);
    const key = dt.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    result.set(key, (result.get(key) ?? 0) + 1);
  }
  return [...result];
}
