import { ImageProcessor } from '../../../packages/media/src/image';
import type { ImageRequest, ImageMetadata } from './protocol';

/** No worker could be constructed; Firefox's event page has a canvas. */
export async function firefoxEventPageImageFallback(request: ImageRequest): Promise<ImageMetadata> {
  const result = await new ImageProcessor().transform(request.jpeg, request.previousHash);
  if (result.duplicate) return result;
  const { duplicate, hash, width, height, image } = result;
  return { duplicate, hash, width, height, bytes: image.size, mime: image.type };
}
