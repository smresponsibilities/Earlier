import { isExactRecord } from './sender.ts';
import { isNavigationIdentity, type NavigationIdentity } from './session.ts';
export interface ImageRequest {
  route: 'offscreen-image' | 'synthetic-image';
  jpeg: string;
  previousHash?: string;
}
export type ImageMetadata = { hash: string; duplicate: true } | { hash: string; duplicate: false; width: number; height: number; bytes: number; mime: string };
function validJpeg(value: unknown): value is string {
  const prefix = 'data:image/jpeg;base64,';
  return typeof value === 'string' && value.length > prefix.length &&
    value.length <= 16 * 1024 * 1024 + 32 && value.startsWith(prefix);
}

export function validImageRequest(value: unknown): value is ImageRequest {
  return isExactRecord(value, ['route', 'jpeg'], ['previousHash']) &&
    (value.route === 'offscreen-image' || value.route === 'synthetic-image') &&
    validJpeg(value.jpeg) && (value.previousHash === undefined ||
      (typeof value.previousHash === 'string' && /^[0-9a-f]{16}$/.test(value.previousHash)));
}

export function validSyntheticRequest(value: unknown): value is {route: 'synthetic-image'; jpeg: string; navigation: NavigationIdentity} {
  return isExactRecord(value, ['route', 'jpeg', 'navigation']) &&
    value.route === 'synthetic-image' && validJpeg(value.jpeg) && isNavigationIdentity(value.navigation);
}

/** Real manual saves follow the same image pipeline as synthetic checks. */
export function validManualImageRequest(value: unknown): value is {route: 'manual-image'; jpeg: string; navigation: NavigationIdentity; dedup: boolean} {
  return isExactRecord(value, ['route', 'jpeg', 'navigation', 'dedup']) &&
    value.route === 'manual-image' && validJpeg(value.jpeg) &&
    isNavigationIdentity(value.navigation) && (value.dedup === true || value.dedup === false);
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
// 12 MiB of WebP encodes to exactly this many base64 characters.
const BASE64_MAX = 4 * Math.ceil((12 * 1024 * 1024) / 3);

/**
 * runtime.sendMessage JSON-serializes ArrayBuffer into {} on Chromium, so
 * encoded WebP bytes cross extension IPC as base64 strings and are decoded
 * back to a real ArrayBuffer by the final receiver.
 */
export function encodeBase64(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (let i = 0; i < view.length; i += 0x8000)
    binary += String.fromCharCode(...view.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function decodeBase64(value: string): ArrayBuffer {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function validWebpBase64(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= BASE64_MAX &&
    value.length % 4 === 0 && BASE64.test(value);
}

/** Manual-save reply on the wire: metadata plus the encoded WebP as base64. */
export type ImageReplyWire = { metadata: ImageMetadata; webp?: string };

/** Projects an in-document image result (real ArrayBuffer) onto the wire form. */
export function toImageReplyWire(reply: ImageMetadata & { buffer?: ArrayBuffer }): ImageReplyWire {
  if (reply.duplicate) return { metadata: { hash: reply.hash, duplicate: true } };
  if (!(reply.buffer instanceof ArrayBuffer)) throw new Error('Image processing unavailable');
  return {
    metadata: { hash: reply.hash, duplicate: false, width: reply.width, height: reply.height, bytes: reply.bytes, mime: reply.mime },
    webp: encodeBase64(reply.buffer),
  };
}

export function projectImageMetadata(value: unknown): ImageMetadata {
  if (!value || typeof value !== 'object') throw new Error('Image processing unavailable');
  const v = value as Record<string, unknown>;
  const { hash, duplicate, width, height, bytes, mime } = v;
  if (typeof hash !== 'string' || !/^[0-9a-f]{16}$/.test(hash)) throw new Error('Image processing unavailable');
  if (duplicate === true) return { hash, duplicate };
  if (duplicate !== false || typeof width !== 'number' || typeof height !== 'number' ||
      width < 16 || width > 1280 || height < 16 || height > 1280 || width % 16 || height % 16 ||
      typeof bytes !== 'number' || !Number.isInteger(bytes) || bytes < 1 || bytes > 12 * 1024 * 1024 ||
      mime !== 'image/webp') throw new Error('Invalid image metadata');
  return { hash, duplicate, width, height, bytes, mime };
}

/** Tier 2 durable-write relay from the background to the offscreen vault client. */
export function validTier2Put(value: unknown): value is { route: 'tier2-put'; frame: Record<string, unknown>; webp: string } {
  if (!isExactRecord(value, ['route', 'frame', 'webp']) || value.route !== 'tier2-put') return false;
  if (!value.frame || typeof value.frame !== 'object' || Array.isArray(value.frame)) return false;
  return validWebpBase64(value.webp);
}

/**
 * The final receiver (the popup) decodes the base64 WebP back into a real
 * ArrayBuffer and checks it against the projected byte count.
 */
export function projectManualImageReply(value: unknown): { metadata: ImageMetadata; buffer?: ArrayBuffer } {
  if (!isExactRecord(value, ['metadata'], ['webp']) ||
      (value.webp !== undefined && !validWebpBase64(value.webp))) throw new Error('Invalid image reply');
  const metadata = projectImageMetadata(value.metadata);
  if (value.webp === undefined) return { metadata };
  if (metadata.duplicate) throw new Error('Invalid image reply');
  let buffer: ArrayBuffer;
  try { buffer = decodeBase64(value.webp); }
  catch { throw new Error('Invalid image reply'); }
  if (buffer.byteLength !== metadata.bytes) throw new Error('Invalid image reply');
  return { metadata, buffer };
}
