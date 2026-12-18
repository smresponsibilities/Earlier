import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = await import(new URL('../../.test-tools/node_modules/playwright/index.mjs', import.meta.url).href);

const profile = await mkdtemp(join(tmpdir(), 'earlier-reel-fixture-'));
const path = fileURLToPath(new URL('../../apps/extension/.output/chrome-mv3/', import.meta.url));
const executablePath = process.env.EARLIER_CHROMIUM_EXECUTABLE;
let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    ...(executablePath ? { executablePath } : { channel: 'chromium' }),
    acceptDownloads: true,
    args: ['--disable-extensions-except=' + path, '--load-extension=' + path],
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const page = await context.newPage();
  await page.goto('chrome-extension://' + new URL(worker.url()).host + '/rewind.html');
  await page.getByText('No saved moments yet.').waitFor();
  const diagnostics = [];
  page.on('console', m => { if (m.type() === 'warning' && m.text().startsWith('[earlier-webm]')) diagnostics.push(m.text()); });
  const state = action => page.evaluate(async action => {
    const db = await new Promise((ok, fail) => {
      const r = indexedDB.open('earlier-vault-v1');
      r.onsuccess = () => ok(r.result);
      r.onerror = () => fail(r.error);
    });
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('earlier-vault-v1', { create: true });
    try {
      if (action === 'read') {
        const actual = [];
        for await (const name of dir.keys()) actual.push(name);
        const keys = await new Promise((ok, fail) => {
          const req = db.transaction('frames').objectStore('frames').getAllKeys();
          req.onsuccess = () => ok(req.result);
          req.onerror = () => fail(req.error);
        });
        return { actual: actual.sort(), keys };
      }
      if (action === 'drop') { await dir.removeEntry('reel-frame-1.webp'); return; }
      const localNoon = new Date(); localNoon.setHours(12, 0, 0, 0);
      const ts = localNoon.getTime() - 86_400_000;
      const day = new Date(ts).toISOString().slice(0, 10);
      const canvas = new OffscreenCanvas(320, 192);
      const paint = canvas.getContext('2d');
      const frames = [];
      for (let i = 0; i < 3; i++) {
        const gradient = paint.createLinearGradient(0, 0, 318, 190);
        gradient.addColorStop(0, '#f0e8d8');
        gradient.addColorStop(1, '#655340');
        paint.fillStyle = gradient;
        paint.fillRect(0, 0, 320, 192);
        paint.fillStyle = '#263a21';
        for (let j = 0; j < 11; j++) paint.fillRect(12 + j * 12, 24 + i * 12, 6, 82 - j);
        const image = await canvas.convertToBlob({ type: 'image/webp', quality: 0.9 });
        const file = 'reel-frame-' + i + '.webp';
        const writable = await (await dir.getFileHandle(file, { create: true })).createWritable();
        await writable.write(image);
        await writable.close();
        frames.push({ id: 'reel-frame-' + i, file, day, ts: ts + i * 1000, bytes: image.size,
          segment: 'fixture-reel', domain: 'fixture.test', url: 'https://fixture.test', source: 'browser' });
      }
      await new Promise((ok, fail) => {
        const tx = db.transaction(['frames', 'segments'], 'readwrite');
        tx.oncomplete = ok;
        tx.onabort = () => fail(tx.error);
        tx.objectStore('segments').put({ id: 'fixture-reel', day, start: ts, status: 'ready', pinned: true, pinKey: 1 });
        for (const row of frames) tx.objectStore('frames').put(row);
      });
    } finally { db.close(); }
  }, action);
  await state('seed');
  const before = await state('read');
  assert.equal(before.keys.length, 3);
  await page.reload();
  await page.locator('button.card').first().click();
  const button = page.getByRole('button', { name: 'Export segment reel (.webm)' });
  const received = Promise.race([
    page.waitForEvent('download', {timeout:15_000}),
    page.getByRole('status').filter({hasText:'Could not export this segment'}).waitFor({timeout:15_000})
      .then(() => { throw new Error('Packaged export rejected fixture: ' + diagnostics.join('; ')); }),
  ]);
  void received.catch(() => {});
  await button.click();
  const delivery = await received;
  assert.equal(delivery.suggestedFilename(), 'earlier-segment.webm');
  assert.equal(await delivery.failure(), null);
  const bytes = await readFile(await delivery.path());
  assert(bytes.length > 100 && bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])), 'Missing WebM EBML signature');
  assert.deepEqual(await state('read'), before, 'Reel export modified raw files or frame rows');
  await state('drop');
  let unexpectedDownload = false;
  page.on('download', () => { unexpectedDownload = true; });
  await button.click();
  await page.getByRole('status').filter({ hasText: 'Could not export this segment' }).waitFor();
  assert.equal(unexpectedDownload, false);
  assert.deepEqual((await state('read')).keys, before.keys);
  console.log(JSON.stringify({ webmBytes: bytes.length, rawFramesPreserved: 3, missingFileFailsClosed: true }));
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
