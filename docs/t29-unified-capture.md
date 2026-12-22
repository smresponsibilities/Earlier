# Earlier T-29 · unified capture pipeline, session segments, safe metadata

## What is in place

- **One image pipeline for synthetic checks and real manual saves.** The popup
  no longer runs its own `OffscreenCanvas` encoder or a popup-only SHA-256
  check. `manual-capture.ts` sends the captured JPEG to the background's
  `manual-image` route; the background runs the same `ImageProcessor` path as
  synthetic checks (worker on Firefox, offscreen document on Chromium), keyed
  by `readImageSession()`. The last 64-bit dHash lives in
  `browser.storage.session` under a navigation identity derived from
  `(tabId, windowId, url)`, so closing and reopening the popup still reports
  `'duplicate'` for visually identical screens (`hammingDistance64 <= 4`) and
  writes only one WebP file. The reply carries the encoded WebP bytes back to
  the popup for the vault write (`projectManualImageReply` validates the
  shape, and the Firefox event-page fallback now returns the buffer too).
- **Save anyway.** A duplicate result offers an explicit "Save anyway" action
  that re-runs the capture with dedup disabled (`dedup:false`); the session
  hash still updates.
- **Session-owned segments.** `foreground-offscreen.ts` no longer sets
  `manualBurst: true` and no longer writes `segment: <frame id>`. Bounded
  sessions mint a session-scoped segment ID in the background and pass it with
  the tab zoom and sanitized title; `vault-worker.ts` gained `ensureSegment`,
  which creates the session segment atomically with the first frame. Renaming
  the live segment in Overview (or any frame count) can no longer fracture or
  orphan the session, because frames address the segment directly instead of
  piggybacking on `extendManualSegment()`.
- **Safe baseline metadata.** Manual saves and session frames store real
  `dpr` (`devicePixelRatio` of the capturing surface) and `zoomFactor`
  (`browser.tabs.getZoom(tabId)`), plus the sanitized tab title from
  `safeTitle()` in `media/session.ts`: control characters are stripped, the
  title is capped at 512 characters and omitted entirely when the URL is a
  sensitive location (`sensitiveLocation()` exported from core policy: bank /
  auth / checkout host presets, secret path or secret fragment). Frame rows
  now carry `title`, and Overview cards render the captured title alongside
  the origin (custom labels still win).

## Verification performed

- Storage strict tsc (Gate 3 check): 0 errors. Extension svelte-check: 0
  errors, 0 warnings. Core tests: 180 pass. Extension unit tests: 86 pass,
  including new guards for the `manual-image` route, session-key stability
  across popup opens, and title sanitization.
- `scripts/storage-gate/vault.browser.test.ts` gained a real-Chromium test:
  the first `guardedPut` with `ensureSegment` creates the session segment
  atomically, later frames (written after a simulated live rename) keep
  joining the same segment, and durable rows carry title/dpr/zoomFactor.
  It runs in the Gate 3 browser-storage workflow.
- Physical duplicate-across-popup-opens behavior is exercised by the packaged
  capture fixtures; the physical receipt rows remain the owner's run.
