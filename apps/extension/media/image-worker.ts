import { ImageProcessor } from '../../../packages/media/src/image';
import { validImageRequest } from './protocol';
const processor = new ImageProcessor();
self.addEventListener('message', async ({ data }: MessageEvent<unknown>) => {
  try {
    if (!validImageRequest(data)) throw new Error('Invalid image request');
    const result = await processor.transform(data.jpeg, data.previousHash);
    if (result.duplicate) self.postMessage(result);
    else {
      const { image, ...rest } = result;
      const buffer = await image.arrayBuffer();
      self.postMessage({ ...rest, bytes: buffer.byteLength, mime: image.type, buffer }, { transfer: [buffer] });
    }
  } catch { self.postMessage({ error: 'Image processing unavailable' }); }
});
