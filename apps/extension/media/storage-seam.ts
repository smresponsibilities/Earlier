import type { Draft } from '../../../packages/storage/src/vault';
import type { ImageMetadata } from './protocol';
export type TransferImage = Extract<ImageMetadata, { duplicate: true }> |
  (Extract<ImageMetadata, { duplicate: false }> & { buffer: ArrayBuffer });

/** T07 must revalidate permission, exact navigation and destination at this boundary. */
export async function storeLocalImage(
  result: TransferImage, frame: Draft,
  vault: { request(input: { kind: 'put'; frame: Draft; buffer: ArrayBuffer }): Promise<unknown> },
  authorize: () => boolean,
): Promise<ImageMetadata> {
  if (result.duplicate) return result;
  const { hash, duplicate, width, height, bytes, mime, buffer } = result;
  if (mime !== 'image/webp' || !(buffer instanceof ArrayBuffer) || bytes < 1 || buffer.byteLength !== bytes) throw new Error('Unexpected frame encoding');
  if (!authorize()) throw new Error('Frame persistence no longer authorized');
  await vault.request({ kind: 'put', frame, buffer });
  return { hash, duplicate, width, height, bytes, mime };
}
