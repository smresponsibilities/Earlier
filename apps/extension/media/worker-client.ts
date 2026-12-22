import ImageWorker from './image-worker?worker';
import type { Draft } from '../../../packages/storage/src/vault';
import type { ImageRequest, ImageMetadata } from './protocol';
import { storeLocalImage, type TransferImage } from './storage-seam';

let active = false;
let current: Worker | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
function dispose() {
  clearTimeout(idle);
  current?.terminate();
  current = undefined;
}
export class ImageWorkerUnavailable extends Error {}
async function process(request: ImageRequest): Promise<TransferImage> {
  if (active) throw new Error('Image bridge busy');
  active = true;
  clearTimeout(idle);
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    try { current ??= new ImageWorker(); }
    catch { throw new ImageWorkerUnavailable('Could not start image worker'); }
    const channel = current;
    return await new Promise<TransferImage>((resolve, reject) => {
      channel.onmessage = ({ data }) => data.error ? reject(new Error('Image processing failed')) : resolve(data);
      channel.onerror = () => reject(new Error('Image worker failed'));
      channel.onmessageerror = () => reject(new Error('Image worker reply malformed'));
      deadline = setTimeout(() => reject(new Error('Image worker timed out')), 10000);
      channel.postMessage(request);
    });
  } catch (error) { dispose(); throw error; }
  finally {
    clearTimeout(deadline);
    active = false;
    if (current) idle = setTimeout(dispose, 15000);
  }
}
export async function runImage(request: ImageRequest): Promise<ImageMetadata> {
  const result = await process(request);
  if (result.duplicate) return result;
  const { hash, duplicate, width, height, bytes, mime } = result;
  return { hash, duplicate, width, height, bytes, mime };
}

/** Manual saves need the encoded WebP bytes, not only their size. */
export async function runImageWithBuffer(request: ImageRequest): Promise<TransferImage> {
  return process(request);
}

/** Trusted local call only; no public runtime route, and no JPEG storage. */
export async function stageUniqueImage(
  request: ImageRequest, frame: Draft,
  vault: Parameters<typeof storeLocalImage>[2],
  authorize: () => boolean,
): Promise<ImageMetadata> {
  return storeLocalImage(await process(request), frame, vault, authorize);
}
