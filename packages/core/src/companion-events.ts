// Wire validation only. No producer, transport, navigation, or runtime consumer.
export type CompanionSource = 'browser' | 'desktop';
export type CompanionEventKind = 'session-start' | 'session-end';

export interface CompanionEventV1 {
  readonly version: 1;
  readonly source: CompanionSource;
  readonly kind: CompanionEventKind;
  /** Milliseconds since the start of this ephemeral session, not a wall-clock time. */
  readonly elapsedMs: number;
}

const MAX_WIRE_BYTES = 256;
const MAX_ELAPSED_MS = 86_400_000;
const KEYS = ['version', 'source', 'kind', 'elapsedMs'] as const;

type Rejection = 'size' | 'json' | 'shape' | 'version' | 'provenance' | 'kind' | 'elapsed' | 'noncanonical';
export type CompanionDecodeResult =
  | { readonly ok: true; readonly event: CompanionEventV1 }
  | { readonly ok: false; readonly error: Rejection };

/**
 * Decode one JSON record. The caller must already know the peer's role from a
 * trusted context. The v1 format is compact JSON in the field order below;
 * this rejects duplicate keys and discarded values without a second parser.
 * Matching a declared source is not peer authentication.
 * Encoded bytes and rejected fields are deliberately not returned.
 */
export function decodeCompanionEvent(
  wire: string,
  expectedSource: CompanionSource,
): CompanionDecodeResult {
  if (typeof wire !== 'string' || wire.length > MAX_WIRE_BYTES
    || new TextEncoder().encode(wire).byteLength > MAX_WIRE_BYTES) {
    return { ok: false, error: 'size' };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(wire);
  } catch {
    return { ok: false, error: 'json' };
  }

  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)
    || Object.keys(raw).length !== KEYS.length || !KEYS.every(key => Object.hasOwn(raw, key))) {
    return { ok: false, error: 'shape' };
  }

  const { version, source, kind, elapsedMs } = raw as Record<string, unknown>;
  if (version !== 1) return { ok: false, error: 'version' };
  if ((source !== 'browser' && source !== 'desktop') || source !== expectedSource) {
    return { ok: false, error: 'provenance' };
  }
  if (kind !== 'session-start' && kind !== 'session-end') return { ok: false, error: 'kind' };
  if (typeof elapsedMs !== 'number' || !Number.isSafeInteger(elapsedMs) || elapsedMs < 0
    || elapsedMs > MAX_ELAPSED_MS || (kind === 'session-start' && elapsedMs !== 0)) {
    return { ok: false, error: 'elapsed' };
  }

  const event: CompanionEventV1 = Object.freeze({
    version: 1,
    source,
    kind,
    elapsedMs: elapsedMs === 0 ? 0 : elapsedMs,
  });
  if (JSON.stringify(event) !== wire) return { ok: false, error: 'noncanonical' };
  return { ok: true, event };
}
