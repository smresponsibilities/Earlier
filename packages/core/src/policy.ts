export interface CaptureContext {
  readonly url: string;
  readonly tabId: number;
  readonly windowId: number;
  readonly navigationGeneration: number;
  readonly consentGeneration: number;
  readonly captureEnabled: boolean;
  readonly foregroundGesture: boolean;
  /** Tier 2 scheduled sampling: no gesture exists, so presence evidence is the verified grant instead. */
  readonly scheduled?: boolean;
  readonly focused: boolean;
  readonly incognito: boolean;
  readonly idleState: 'active' | 'idle' | 'locked';
  readonly now: number;
}

export interface PolicyOptions {
  readonly block?: readonly string[];
  readonly allow?: readonly string[];
  readonly allowlistOnly?: boolean;
  readonly pauseUntil?: number;
}

export type Decision = 'allowed' | 'inactive' | 'private' | 'context' | 'paused' |
  'unsafe-url' | 'browser-store' | 'sensitive' | 'user-block' | 'not-allowed';

const STORES = new Set(['chromewebstore.google.com', 'addons.mozilla.org', 'microsoftedge.microsoft.com']);
const SENSITIVE_HOSTS = new Set([
  '1password.com', 'bitwarden.com', 'lastpass.com', 'dashlane.com', 'keepersecurity.com',
  'bankofamerica.com', 'chase.com', 'wellsfargo.com', 'hdfcbank.com', 'icicibank.com',
  'onlinesbi.com', 'sbi.bank.in', 'netbanking.hdfcbank.com', 'incometax.gov.in',
  'irs.gov', 'turbotax.intuit.com',
]);
const SECRET_PATH = /(?:^|[._/-])(?:login|signin|sign-in|oauth2?|sso|2fa|mfa|checkout|billing|payments?|reset-password)(?:$|[._/-])/i;
const SECRET_PARAMETER = /^(?:access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|token|api[_-]?key|client[_-]?secret|secret|password|passwd|authorization|auth[_-]?code|code|session[_-]?id|samlresponse|assertion|otp)$/i;
function hasSensitiveLocation(u: URL): boolean {
  const raw = u.hash.slice(1);
  const decoded = decodedPath(raw);
  if (decoded === null) return true;
  const route = decoded.split(/[?&#]/, 1)[0] ?? '';
  if (SECRET_PATH.test(route.replace(/[;\\]/g, '/'))) return true;

  // Fragments can be SPA paths with more than one query separator. Check each
  // assigned field, while leaving ordinary heading anchors such as #code alone.
  for (const field of [u.search, raw, decoded]) {
    for (const part of field.split(/[?&;#]/)) {
      const equals = part.indexOf('=');
      if (equals < 1) continue;
      const key = decodedPath(part.slice(0, equals).replace(/\+/g, ' ').trim());
      if (key === null || key.split(/[.[\]]/).some(piece => SECRET_PARAMETER.test(piece.trim()))) return true;
    }
  }
  return false;
}
const CHROME_LEGACY_STORE = /^\/webstore(?:\/|$)/i;
type Rules = { exact: Set<string>; suffix: Set<string> };
/** True when the URL points at a location whose title must not be persisted. */
export function sensitiveLocation(url: URL): boolean {
  const host = canonicalCaptureHost(url);
  const path = decodedPath(url.pathname);
  if (path === null) return true;
  return SENSITIVE_HOSTS.has(host) || subdomainIn(host, SENSITIVE_HOSTS) ||
    SECRET_PATH.test(path.replace(/[;\\]/g, '/')) || hasSensitiveLocation(url);
}

// Control characters, space, DEL and backslash never appear in a canonical URL
// string; match them by code point instead of a control-character regex class.
function hasDisallowedUrlChar(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (code !== undefined && (code <= 0x20 || code === 0x7f || code === 0x5c)) return true;
  }
  return false;
}

export function parseCaptureUrl(raw: unknown): URL | null {
  // Reject parser repair of spaces/backslashes and malformed or noncanonical authorities.
  if (typeof raw !== 'string' || raw.length > 8192 || !/^https?:\/\/[^/]/i.test(raw) ||
      hasDisallowedUrlChar(raw)) return null;
  try {
    const url = new URL(raw);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') ||
        !url.hostname || url.hostname.includes('..') || url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

export function canonicalCaptureHost(url: URL): string {
  return url.hostname.replace(/\.$/, '').toLowerCase();
}

function subdomainIn(host: string, suffix: ReadonlySet<string>): boolean {
  for (let dot = host.indexOf('.'); dot >= 0; dot = host.indexOf('.', dot + 1)) {
    if (suffix.has(host.slice(dot + 1))) return true;
  }
  return false;
}

function compileRules(values: readonly string[]): Rules {
  const exact = new Set<string>();
  const suffix = new Set<string>();
  for (const raw of values) {
    const rule = raw.trim();
    const wildcard = rule.startsWith('*.');
    const input = wildcard ? rule.slice(2) : rule;
    const u = parseCaptureUrl('https://' + input);
    const host = u ? canonicalCaptureHost(u) : '';
    const local = !wildcard && /^localhost\.?$/i.test(input) && host === 'localhost';
    const ipv6 = !wildcard && /^\[[0-9a-f:.]+\]$/i.test(input) && host.startsWith('[');
    const dns = !input.includes('/') && !/[@?#*:%]/.test(input) && host.includes('.') &&
      host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label));
    if (!u || !(local || ipv6 || dns)) throw new TypeError('Invalid hostname rule');
    (wildcard ? suffix : exact).add(host);
  }
  return { exact, suffix };
}

function matches(host: string, rules: Rules): boolean {
  return rules.exact.has(host) || subdomainIn(host, rules.suffix);
}

function decodedPath(path: string): string | null {
  try {
    // Bounded decoding; residual encoded bytes are ambiguous rather than trusted.
    for (let i = 0; i < 2 && /%[0-9a-f]{2}/i.test(path); i++) path = decodeURIComponent(path);
    if (path.includes('%')) return null;
    for (const ch of path) {
      const code = ch.codePointAt(0);
      if (code !== undefined && (code <= 0x1f || code === 0x7f)) return null;
    }
    return path;
  } catch {
    return null;
  }
}

const validId = (id: number) => Number.isSafeInteger(id) && id >= 0;

export class PolicyEngine {
  private readonly block: Rules;
  private readonly allow: Rules;
  private readonly allowlistOnly: boolean;
  private readonly pauseUntil: number;

  constructor(options: PolicyOptions = {}) {
    this.block = compileRules(options.block ?? []);
    this.allow = compileRules(options.allow ?? []);
    this.allowlistOnly = options.allowlistOnly === true;
    this.pauseUntil = options.pauseUntil ?? 0;
    if (!Number.isFinite(this.pauseUntil) || this.pauseUntil < 0) throw new RangeError('Invalid pause expiry');
  }

  decide(ctx: CaptureContext): Decision {
    if (ctx.incognito !== false) return 'private';
    if (ctx.captureEnabled !== true || ctx.idleState !== 'active') return 'inactive';
    if ((ctx.foregroundGesture !== true && ctx.scheduled !== true) || ctx.focused !== true ||
        !validId(ctx.tabId) || !validId(ctx.windowId) || !validId(ctx.navigationGeneration) ||
        !validId(ctx.consentGeneration) || !Number.isFinite(ctx.now) || ctx.now < 0) return 'context';
    if (ctx.now < this.pauseUntil) return 'paused';
    const u = parseCaptureUrl(ctx.url);
    if (!u) return 'unsafe-url';
    const host = canonicalCaptureHost(u);
    const path = decodedPath(u.pathname);
    if (path === null) return 'unsafe-url';
    if (STORES.has(host) || subdomainIn(host, STORES) ||
        (host === 'chrome.google.com' && CHROME_LEGACY_STORE.test(path))) return 'browser-store';
    if (SENSITIVE_HOSTS.has(host) || subdomainIn(host, SENSITIVE_HOSTS) ||
        (SECRET_PATH.test(path.replace(/[;\\]/g, '/')) || hasSensitiveLocation(u))) return 'sensitive';
    if (matches(host, this.block)) return 'user-block';
    if (this.allowlistOnly && !matches(host, this.allow)) return 'not-allowed';
    return 'allowed';
  }

  shouldCapture(ctx: CaptureContext): boolean {
    return this.decide(ctx) === 'allowed';
  }

  /** Reassess using the newest policy, before any durable write. No I/O here. */
  verifyAfterCapture(before: CaptureContext, after: CaptureContext): boolean {
    return this.shouldCapture(before) && this.shouldCapture(after) && after.now >= before.now &&
      before.tabId === after.tabId && before.windowId === after.windowId &&
      before.navigationGeneration === after.navigationGeneration &&
      before.consentGeneration === after.consentGeneration &&
      verifyPostCaptureUrl(before.url, after.url);
  }
}

export function verifyPostCaptureUrl(initialUrl: string, finalTabUrl: string): boolean {
  const before = parseCaptureUrl(initialUrl);
  const after = parseCaptureUrl(finalTabUrl);
  return before !== null && after !== null && before.href === after.href;
}

const TRACKING_PARAMETER = /^(?:utm_[a-z0-9_-]+|fbclid|gclid|dclid|msclkid|mc_[a-z]+|yclid|twclid|igshid|_hsenc|_hsmi|vero_id|wickedid|hhid|pk_[a-z]+|s_kwcid|tm_[a-z]+|cil|li_fat_id|suid|mkt_tok|oly_anon_id|oly_enc_id|rb_clickid|ttclid|vridd|trk_[a-z]+|cid|affid|sid)$/i;

/** Canonical form of a URL: tracking parameters removed, nothing else touched. */
export function stripTrackingQuery(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const url = parseCaptureUrl(raw);
  if (!url) return undefined;
  const params = [...url.searchParams.entries()].filter(([name]) => !TRACKING_PARAMETER.test(name));
  url.search = '';
  for (const [name, value] of params) url.searchParams.append(name, value);
  url.hash = '';
  return url.href;
}
