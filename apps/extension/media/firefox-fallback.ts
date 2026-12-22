import { ImageProcessor } from '../../../packages/media/src/image';
import type { ImageRequest } from './protocol';
import type { TransferImage } from './storage-seam';

/** No worker could be constructed; Firefox's event page has a canvas. */
export async function firefoxEventPageImageFallback(request: ImageRequest): Promise<TransferImage> {
  const result = await new ImageProcessor().transform(request.jpeg, request.previousHash);
  if (result.duplicate) return result;
  const { duplicate, hash, width, height, image } = result;
  return { duplicate, hash, width, height, bytes: image.size, mime: image.type, buffer: await image.arrayBuffer() };
}
