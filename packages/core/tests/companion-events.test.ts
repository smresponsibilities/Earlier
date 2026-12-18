import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeCompanionEvent } from '../src/companion-events.ts';

const start = { version: 1, source: 'browser', kind: 'session-start', elapsedMs: 0 };

test('accepts bounded synthetic browser and desktop lifecycle records', () => {
  const end = { ...start, source: 'desktop', kind: 'session-end', elapsedMs: 86_400_000 };
  const browser = decodeCompanionEvent(JSON.stringify(start), 'browser');
  assert.deepEqual(browser, { ok: true, event: start });
  assert.equal(browser.ok && Object.isFrozen(browser.event), true);
  assert.deepEqual(decodeCompanionEvent(JSON.stringify(end), 'desktop'), { ok: true, event: end });
});

test('rejects wrong source, version, kinds and noncanonical timing', () => {
  assert.deepEqual(decodeCompanionEvent(JSON.stringify(start), 'desktop'), { ok: false, error: 'provenance' });
  for (const [patch, error] of [
    [{ source: 'fixture' }, 'provenance'],
    [{ version: '1' }, 'version'],
    [{ version: 2 }, 'version'],
    [{ kind: 'open' }, 'kind'],
    [{ elapsedMs: '0' }, 'elapsed'],
    [{ elapsedMs: 1 }, 'elapsed'],
    ...[-1, 86_400_001, 1.25, Number.MAX_SAFE_INTEGER + 1].map(elapsedMs => [
      { kind: 'session-end', elapsedMs }, 'elapsed',
    ]),
  ] as const) {
    assert.deepEqual(decodeCompanionEvent(JSON.stringify({ ...start, ...patch }), 'browser'), {
      ok: false,
      error,
    });
  }
});

test('rejects unexpected fields including navigation and sensitive content without echoing them', () => {
  for (const extra of [
    { url: 'https://fixture.invalid/' }, { title: 'synthetic' }, { pixels: [0] },
    { text: 'synthetic' }, { attachments: [] }, { payload: {} },
  ]) {
    assert.deepEqual(decodeCompanionEvent(JSON.stringify({ ...start, ...extra }), 'browser'), {
      ok: false,
      error: 'shape',
    });
  }
});

test('only parses bounded UTF-8 JSON records with all fields', () => {
  const base = JSON.stringify(start);
  assert.deepEqual(decodeCompanionEvent(base.padEnd(256), 'browser'), { ok: false, error: 'noncanonical' });
  assert.deepEqual(decodeCompanionEvent(base.replace('"version":1', '"version":"synthetic",\"version\":1'), 'browser'), {
    ok: false,
    error: 'noncanonical',
  });
  assert.deepEqual(decodeCompanionEvent(base.padEnd(257), 'browser'), { ok: false, error: 'size' });
  assert.deepEqual(decodeCompanionEvent('"'.concat('é'.repeat(128), '"'), 'browser'), { ok: false, error: 'size' });
  assert.deepEqual(decodeCompanionEvent('{', 'browser'), { ok: false, error: 'json' });
  for (const bad of ['null', '[]', '[{}]', '1', '{"version":1}']) {
    assert.deepEqual(decodeCompanionEvent(bad, 'browser'), { ok: false, error: 'shape' });
  }
});
