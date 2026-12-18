import { PolicyEngine } from '@earlier/core';

export function exclusionHost(raw: string): string {
  if (!/^https?:\/\/[^/]/i.test(raw) || /[\u0000-\u0020\u007f\\]/.test(raw)) throw new Error('No eligible site');
  const url = new URL(raw);
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) throw new Error('No eligible site');
  const host = url.hostname.replace(/\.$/, '').toLowerCase();
  // Do not let a UI action add a rule that makes the capture policy reject all requests.
  new PolicyEngine({block: [host]});
  return host;
}
