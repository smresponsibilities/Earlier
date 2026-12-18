import { computeDHash64, hammingDistance64 } from '../../core/src/dhash.ts';

const MAX_BYTES = 12 * 1024 * 1024;
const MAX_PIXELS = 32 * 1024 * 1024;
const HEADER = 'data:image/jpeg;base64,';

export type ImageResult = { duplicate: true; hash: string } |
  { duplicate: false; hash: string; width: number; height: number; image: Blob };

export function decodeJpeg(data: string): Blob {
  if (!data.startsWith(HEADER) || data.length > HEADER.length + 4 * Math.ceil(MAX_BYTES / 3)) throw new Error('Expected bounded JPEG data URL');
  const payload = data.slice(HEADER.length);
  if (payload.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) throw new Error('Invalid base64');
  const raw = atob(payload);
  const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
  if (bytes.length > MAX_BYTES || bytes[0] !== 255 || bytes[1] !== 216) throw new Error('Invalid JPEG');
  for (let offset = 2; offset < bytes.length;) {
    if (bytes[offset++] !== 255) break;
    while (bytes[offset] === 255) offset++;
    const kind = bytes[offset++]!;
    if (kind === 0xda || kind === 0xd9) break;
    const length = bytes[offset]! * 256 + bytes[offset + 1]!;
    if (length < 2 || !Number.isFinite(length) || offset + length > bytes.length) break;
    if (kind === 0xc0 || kind === 0xc1 || kind === 0xc2) {
      const h = bytes[offset + 3]! * 256 + bytes[offset + 4]!;
      const w = bytes[offset + 5]! * 256 + bytes[offset + 6]!;
      if (length < 8 || !w || !h || w * h > MAX_PIXELS || w > 8192 || h > 8192) throw new Error('JPEG dimensions exceed safe bounds');
      return new Blob([bytes], { type: 'image/jpeg' });
    }
    offset += length;
  }
  throw new Error('Missing supported JPEG frame header');
}

export function imageDimensions(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, 1280 / width, 1280 / height);
  const snapped = (value: number) => Math.max(16, Math.floor(value * scale / 16) * 16);
  return { width: snapped(width), height: snapped(height) };
}

export class ImageProcessor {
  private readonly sample = new OffscreenCanvas(9, 8);
  private readonly output = new OffscreenCanvas(16, 16);
  private active = false;

  async transform(data: string, previousHash?: string, allowJpeg = false): Promise<ImageResult> {
    if (this.active) throw new Error('Image processor busy');
    if (previousHash !== undefined && !/^[0-9a-f]{16}$/.test(previousHash)) throw new Error('Invalid previous image hash');
    this.active = true;
    try {
      const jpeg = decodeJpeg(data);
      const tiny = await createImageBitmap(jpeg, { resizeWidth: 9, resizeHeight: 8, resizeQuality: 'low' });
      let current: bigint;
      try {
        const context = this.sample.getContext('2d', { willReadFrequently: true });
        if (!context) throw new Error('Image sampler unavailable');
        context.drawImage(tiny, 0, 0, 9, 8);
        current = computeDHash64(context.getImageData(0, 0, 9, 8).data, 9, 8);
      } finally { tiny.close(); }
      const hash = current.toString(16).padStart(16, '0');
      if (previousHash !== undefined && hammingDistance64(current, BigInt('0x' + previousHash)) <= 4) return { duplicate: true, hash };
      const full = await createImageBitmap(jpeg);
      const { width, height } = imageDimensions(full.width, full.height);
      try {
        this.output.width = width;
        this.output.height = height;
        const context = this.output.getContext('2d');
        if (!context) throw new Error('Image encoder unavailable');
        context.drawImage(full, 0, 0, width, height);
      } finally { full.close(); }
      let image = await this.output.convertToBlob({ type: 'image/webp', quality: 0.72 }).catch(() => null);
      if (image?.type !== 'image/webp' && allowJpeg) image = await this.output.convertToBlob({ type: 'image/jpeg', quality: 0.78 });
      if (!image || !image.size || image.size > MAX_BYTES || (image.type !== 'image/webp' && !(allowJpeg && image.type === 'image/jpeg'))) throw new Error('Requested image encoder unavailable');
      return { duplicate: false, hash, width, height, image };
    } finally {
      this.output.width = this.output.height = 16;
      this.active = false;
    }
  }
}
