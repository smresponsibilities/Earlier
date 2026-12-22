// Gate 4 runs this dependency-free seam in native Node before workspace install.
import { parseCaptureUrl, sensitiveLocation } from '../../../packages/core/src/policy.ts';
import { isExactRecord } from './sender.ts';
const MAX_RECORDS = 64;
const SESSION_KEY = 'earlier-image-cache-v1';
export interface NavigationIdentity { tabId: number; openerTabId: number | null; navigationId: string; url: string }
export function isNavigationIdentity(value: unknown): value is NavigationIdentity {
  if (!isExactRecord(value, ['tabId', 'openerTabId', 'navigationId', 'url'])) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.tabId !== 'number' || !Number.isSafeInteger(v.tabId) || v.tabId < 0 ||
      (v.openerTabId !== null && (typeof v.openerTabId !== 'number' || !Number.isSafeInteger(v.openerTabId) || v.openerTabId < 0)) ||
      typeof v.navigationId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(v.navigationId) ||
      typeof v.url !== 'string' || v.url.length > 8192) return false;
  return parseCaptureUrl(v.url) !== null;
}
interface SessionStorage {
  get(keys: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export async function sessionImageKey(nav: NavigationIdentity): Promise<string> {
  const url = parseCaptureUrl(nav.url);
  if (!isNavigationIdentity(nav) || !url) throw new Error('Invalid navigation identity');
  const identity = JSON.stringify([nav.tabId, nav.openerTabId, nav.navigationId, url.href]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}
type Pair = [string, string];

export async function readImageSession(storage: SessionStorage, nav: NavigationIdentity) {
  const key = await sessionImageKey(nav);
  const data = (await storage.get(SESSION_KEY))[SESSION_KEY];
  const entries: Pair[] = Array.isArray(data) ? data.slice(-MAX_RECORDS).filter((v): v is Pair =>
    Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && /^[0-9a-f]{64}$/.test(v[0]) &&
      typeof v[1] === 'string' && /^[0-9a-f]{16}$/.test(v[1])) : [];
  return {
    hash: entries.findLast(pair => pair[0] === key)?.[1],
    save: async (hash: string) => {
      if (!/^[0-9a-f]{16}$/.test(hash)) throw new Error('Invalid image hash');
      await storage.set({ [SESSION_KEY]: [...entries.filter(pair => pair[0] !== key), [key, hash]].slice(-MAX_RECORDS) });
    },
  };
}

/**
 * The tab title is only persisted when a capture grant is already held and the
 * URL passes policy: control characters are stripped and sensitive locations
 * keep no title at all.
 */
export function safeTitle(raw: unknown, url: string): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const parsed = parseCaptureUrl(url);
  if (!parsed || sensitiveLocation(parsed)) return undefined;
  const cleaned = [...raw].filter(ch => {
    const code = ch.codePointAt(0);
    return code !== undefined && code > 0x1f && code !== 0x7f;
  }).join('').trim().slice(0, 512);
  return cleaned || undefined;
}
