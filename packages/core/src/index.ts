export { BRAND } from './brand';

export const FOUNDATION = Object.freeze({
  captureEnabled: false,
  hostAccessEnabled: false,
  pageTextEnabled: false,
} as const);

export { computeDHash64, hammingDistance64 } from './dhash';
export { PolicyEngine, verifyPostCaptureUrl } from './policy';
export type { CaptureContext, Decision, PolicyOptions } from './policy';
