import { PolicyEngine, canonicalCaptureHost, parseCaptureUrl } from '@earlier/core';

export function exclusionHost(raw: string): string {
  const url = parseCaptureUrl(raw);
  if (!url) throw new Error('No eligible site');
  const host = canonicalCaptureHost(url);
  // Do not let a UI action add a rule that makes the capture policy reject all requests.
  new PolicyEngine({block: [host]});
  return host;
}
