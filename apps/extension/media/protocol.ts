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

type ManualImageReply = { metadata: ImageMetadata; buffer?: ArrayBuffer };

export function projectManualImageReply(value: unknown): ManualImageReply {
  if (!isExactRecord(value, ['metadata'], ['buffer'])) throw new Error('Invalid image reply');
  if (value.buffer !== undefined && !(value.buffer instanceof ArrayBuffer)) throw new Error('Invalid image reply');
  return { metadata: projectImageMetadata(value.metadata), buffer: value.buffer as ArrayBuffer | undefined };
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
