// Shared real-capture harness for T-37D (t37-real-capture.mjs) and T-37E
// (t37-real-capture-day.mjs). Everything here drives the REAL built extension
// through genuine browser input: CDP Input events for extension pages, native
// UIA for the Windows host-permission prompt, and read-only IDB/OPFS dumps for
// receipts. No vault-worker putBatch frame seeding lives anywhere in these
// suites — the only storage mutation they perform is the T-37E test-only
// timestamp aging of frames that browser.tabs.captureVisibleTab already
// captured (ts/day/start/end plus the matching search-shard day), never pixels.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const inputScript = fileURLToPath(new URL('../bounded-session-gate/windows-input.ps1', import.meta.url));

export function civilDay(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export async function until(fn, label, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await fn().catch(() => undefined);
    if (value) return value;
    await delay(150);
  }
  throw new Error(label);
}

export async function targetsOf(browser) {
  const { targetInfos } = await browser.send('Target.getTargets');
  return targetInfos;
}
export async function attachTarget(browser, targetId) {
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params = {}) => browser.send(method, params, sessionId);
  await send('Page.enable').catch(() => {});
  const evalJs = async (expression, awaitPromise = true) => {
    const reply = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
    if (reply.exceptionDetails) {
      throw new Error(reply.exceptionDetails.exception?.description ?? 'Evaluation failed');
    }
    return reply.result?.value;
  };
  const waitForFn = (expression, label, timeout = 20000) => until(() => evalJs(expression), label, timeout);
  const clickPoint = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  };
  const clickButton = async (label, { exact = true, selector = 'button' } = {}) => {
    const box = await waitForFn(`(() => {
      const target = ${JSON.stringify(label)};
      const match = text => ${exact ? 'text === target' : 'text.includes(target)'};
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(
        node => !node.disabled && !node.hidden && node.getClientRects().length > 0 && match((node.textContent ?? '').trim()),
      );
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      el.focus();
      const rect = el.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`, `Button "${label}" not clickable`);
    await clickPoint(box.x, box.y);
  };
  const clickSelector = async selector => {
    const box = await waitForFn(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el || el.disabled || el.hidden || el.getClientRects().length === 0) return null;
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      el.focus();
      const rect = el.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`, `Selector "${selector}" not clickable`);
    await clickPoint(box.x, box.y);
  };
  const fillInput = async (selector, value) => {
    const found = await waitForFn(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el || el.disabled || el.hidden) return false;
      el.focus();
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, ${JSON.stringify(value)});
      else el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`, `Input "${selector}" not editable`);
    assert.equal(found, true);
  };
  const setFiles = async (selector, files) => {
    await send('DOM.enable');
    const { root } = await send('DOM.getDocument', { depth: -1 });
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector });
    assert(nodeId > 0, `File input "${selector}" not found`);
    await send('DOM.setFileInputFiles', { nodeId, files });
  };
  const waitDialogAccept = () =>
    browser.waitForEvent('Page.javascriptDialogOpening', { sessionId, timeout: 10000 })
      .then(() => send('Page.handleJavaScriptDialog', { accept: true }));
  return {
    targetId, sessionId, send, evalJs, waitForFn, clickButton, clickSelector, fillInput, setFiles, waitDialogAccept,
    bringToFront: () => send('Page.bringToFront'),
    navigate: async url => {
      const { errorText } = await send('Page.navigate', { url });
      assert(!errorText, 'Navigation failed: ' + errorText);
      await waitForFn(`(location.href === ${JSON.stringify(url)} || location.href === ${JSON.stringify(url + '/')}) && document.readyState === 'complete'`,
        'Document did not become ready: ' + url);
    },
    close: () => browser.send('Target.closeTarget', { targetId }).catch(() => {}),
  };
}
/** Read-only dump of every frame/segment row for receipts and assertions. */
export const dumpVault = page => page.evalJs(`(async () => {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('earlier-vault-v1');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    if (!db.objectStoreNames.contains('frames')) return { frames: [], segments: [] };
    const read = (store, index) => new Promise((resolve, reject) => {
      const tx = db.transaction(store);
      const req = index ? tx.objectStore(store).index(index).getAll() : tx.objectStore(store).getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const [frames, segments] = await Promise.all([read('frames'), read('segments')]);
    return {
      frames: frames.map(f => ({
        id: f.id, segment: f.segment, day: f.day, ts: f.ts, domain: f.domain, url: f.url,
        title: f.title ?? '', zoomFactor: f.zoomFactor, visibleText: f.visibleText ?? '',
        scrollRatio: f.scrollRatio, file: f.file ?? '', reelOffsetMs: f.reelOffsetMs ?? null,
      })),
      segments: segments.map(s => ({
        id: s.id, day: s.day, start: s.start, end: s.end ?? null, dwellMs: s.dwellMs ?? null, pinned: Boolean(s.pinned),
      })),
    };
  } finally { db.close(); }
})()`);
/** The last 50 origin-scrubbed capture/skip decision reasons (session storage). */
export const readCaptureLog = page => page.evalJs(
  `chrome.storage.session.get('earlier-capture-log').then(m => m['earlier-capture-log'] ?? [])`);

/** OPFS file count and byte total under the vault directory (raw frames only). */
export const opfsStats = page => page.evalJs(`(async () => {
  let files = 0, bytes = 0;
  const walk = async dir => {
    for await (const entry of dir.values()) {
      if (entry.kind === 'file') { files++; bytes += (await entry.getFile()).size; }
      else if (entry.name !== 'compactions') await walk(entry);
    }
  };
  try { await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle('earlier-vault-v1')); }
  catch { return { files: 0, bytes: 0 }; }
  return { files, bytes };
})()`);

/**
 * Enables Tier 2 through the real Overview settings drawer and accepts the
 * real native Windows permission prompt via UIA. The request stays bound to
 * the CDP mouse click (a trusted user gesture); the manifest is never touched.
 */
export async function grantTier2ViaOverview({ browser, extension, engine, browserPid, executablePath, warningLabels = [] }) {
  const page = await browser.newPage(extension + '/rewind.html');
  const overview = await attachTarget(browser, page.targetId);
  await overview.bringToFront();
  await overview.waitForFn(`document.querySelector('h1')?.textContent?.trim() === 'Overview'`, 'Overview heading missing');
  await overview.clickSelector('details.auto-capture-drawer summary');
  await overview.waitForFn(`document.body.textContent.includes('Tier 2 auto-capture is off.')`, 'Tier 2 drawer did not render the off state');
  await overview.clickButton('Enable auto-capture…');
  try {
    execFileSync('powershell.exe', [
      '-STA', '-NoProfile', '-NonInteractive', '-File', inputScript,
      '-ExpectedPid', String(browserPid), '-ExpectedBinary', executablePath,
      '-Engine', engine, '-Mode', 'grant',
      '-MeasuredWarningJson', JSON.stringify(warningLabels),
    ], { timeout: 45000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    const stderr = String(error?.stderr ?? '') || String(error?.stdout ?? '') || String(error);
    const state = await overview.evalJs(
      `Promise.all([
        chrome.storage.local.get('earlier-auto-capture-v1').then(m => m['earlier-auto-capture-v1']),
        Promise.resolve(document.querySelector('.auto-capture-drawer [role="alert"]')?.textContent?.trim() ?? ''),
        chrome.permissions.contains({ origins: ['http://*/*', 'https://*/*'] }),
      ]).then(([state, alert, granted]) => JSON.stringify({ enabled: state?.enabled ?? null, alert, granted }))`
    ).catch(() => 'state unreadable');
    throw new Error('Native consent helper failed: ' + stderr.slice(0, 600) + ' | extension state: ' + state);
  }
  await overview.waitForFn(
    `chrome.storage.local.get('earlier-auto-capture-v1').then(m => m['earlier-auto-capture-v1']?.enabled === true)`,
    'Native grant accepted but Tier 2 enable did not persist', 25000);
  await overview.waitForFn(`document.body.textContent.includes('Tier 2 auto-capture is on')`, 'Tier 2 drawer did not show the on state');
  return overview;
}
/** Changes the Tier 2 cadence through the Overview drawer select. */
export async function setTier2Cadence(overview, seconds) {
  await overview.evalJs(`(() => {
    const select = document.querySelector('.auto-capture-drawer select');
    if (!select) throw new Error('Cadence select missing');
    select.value = ${JSON.stringify(String(seconds))};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await overview.waitForFn(
    `chrome.storage.local.get('earlier-auto-capture-v1').then(m => m['earlier-auto-capture-v1']?.cadenceSeconds) === ${seconds}`,
    'Cadence change did not persist');
}

/** Flips Allowlist-only mode and replaces the allow rules via the real drawer. */
export async function setAllowlist(overview, { allowlistOnly, allow = [] }) {
  await overview.evalJs(`(() => {
    const box = [...document.querySelectorAll('.auto-capture-drawer label input[type="checkbox"]')]
      .find(input => input.closest('label')?.textContent?.includes('Allowlist-only mode'));
    if (!box) throw new Error('Allowlist-only toggle missing');
    if (box.checked !== ${allowlistOnly ? 'true' : 'false'}) box.click();
  })()`);
  await overview.waitForFn(
    `chrome.storage.local.get('earlier-auto-capture-v1').then(m => m['earlier-auto-capture-v1']?.allowlistOnly) === ${allowlistOnly ? 'true' : 'false'}`,
    'Allowlist-only toggle did not persist');
  for (const rule of allow) {
    await overview.fillInput('.tier2-allow input[type="text"]', rule);
    await overview.clickButton('Add', { selector: '.tier2-allow button' });
    await overview.waitForFn(
      `chrome.storage.local.get('earlier-auto-capture-v1').then(m => (m['earlier-auto-capture-v1']?.allow ?? []).includes(${JSON.stringify(rule)}))`,
      'Allow rule did not persist: ' + rule);
  }
}
/**
 * T-37E test-only timestamp aging. Moves ts/day of already-captured genuine
 * frames and day/start/end of their segments (plus the matching search-shard
 * day via the standard delta channel) so 24h+ intervals, midnight rollovers,
 * 10m compaction closure and 35-day pruning execute in minutes. Pixels, file
 * names, hashes and compaction metadata are never touched.
 */
export async function ageTimestamps(page, plan) {
  return page.evalJs(`(async () => {
    const plan = ${JSON.stringify(plan)};
    const dayKeyOf = ts => {
      const d = new Date(ts);
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    };
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('earlier-vault-v1');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const read = store => new Promise((resolve, reject) => {
      const tx = db.transaction(store);
      const req = tx.objectStore(store).getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      const frameShifts = new Map((plan.frames ?? []).map(shift => [shift.id, shift]));
      const segmentShifts = new Map((plan.segments ?? []).map(shift => [shift.id, shift]));
      // Phase 1 (readonly): current searchable copies of the moved frames.
      const payloads = new Map();
      if (frameShifts.size) {
        for (const base of await read('search_shards'))
          for (const frame of base.frames ?? []) if (frameShifts.has(frame.id)) payloads.set(frame.id, { frame, month: base.id });
        for (const delta of (await read('search_deltas')).sort((a, b) => a.id - b.id)) {
          if (delta.op === 'upsert' && frameShifts.has(delta.payload.id)) payloads.set(delta.payload.id, { frame: delta.payload, month: delta.monthKey });
          else if (delta.op === 'delete' && payloads.has(delta.frameId)) payloads.delete(delta.frameId);
        }
      }
      // Phase 2 (readwrite): rewrite the aged rows and mirror day changes
      // into the search index with the same delete/upsert deltas Overview uses.
      const moved = { frames: 0, segments: 0, shardPatches: 0 };
      const frameWrites = [];
      for (const frame of await read('frames')) {
        const shift = frameShifts.get(frame.id);
        if (shift === undefined) continue;
        const oldDay = frame.day;
        // An explicit day override lets the midnight-rollover check pair a
        // 23:55 civil-day key with a forget window ts from the live session.
        const newDay = typeof shift.day === 'string' ? shift.day : dayKeyOf(shift.ts);
        frameWrites.push([frame.id, { ...frame, ts: shift.ts, day: newDay }]);
        if (oldDay !== newDay) {
          const payload = payloads.get(frame.id);
          if (payload) {
            frameWrites.push(['__delta__', { version: 1, monthKey: payload.month, op: 'delete', frameId: frame.id }]);
            frameWrites.push(['__delta__', { version: 1, monthKey: newDay.slice(0, 7), op: 'upsert', payload: { ...payload.frame, day: newDay } }]);
            moved.shardPatches++;
          }
        }
        moved.frames++;
      }
      const segmentWrites = [];
      for (const segment of await read('segments')) {
        const shift = segmentShifts.get(segment.id);
        if (!shift) continue;
        const day = typeof shift.day === 'string' ? shift.day : dayKeyOf(shift.start);
        segmentWrites.push([segment.id, { ...segment, day, start: shift.start, ...(shift.end !== undefined ? { end: shift.end } : {}) }]);
        moved.segments++;
      }
      await new Promise((resolve, reject) => {
        const tx = db.transaction(['frames', 'segments', 'search_deltas'], 'readwrite');
        tx.onerror = () => reject(tx.error);
        tx.oncomplete = () => resolve();
        const frames = tx.objectStore('frames');
        const segments = tx.objectStore('segments');
        const deltas = tx.objectStore('search_deltas');
        for (const [key, value] of frameWrites) key === '__delta__' ? deltas.add(value) : frames.put(value);
        for (const [id, row] of segmentWrites) segments.put(row);
      });
      return moved;
    } finally { db.close(); }
  })()`);
}

/**
 * Opens the real toolbar action popup over a focused page via the native OS
 * shortcut (windows-input.ps1 toolbar mode sends Ctrl+Shift+Y) — the same
 * reliable path the walkthrough and the bounded-session gate use on Chrome
 * and Edge. Returns the attached popup page tools.
 */
export async function openPopupOver(browser, extension, engine, browserPid, executablePath, webPage) {
  for (const stale of (await targetsOf(browser)).filter(t => t.url === extension + '/popup.html' && t.type !== 'service_worker')) {
    await browser.send('Target.closeTarget', { targetId: stale.targetId }).catch(() => {});
  }
  await until(
    async () => !(await targetsOf(browser)).some(t => t.url === extension + '/popup.html' && t.type !== 'service_worker'),
    'Previous action popup still closing',
  );
  if (webPage) {
    await webPage.bringToFront();
    await webPage.waitForFn(`document.hasFocus() && document.visibilityState === 'visible'`, 'Fixture tab did not focus');
  }
  await delay(150);
  execFileSync('powershell.exe', [
    '-STA', '-NoProfile', '-NonInteractive', '-File', inputScript,
    '-ExpectedPid', String(browserPid), '-ExpectedBinary', executablePath,
    '-Engine', engine, '-Mode', 'toolbar',
  ], { timeout: 30000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const popupTarget = await until(
    async () => (await targetsOf(browser)).find(t => t.url === extension + '/popup.html' && t.type !== 'service_worker'),
    'Action popup target did not open',
  );
  const popup = await attachTarget(browser, popupTarget.targetId);
  await popup.waitForFn(`document.querySelector('#popup-status') !== null`, 'Popup DOM did not mount');
  return popup;
}

/** Waits for a substring in the popup's live status line. */
export const waitPopupStatus = (popup, substring, timeout = 20000) =>
  popup.waitForFn(
    `(() => {
      const text = document.querySelector('#popup-status')?.textContent?.trim() || '';
      return text.includes(${JSON.stringify(substring)}) ? text : null;
    })()`,
    `Popup status never included "${substring}"`,
    timeout,
  );

/** Waits until Overview's Storage Health drawer reports the given reel-backed state. */
export async function waitForHealth(overview, predicate, label, timeout = 90000) {
  return until(async () => {
    await overview.clickButton('Refresh storage health');
    await delay(500);
    const text = await overview.evalJs(`document.querySelector('details.storage-health p')?.textContent?.trim() ?? ''`);
    return predicate(text) ? text : null;
  }, label, timeout);
}





