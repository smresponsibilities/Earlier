const U64_MAX = (1n << 64n) - 1n;

/** Nearest-center sampling to 9×8, row-major, high bit first. Alpha is ignored. */
export function computeDHash64(rgba: Uint8ClampedArray, w: number, h: number): bigint {
  const pixels = w * h;
  if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 1 || h < 1 ||
      !Number.isSafeInteger(pixels * 4) || rgba.length !== pixels * 4) {
    throw new RangeError('RGBA dimensions do not match the buffer');
  }
  let hash = 0n;
  for (let y = 0; y < 8; y++) {
    const offset = Math.floor((y + 0.5) * h / 8) * w;
    let previous = luma(rgba, (offset + Math.floor(w / 18)) * 4);
    for (let x = 1; x < 9; x++) {
      const next = luma(rgba, (offset + Math.floor((x + 0.5) * w / 9)) * 4);
      hash = (hash << 1n) | (previous > next ? 1n : 0n);
      previous = next;
    }
  }
  return hash;
}

function luma(rgba: Uint8ClampedArray, i: number): number {
  return 299 * rgba[i]! + 587 * rgba[i + 1]! + 114 * rgba[i + 2]!;
}

export function hammingDistance64(a: bigint, b: bigint): number {
  if (a < 0n || a > U64_MAX || b < 0n || b > U64_MAX) {
    throw new RangeError('Expected unsigned 64-bit hashes');
  }
  let bits = a ^ b;
  let count = 0;
  while (bits) {
    bits &= bits - 1n;
    count++;
  }
  return count;
}
