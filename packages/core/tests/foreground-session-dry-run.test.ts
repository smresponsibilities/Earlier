import assert from 'node:assert/strict';
import test from 'node:test';
import { DRY_RUN_LIMITS, DryRunSessionCoordinator, type DryRunContext } from '../src/foreground-session-dry-run.ts';

const good: DryRunContext = {
  tabId: 10, windowId: 20, url: 'https://example.test/page',
  focused: true, visible: true, hasPermission: true, policyAllows: true,
};
const hash = (n: number) => n.toString(16).padStart(16, '0');
const start = (session: DryRunSessionCoordinator) => {
  const token = session.start(0, good, true);
  assert(token);
  return token;
};

test('default off, no implicit consent or unsafe URL', () => {
  const session = new DryRunSessionCoordinator();
  assert.equal(session.running, false);
  assert.deepEqual(session.offer({}, 0, good, hash(0)), { kind: 'ignored', reason: 'off' });
  assert.equal(session.start(0, good, false), null);
  for (const url of ['chrome://settings', 'https://user@example.test/', 'https://example.test/?q=private']) {
    assert.equal(session.start(0, { ...good, url }, true), null);
  }
  assert.equal(session.start(Number.POSITIVE_INFINITY, good, true), null);
});

test('same-origin and same-window tab changes stop even if permission survives', () => {
  for (const patch of [
    { tabId: 11 }, { windowId: 21 }, { url: 'https://example.test/another-page' },
    { focused: false }, { visible: false }, { policyAllows: false }, { hasPermission: false },
  ]) {
    const session = new DryRunSessionCoordinator();
    const token = start(session);
    assert.deepEqual(session.observe(token, 2, { ...good, ...patch }),
      { kind: 'stopped', reason: 'context-changed' });
    assert.deepEqual(session.offer(token, 6_000, good, hash(1)), { kind: 'ignored', reason: 'off' });
  }
});

test('explicit stop and fresh generations cannot be resumed by prior handles', () => {
  const session = new DryRunSessionCoordinator();
  const old = start(session);
  assert.equal(session.start(1, good, true), null);
  session.stop();
  assert.equal(session.stopReason, 'explicit');
  const newer = session.start(2, good, true);
  assert(newer);
  assert.notEqual(newer, old);
  assert.deepEqual(session.offer(old, 3, { ...good, tabId: 99 }, hash(0)),
    { kind: 'ignored', reason: 'stale-generation' });
  assert.deepEqual(session.offer(newer, 4, good, hash(0)), { kind: 'would-record', count: 1 });
});

test('interval applies to attempts; duplicates and invalid fingerprints add no frames', () => {
  const session = new DryRunSessionCoordinator();
  const token = start(session);
  assert.deepEqual(session.offer(token, 0, good, hash(10)), { kind: 'would-record', count: 1 });
  assert.deepEqual(session.offer(token, 4_999, good, hash(2)), { kind: 'ignored', reason: 'rate-limit' });
  assert.deepEqual(session.offer(token, 5_000, good, hash(10).toUpperCase()), { kind: 'ignored', reason: 'duplicate' });
  assert.deepEqual(session.offer(token, 9_999, good, hash(2)), { kind: 'ignored', reason: 'rate-limit' });
  assert.deepEqual(session.offer(token, 10_000, good, 'unvalidated'), { kind: 'ignored', reason: 'invalid-fingerprint' });
  assert.deepEqual(session.offer(token, 15_000, good, hash(2)), { kind: 'would-record', count: 2 });
  assert.deepEqual(session.offer(token, 20_000, good, hash(10)), { kind: 'ignored', reason: 'duplicate' });
});

test('expires exactly at ten minutes and fails closed for a regressing clock', () => {
  const session = new DryRunSessionCoordinator();
  const token = start(session);
  assert.deepEqual(session.offer(token, DRY_RUN_LIMITS.durationMs - 1, good, hash(0)),
    { kind: 'would-record', count: 1 });
  assert.deepEqual(session.observe(token, DRY_RUN_LIMITS.durationMs, good), { kind: 'stopped', reason: 'expired' });
  const other = start(session);
  assert.equal(session.observe(other, 2, good), null);
  assert.deepEqual(session.observe(other, 1, good), { kind: 'stopped', reason: 'clock-invalid' });
});

test('thirtieth distinct event closes session immediately without writing media', () => {
  const session = new DryRunSessionCoordinator();
  const token = start(session);
  for (let i = 0; i < DRY_RUN_LIMITS.frames; i++) {
    assert.deepEqual(session.offer(token, i * DRY_RUN_LIMITS.intervalMs, good, hash(i)),
      { kind: 'would-record', count: i + 1 });
  }
  assert.equal(session.running, false);
  assert.equal(session.stopReason, 'limit');
  assert.deepEqual(session.offer(token, 150_000, good, hash(30)), { kind: 'ignored', reason: 'off' });
});
