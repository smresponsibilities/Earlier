import { CaptureCoordinator, type CaptureResult } from './capture-coordinator';
import { PolicyEngine, type CaptureContext } from '../../../packages/core/src/policy';
import { projectImageMetadata, encodeBase64, type ImageReplyWire } from './protocol';
import { dayKey } from '../entrypoints/rewind/model';
import { safeTitle, readImageSession } from './session';
import { parsePageContextResult, type PageContext } from './page-context';
import type { Draft } from '../../../packages/storage/src/vault';
import type { AutoCaptureState, createAutoCaptureState } from './auto-capture';

export const TIER2_LEDGER_KEY = 'earlier-tier2-transitions';
export type Tier2Trigger = 'alarm' | 'activated' | 'settled' | 'focus' | 'idle';
export type Tier2Badge = 'REC' | 'PAUSED' | 'BLOCKED' | '';

export interface Tier2Window { windowId: number; focused: boolean }
export interface Tier2Tab { id: number; url: string; incognito: boolean; title?: string; openerTabId?: number }
export interface Tier2Transition { url: string; since: number; segmentId: string; generation: number; openerTabId?: number; dwellMs?: number }

export interface Tier2Ports {
  now(): number;
  autoCapture: ReturnType<typeof createAutoCaptureState>;
  privacy(): Promise<{ pauseUntil?: number; excludedDomains?: string[]; storePaths?: boolean }>;
  window(): Promise<Tier2Window | null>;
  activeTab(windowId: number): Promise<Tier2Tab | null>;
  zoom(tabId: number): Promise<number | undefined>;
  idle(): Promise<'active' | 'idle' | 'locked'>;
  /** Acquires the visible tab of the window; returns the JPEG base64 payload. */
  captureVisibleTab(windowId: number): Promise<string | null>;
  /** Runs the shared image pipeline for this navigation identity (dedup included). */
  process(navigation: { tabId: number; openerTabId: null; navigationId: string; url: string }, jpeg: string,
    previousHash?: string): Promise<ImageReplyWire>;
  /** Durable vault write of the encoded WebP; runs off the service worker thread. */
  put(frame: Draft, webp: string): Promise<unknown>;
  /** Flushes a finalized segment's end/dwell into the vault on URL transitions (T-37B). */
  flushSegment?(segment: { id: string; end: number; dwellMs: number; openerTabId?: number }): Promise<void>;
  /** Opt-in page-context extraction (T-33); the implementation owns the 4s per-tab cooldown. */
  extract?(tabId: number): Promise<unknown>;
  sessionGet(key: string): Promise<unknown>;
  sessionSet(key: string, value: unknown): Promise<void>;
  badge(text: Tier2Badge): Promise<void>;
  /** Readable reason a sample did not run; test and diagnostic surface only. */
  note?(reason: string): void;
}

function sanitizeLedger(stored: unknown): Record<string, Tier2Transition> {
  if (!stored || typeof stored !== 'object') return {};
  const out: Record<string, Tier2Transition> = {};
  for (const [key, value] of Object.entries(stored as Record<string, unknown>)) {
    const entry = value as Tier2Transition;
    if (value && typeof value === 'object' && typeof entry.url === 'string' &&
        typeof entry.since === 'number' && typeof entry.segmentId === 'string' &&
        typeof entry.generation === 'number')
      out[key] = entry;
  }
  return out;
}

async function badgeFor(ports: Tier2Ports, state: AutoCaptureState, privacy: { pauseUntil?: number },
  idle: 'active' | 'idle' | 'locked'): Promise<Tier2Badge> {
  if (!state.enabled) return '';
  if (idle !== 'active' || (privacy.pauseUntil !== undefined && ports.now() < privacy.pauseUntil)) return 'PAUSED';
  return 'REC';
}

/**
 * Tier 2 scheduler core. Every trigger funnels into sample(): the policy runs
 * fail-closed before and after captureVisibleTab, the shared image pipeline
 * deduplicates per window+URL through session storage, and the durable write
 * goes through the injected put port so the MV3 service worker never touches
 * OPFS directly.
 */
export function createTier2Sampler(ports: Tier2Ports) {
  let running: CaptureCoordinator<{ webp: string; hash: string; draft: Draft }> | undefined;
  let lastCaptureAt: number | undefined;

  /** Advances (or starts) this tab's URL transition; generations gate post-capture verification. */
  async function transition(tabId: number, tab: Tier2Tab, now: number): Promise<Tier2Transition> {
    const ledger = sanitizeLedger(await ports.sessionGet(TIER2_LEDGER_KEY));
    const current = ledger[String(tabId)];
    if (current && current.url === tab.url) return current;
    const next: Tier2Transition = {
      url: tab.url, since: now, segmentId: crypto.randomUUID(),
      generation: (current?.generation ?? 0) + 1,
      ...(tab.openerTabId !== undefined ? { openerTabId: tab.openerTabId } : {}),
      ...(current ? { dwellMs: Math.max(0, now - current.since) } : {}),
    };
    await ports.sessionSet(TIER2_LEDGER_KEY, { ...ledger, [String(tabId)]: next });
    if (current) {
      // Flush the finalized segment's end time and dwell into the vault so
      // segment metadata survives service-worker restarts (T-37B).
      await ports.flushSegment?.({
        id: current.segmentId, end: now, dwellMs: Math.max(0, now - current.since),
        ...(current.openerTabId !== undefined ? { openerTabId: current.openerTabId } : {}),
      }).catch(() => undefined);
    }
    return next;
  }

  async function refreshBadge(): Promise<Tier2Badge> {
    const state = await ports.autoCapture.enforce();
    const privacy = await ports.privacy();
    const badge = await badgeFor(ports, state, privacy, await ports.idle());
    await ports.badge(badge);
    return badge;
  }

  async function sample(trigger: Tier2Trigger): Promise<CaptureResult> {
    if (running) { ports.note?.('busy'); return 'busy'; }
    const state = await ports.autoCapture.enforce();
    const privacy = await ports.privacy();
    const idle = await ports.idle();
    await ports.badge(await badgeFor(ports, state, privacy, idle));
    if (!state.enabled || idle !== 'active' ||
        (privacy.pauseUntil !== undefined && ports.now() < privacy.pauseUntil)) {
      ports.note?.(state.enabled ? `paused:${trigger}` : `disabled:${trigger}`);
      return 'blocked';
    }
    const window = await ports.window();
    if (!window) { ports.note?.(`no-window:${trigger}`); return 'blocked'; }
    const tab = await ports.activeTab(window.windowId);
    if (!tab) { ports.note?.(`no-tab:${trigger}`); return 'blocked'; }
    // Decision log records origin-only context, never paths or queries (T-37B).
    ports.note?.(`sample ${trigger} ${scrubOrigin(tab.url)}`);
    const now = ports.now();
    const transitionInfo = await transition(tab.id, tab, now);
    const context: CaptureContext = {
      url: tab.url, tabId: tab.id, windowId: window.windowId,
      navigationGeneration: transitionInfo.generation,
      consentGeneration: state.enabledAt ?? 0,
      captureEnabled: true, foregroundGesture: false, scheduled: true,
      focused: window.focused, incognito: tab.incognito,
      idleState: idle, now,
    };
    const policy = new PolicyEngine({
      ...(privacy.excludedDomains ? { block: privacy.excludedDomains } : {}),
      ...(privacy.pauseUntil === undefined ? {} : { pauseUntil: privacy.pauseUntil }),
      ...(state.allowlistOnly ? { allow: state.allow, allowlistOnly: true } : {}),
    });
    const coordinator = buildCoordinator(ports, context, policy, transitionInfo, tab, window, privacy.storePaths === true);
    running = coordinator;
    try {
      const result = await coordinator.capture();
      ports.note?.(`result ${result} ${trigger}`);
      if (result === 'stored') { lastCaptureAt = ports.now(); await ports.badge('REC'); }
      return result;
    } finally { running = undefined; }
  }

  return {
    sample,
    refreshBadge,
    get busy() { return running !== undefined; },
    get lastCaptureAtValue() { return lastCaptureAt; },
  };
}

function canonicalHost(url: URL): string {
  return url.hostname.replace(/\.$/, '').toLowerCase();
}

/** Decision-log helper: records the origin only, never paths, queries, or hashes. */
function scrubOrigin(url: string): string {
  try { return new URL(url).origin; } catch { return 'unknown'; }
}

type Tier2Frame = { webp: string; hash: string; draft: Draft; saveHash?: (hash: string) => Promise<void> };

function buildCoordinator(ports: Tier2Ports, context: CaptureContext, policy: PolicyEngine,
  transitionInfo: Tier2Transition, tab: Tier2Tab, window: Tier2Window, storePaths: boolean):
  CaptureCoordinator<Tier2Frame> {
  let pageContext: PageContext | undefined;
  return new CaptureCoordinator<Tier2Frame>({
    now: () => performance.now(),
    policy: () => policy,
    snapshot: async () => {
      const freshWindow = await ports.window();
      const freshTab = freshWindow ? await ports.activeTab(freshWindow.windowId) : null;
      if (!freshWindow || !freshTab) return null;
      return {
        ...context, url: freshTab.url, tabId: freshTab.id, windowId: freshWindow.windowId,
        focused: freshWindow.focused, incognito: freshTab.incognito,
        idleState: await ports.idle(), now: ports.now(),
        captureEnabled: true, foregroundGesture: false, scheduled: true,
        navigationGeneration: transitionInfo.generation, consentGeneration: context.consentGeneration,
        focusGeneration: transitionInfo.generation,
      };
    },
    acquire: async windowId => {
      // Opt-in page context (T-33): extraction runs before the screenshot so
      // the text and scroll match the captured view. The implementation owns
      // the opt-in check and the 4-second per-tab injection cooldown.
      if (ports.extract) {
        pageContext = await ports.extract(tab.id)
          .then(value => parsePageContextResult(value))
          .catch(() => undefined);
      }
      const jpeg = await ports.captureVisibleTab(windowId);
      if (typeof jpeg !== 'string' || !jpeg.startsWith('data:image/jpeg;base64,')) throw new Error('Unexpected capture encoding');
      return Uint8Array.from(atob(jpeg.slice('data:image/jpeg;base64,'.length)), c => c.charCodeAt(0));
    },
    prepare: async jpeg => {
      const navigation = { tabId: tab.id, openerTabId: null as null, navigationId: 'w' + window.windowId, url: tab.url };
      const session = await readImageSession({
        get: async keys => ({ [keys]: await ports.sessionGet(keys) }),
        set: async items => { for (const [key, value] of Object.entries(items)) await ports.sessionSet(key, value); },
      }, navigation).catch(() => undefined);
      const reply = await ports.process(navigation, 'data:image/jpeg;base64,' + encodeBase64(jpeg), session?.hash);
      const metadata = projectImageMetadata(reply.metadata);
      if (metadata.duplicate) return null;
      if (typeof reply.webp !== 'string' || !reply.webp) throw new Error('Image processing unavailable');
      const zoom = await ports.zoom(tab.id).catch(() => undefined);
      const origin = new URL(tab.url);
      const title = safeTitle(tab.title, tab.url);
      // dpr is unknowable from a service worker; writeFrame records the 1
      // default while zoomFactor carries the real tab zoom.
      const draft: Draft = {
        id: crypto.randomUUID(), segment: transitionInfo.segmentId, day: dayKey(context.now), ts: context.now,
        domain: canonicalHost(origin),
        // Opt-in scoped path storage (T-37B): origin-only by default; the
        // opt-in stores the sanitized pathname with no query, hash, or
        // credentials (pathname can never contain credential parts).
        url: storePaths
          ? origin.origin + (origin.pathname.startsWith('/') ? origin.pathname : '/')
          : origin.origin + '/',
        zoomFactor: typeof zoom === 'number' && Number.isFinite(zoom) && zoom > 0 ? zoom : 1,
        ...(title ? { title } : {}),
        ...(pageContext?.headings?.length ? { headings: pageContext.headings } : {}),
        ...(pageContext?.text ? { visibleText: pageContext.text } : {}),
        ...(pageContext ? { scrollRatio: pageContext.scrollRatio } : {}),
      };
      return {
        webp: reply.webp, hash: metadata.hash, draft,
        // The dHash fingerprint is saved only after the durable write succeeds
        // (see commit): a failed vault write must leave nothing behind.
        ...(session ? { saveHash: async hash => { await session.save(hash); } } : {}),
      };
    },
    commit: async (frame, authorize) => {
      if (!await authorize()) return false;
      await ports.put(frame.draft, frame.webp);
      // Record the dHash strictly after the vault write succeeded. Saving it
      // earlier made every retry deduplicate against a frame that was never
      // stored, so a single transient 'Unknown segment' silenced the whole
      // session (T-32B regression).
      await frame.saveHash?.(frame.hash);
      return true;
    },
  });
}
