export interface ImageRequest {
  route: 'offscreen-image' | 'synthetic-image';
  jpeg: string;
  previousHash?: string;
}
export type ImageMetadata = { hash: string; duplicate: true } | { hash: string; duplicate: false; width: number; height: number; bytes: number; mime: string };
export function validImageRequest(value: unknown): value is ImageRequest {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (v.route === 'offscreen-image' || v.route === 'synthetic-image') &&
    typeof v.jpeg === 'string' && v.jpeg.length <= 16 * 1024 * 1024 + 32 &&
    (v.previousHash === undefined || (typeof v.previousHash === 'string' && /^[0-9a-f]{16}$/.test(v.previousHash)));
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
