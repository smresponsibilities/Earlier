export { BRAND } from './brand';

export const FOUNDATION = Object.freeze({
  captureEnabled: false,
  hostAccessEnabled: false,
  pageTextEnabled: false,
} as const);

export { computeDHash64, hammingDistance64 } from './dhash';
export { PolicyEngine, canonicalCaptureHost, parseCaptureUrl, verifyPostCaptureUrl } from './policy';
export type { CaptureContext, Decision, PolicyOptions } from './policy';
export { clusterVisits, SegmentClusterer, SegmentEditor, TopicOrganizer, tokenize } from './chaptering';
export type { Bucket, Segment, TopicLane, Visit } from './chaptering';
export { SearchIndex } from './search';
export type { SearchFrame, SearchHit } from './search';
export { UI_STRINGS, formatString } from './ui-strings';
export type { UIKey, UIStrings } from './ui-strings';

export { decodeCompanionEvent } from './companion-events';
export type { CompanionDecodeResult, CompanionEventKind, CompanionEventV1, CompanionSource } from './companion-events';
