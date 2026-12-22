# Earlier next engineering tickets (T-26 to T-37)

Execution backlog from candidate `758d970` (`feat/t25-release-readiness`) to a Rewind-style local browser timeline with opt-in continuous auto-capture, scoped text indexing, cross-day search, idle compaction, and deep day-level review.

Write and execute one ticket at a time against `main`. No ticket is done until the user-facing extension path works end-to-end in real Chrome, Edge, and Firefox builds, not only inside standalone `scripts/` test harnesses.

## Progress and regression audit at `c719868` (current `main`)

Commits `a2f0898`..`c719868` executed `T-26` through `T-30` on `main`. While `Gate 2 Pure Core`, `Gate 8 Supply Chain`, `Windows Native History Consent`, and `Windows Native Save As` pass on `c719868`, **six CI workflows fail on `c719868`** and real browser capture/compaction are currently broken:

1. **`T-26` (mostly landed, 1 lint warning regressed).** `tabGroups` removed, Node `^24 || ^26` aligned, unmerged `T-13`–`T-17` branches merged, and `docs/t25-release-readiness.md` updated. `T-28` later re-introduced 1 `oxlint` warning (`readRequest` unused import in `packages/storage/src/search-sync.ts:3`).
2. **`T-27` (demo landed; physical Windows smoke still `NOT RUN`).** `apps/demo-site/privacy.html` and `verify.html` added and `T-12` comparisons explicitly deferred in `docs/roadmap.md`. `tests/artifacts/smoke/windows-smoke-draft.md` is uncommitted in the working tree with browsers marked `OPENED; OWNER RESULT NOT RECORDED` and all 7 checklist rows `NOT RUN`.
3. **`T-28` (core search landed; broke Gate 3 and Gate 7 runners + minor UI/sync bugs).**
   - `packages/storage/src/index.ts` exports `./search-sync.ts`, which `scripts/storage-gate/test.mjs` and `scripts/compaction-gate/browser.mjs` do not serve, causing **`Gate 3 Browser Storage`, `Gate 3 Browser Compaction`, and `Gate 7 Privacy and Soak` to fail on both Linux and Windows** (`Failed to fetch dynamically imported module: .../search-sync.ts`).
   - `Overview.svelte` `jumpToResult()` sets `step = 0` instead of jumping to the matching frame inside the block, and `shard-sync.ts` uses `edits[key]?.title ?? ...`, keeping an empty string `""` if a user clears a label instead of falling back.
4. **`T-29` (broke both manual capture and bounded tabCapture on Chrome and Edge + broke Gate 4).**
   - **`Playwright Native Capture` failed on Signed Chrome and Signed Edge** (`'Earlier could not prepare the screenshot. Nothing was saved.'`): `apps/extension/entrypoints/image-offscreen/main.ts` still calls `runImage(message)` (which discards the encoded WebP buffer) instead of returning bytes, and `browser.runtime.sendMessage` in Chromium JSON-serializes `ArrayBuffer` into `{}` anyway, failing `buffer instanceof ArrayBuffer` in `background.ts` and `projectManualImageReply()`.
   - **`Gate Optional Tab Capture` failed on Signed Chrome and Signed Edge** (`startStage: 'media'`, `reason: 'capture-error'`): `foreground-background.ts` added `segmentId`, `zoomFactor`, and `title` to `foreground-offscreen/begin`, while `apps/extension/media/foreground-offscreen.ts:125` still enforces `isExactRecord(m, ['kind', 'id'], ['streamId', 'origin', 'expiresAt'])` and silently drops the message.
   - **`Gate 4 Image Bridge` failed on Linux and Windows**: `manual-capture.ts` added `<button hidden>Save anyway</button>` inside `.manual-save`, breaking `locator('.manual-save button')` strict-mode matching in `scripts/image-gate/chromium-extension.mjs:90`.
5. **`T-30` (idle compaction and sprite scrubbing are non-functional in real browser pages).**
   - `apps/extension/entrypoints/rewind/compaction-queue.ts` runs `publishReel()` directly on the `Overview` window thread, where `FileSystemFileHandle.createSyncAccessHandle()` in `packages/storage/src/compaction-vault.ts` is unavailable (requires a Dedicated Worker such as `packages/storage/src/compaction-vault-worker.ts`).
   - `apps/extension/entrypoints/rewind/data.ts` `loadCompactionStrip()` reads `row.sprite.id` from the root `earlier-vault-v1` directory instead of `dir.getDirectoryHandle('compactions')`, always throwing `NotFoundError`.

**Rule going forward:** Complete `T-30B` to restore green CI and working real-browser capture/compaction on `main` **before** starting `T-31`. After `T-36`, complete `T-37` to run every user flow end-to-end.

---

## Phase 1. Stabilize the v0.1 baseline

### T-26 · Consolidate unmerged branches, drop `tabGroups`, and align toolchain

**Scope.** Repository hygiene and clean `main` baseline before new product work.

**Requirements.**
1. Inspect and resolve all unmerged branches relative to `origin/main`:
   - Land or close `origin/fix/t13-static-module-sink-coverage`, `origin/feat/t14-offline-recovery-monograms`, `origin/fix/t15-blocked-vault-open`, `origin/fix/t16-foreground-window-identity`, `origin/fix/t17-overview-keyboard-focus`, `origin/fix/t17-demo-keyboard-reduced-motion-20261219`, `origin/docs/earlier-ticket-acceptance-status`, and `feat/t25-release-readiness`.
   - Keep `origin/feat/t18-companion-event-contract` separate until `T-36` unless merged cleanly into `packages/core`.
2. Remove unused `tabGroups` from `optional_permissions` in `apps/extension/wxt.config.ts`, `scripts/check-build.mjs`, and `docs/store-listing-v0.1.md`.
3. Fix all 13 `oxlint` warnings (`no-unused-vars`, `no-control-regex`, `no-useless-escape`, `unicorn/no-new-array`, `unicorn/no-useless-spread`, `unicorn/prefer-string-starts-ends-with`) so `pnpm lint` runs clean.
4. Align the Node version contract (`engines` in `package.json`, CI workflows, and `scripts/smoke/run-windows-smoke.ps1`) so local and CI runs do not mismatch Node 24 and Node 26.
5. Re-run `pnpm release:packages -- --compare` on the merged `main` commit and update `docs/t25-release-readiness.md` with that exact SHA and output checksums.

**Done when.**
- `git branch -r --no-merged origin/main` contains no stranded `v0.1` fix branches.
- `pnpm check:all` passes with 0 `oxlint` errors, 0 `oxlint` warnings, and 0 `svelte-check` diagnostics.
- Emitted `apps/extension/.output/*/manifest.json` files do not contain `tabGroups`.
- `pnpm release:packages -- --compare --expected-sha $(git rev-parse HEAD)` passes and matches `docs/t25-release-readiness.md`.

---

### T-27 · Public privacy page, demo completeness (T-12), and physical Windows v0.1 receipt (T-25)

**Scope.** `apps/demo-site`, `docs/`, and physical Windows desktop acceptance.

**Requirements.**
1. Expand `apps/demo-site` (`apps/demo-site/src/Demo.svelte` and supporting views) to include:
   - A public Privacy Policy matching the exact storage, optional History, and local export disclosures in `docs/store-listing-v0.1.md`.
   - A Verify Locally guide covering frozen install, source builds, strict CSP (`connect-src 'none'`), and `scripts/network-gate/packaged.mjs`.
   - Either add the evidence-backed competitor comparison pages listed in `T-12` of `docs/roadmap.md`, or explicitly defer them in `docs/roadmap.md`.
2. Keep `pnpm build:demo` under 1.2 MB total asset size and passing `.github/workflows/launch-evidence.yml` (`scripts/launch-gate/demo-media.mjs`).
3. Execute `scripts/smoke/run-windows-smoke.ps1` on a physical Windows desktop for Chrome, Edge, and Firefox at the exact release candidate SHA, completing every row in `docs/v0.1-smoke-receipt.md` including a real local-midnight boundary and native Save As hold (>2s delay).

**Done when.**
- `apps/demo-site/dist` includes working Privacy Policy and Verify Locally pages under 1.2 MB with zero external network requests.
- Every row in the physical Windows receipt records an observed `PASS` (or documented blocker) across Chrome, Edge, and Firefox with browser versions and exact build tree hashes.
- Store listing drafts in `docs/store-listing-v0.1.md` point to real live routes ready for Pages deployment.

---

## Phase 2. Wire the core packages into the real extension

### T-28 · Persistent cross-day BM25 search and shard sync

**Scope.** `packages/storage/src/search-storage.ts`, `packages/storage/src/vault-worker.ts`, `packages/storage/src/index.ts`, `apps/extension/entrypoints/rewind/data.ts`, `apps/extension/entrypoints/rewind/backup.ts`, `apps/extension/entrypoints/rewind/Overview.svelte`.

**Requirements.**
1. Add a cross-month search operation on `VaultClient` and `vault-worker.ts` (such as `{ kind: 'search'; query: string; limit?: number }`) that queries all stored `search_shards` and `search_deltas` via `loadMonth()` in `search-storage.ts`, pruning months using `after:` and `before:` filters and returning `{ id, day, score, snippet }`.
2. Keep `search_shards` and `search_deltas` synchronized whenever Overview mutates metadata:
   - `saveEdit` in `data.ts` emits `search_deltas` upserts with the updated label so custom names are searchable across days.
   - `setSegmentPin` in `data.ts` updates `pinned` across all frames of the segment in `search_deltas` so `pinned:true` works across days.
   - `groupFrames` in `data.ts` propagates split/merge group and bucket updates into `search_deltas`.
   - `importMetadata` in `backup.ts` reconciles restored labels and pins into `search_deltas` inside the same `DIRECTORY` Web Lock transaction.
3. Merge optional imported History visits into Overview search results in memory when History permission is active, without writing browsing history into `search_shards`.
4. Replace the single-day ephemeral `SearchIndex` in `Overview.svelte` with cross-day search results showing matching snippets, timestamps, and origins, and jumping to the selected day and moment on click.

**Done when.**
- Capturing frames on Day A and Day B, switching Overview to Day B, and querying Day A's label, domain, or bucket returns Day A's match and navigates to it on click.
- Querying `pinned:true` returns pinned segments across days after browser reload and after `importMetadata()` backup restore.
- Deleting or forgetting a frame removes it from `search_shards` and `search_deltas` immediately.
- Browser storage tests in `scripts/storage-gate/` cover cross-month search, rename sync, pin sync, and backup-import pin reconciliation.

---

### T-29 · Unified dHash capture pipeline, clean session segments, and safe page metadata

**Scope.** `apps/extension/entrypoints/background.ts`, `apps/extension/entrypoints/popup/manual-capture.ts`, `apps/extension/media/`, `packages/storage/src/vault-worker.ts`.

**Requirements.**
1. Remove the duplicate inline canvas WebP encoder and popup-only SHA-256 check in `manual-capture.ts`. Route real manual captures through `ImageProcessor` (`packages/media/src/image.ts`) and `readImageSession()` (`apps/extension/media/session.ts`) in `background.ts`, unifying synthetic test paths and real capture paths under one pipeline.
   - Key the last `dHash` in `browser.storage.session` by `(tabId, windowId, navigation/url)` so closing and reopening the popup still skips visually identical screens (`hammingDistance64 <= 4`), with an optional explicit "Save anyway" action if the user wants a duplicate frame.
2. Remove `manualBurst: true` from `apps/extension/media/foreground-offscreen.ts` so bounded recording sessions no longer piggyback on `extendManualSegment()`.
   - Add explicit session segment creation (`ensureSessionSegment` / session-scoped segment ID) in `vault-worker.ts` so renaming a live segment in Overview or crossing 120 frames does not fracture or orphan the session.
3. Populate safe baseline metadata during authorized capture without adding host permissions:
   - Read sanitized `tab.title` (control characters stripped, omitted if `PolicyEngine` flags a sensitive URL) when `activeTab` or `tabCapture` is already held.
   - Read actual `devicePixelRatio` and `browser.tabs.getZoom(tabId)` for `dpr` and `zoomFactor` in `packages/storage/src/vault.ts`.

**Done when.**
- Two manual saves of an unchanged page across separate popup opens return `'duplicate'` via 64-bit `dHash` (`distance <= 4`) and write only one WebP file.
- Renaming a live bounded tab session in Overview keeps appending new frames into that same segment.
- Saved frames store real `dpr`, `zoomFactor`, and sanitized page titles, and Overview cards render those titles alongside origins.
- Gate 4 image bridge checks (`scripts/image-gate/`) and `apps/extension/tests/` pass on the unified capture path.

---

### T-30 · Wire `SegmentClusterer`, `TopicOrganizer`, hover sprites, and idle compaction (T-06 / T-09 core)

**Scope.** `packages/core/src/chaptering.ts`, `packages/media/src/compaction.ts`, `packages/storage/src/compaction-vault.ts`, `apps/extension/entrypoints/rewind/`.

**Requirements.**
1. Replace `cluster()` in `apps/extension/entrypoints/rewind/model.ts` with `SegmentClusterer` and `TopicOrganizer` from `packages/core/src/chaptering.ts`:
   - Map persisted `Frame`, `Segment`, and `HistoryMoment` rows into `Visit[]` inputs while keeping segment edits, pins, and `openerTabId` lineage intact.
   - Drive Overview's **Organized** mode from `TopicOrganizer` (`Coding & Docs`, `Research`, `Design`, `Shopping`, `Comms`, `Media`) and render short Comms/Media detours collapsed inside parent blocks instead of standalone cards.
   - Add **Copy Standup Markdown** in Overview, grouped by topic lane/time with labels and durations and excluding private paths.
2. Replace raw per-frame `pointermove` decoding in `Overview.svelte` with:
   - A bounded 28-entry `ImageBitmap` LRU cache that calls `.close()` on eviction and unmount.
   - Sprite-strip rendering via `inspectReel()` (`compaction-vault.ts`), slicing the single cached 16-tile WebP strip (`320x200` per tile) for hover scrubbing whenever a segment is compacted.
3. Wire idle compaction (`compactMoments` + `publishReel`) in a background/Overview idle worker queue for closed uncompacted segments with `>= 12` frames, pausing immediately via `AbortController` on user deletion, pruning, or navigation. Keep raw WebP frames intact until `T-35` safe redaction ships.

**Done when.**
- Scrubbing a compacted segment in Overview performs 0 per-frame OPFS reads after the sprite strip loads, and live cached `ImageBitmap` count stays `<= 28`.
- `Overview.svelte` uses `SegmentClusterer` and `TopicOrganizer`, collapses detours inside parent segments, and exports accurate Standup Markdown.
- Idle compaction writes valid `compactions/` media and `<= 80 KiB` sprite strips verified by `inspectReel()`.

---

### T-30B · Repair `T-28`/`T-29`/`T-30` runtime and CI regressions before Phase 3

**Scope.** `apps/extension/entrypoints/image-offscreen/main.ts`, `apps/extension/entrypoints/background.ts`, `apps/extension/entrypoints/popup/manual-capture.ts`, `apps/extension/media/protocol.ts`, `apps/extension/media/foreground-offscreen.ts`, `apps/extension/entrypoints/rewind/compaction-queue.ts`, `apps/extension/entrypoints/rewind/data.ts`, `apps/extension/entrypoints/rewind/Overview.svelte`, `apps/extension/entrypoints/rewind/shard-sync.ts`, `packages/storage/src/search-sync.ts`, `scripts/storage-gate/test.mjs`, `scripts/compaction-gate/browser.mjs`, `scripts/image-gate/chromium-extension.mjs`.

**Why this gate blocks Phase 3.** On `c719868`, 6 CI workflows fail and manual saving, bounded `tabCapture`, and idle compaction all fail in real browsers. Do not start `T-31` until every broken flow here passes in CI and in a loaded browser.

**Requirements.**
1. **Fix Chromium manual save IPC (`T-29` regression).**
   - `browser.runtime.sendMessage` in Chromium JSON-serializes `ArrayBuffer` into `{}`. Update `image-offscreen/main.ts`, `background.ts`, `manual-capture.ts`, and `protocol.ts` so `offscreen-image` / `manual-image` either transfers encoded WebP bytes as base64 strings across `runtime.sendMessage` (decoded back to `ArrayBuffer` at the receiver) or writes the WebP directly inside the worker/offscreen path; keep Firefox worker `ArrayBuffer` transfer intact or unified.
   - Verify clicking **Save current tab** in a real unpacked Chrome/Edge popup actually saves the WebP frame, shows the preview canvas, and deduplicates across popup reopens.
2. **Fix bounded `tabCapture` message schema (`T-29` regression).**
   - Update `isExactRecord` in `apps/extension/media/foreground-offscreen.ts:125` to accept optional `['streamId', 'origin', 'expiresAt', 'segmentId', 'zoomFactor', 'title']` (matching `foreground-background.ts:176`).
3. **Fix Gate 4 Playwright strict-mode locator (`T-29` regression).**
   - Give the primary save button and `Save anyway` button explicit classes/selectors or update `scripts/image-gate/chromium-extension.mjs:90` so `.manual-save button` does not fail strict mode when `Save anyway` is hidden in the DOM.
4. **Fix Gate 3 & Gate 7 dynamic module servers (`T-28` regression).**
   - Serve `search-sync.ts` in `scripts/storage-gate/test.mjs` and `scripts/compaction-gate/browser.mjs` (and verify any other imports added by `packages/storage/src/index.ts`).
5. **Fix idle compaction and sprite strip loading (`T-30` regression).**
   - Route `publishReel()` in `apps/extension/entrypoints/rewind/compaction-queue.ts` through a Dedicated Worker (`packages/storage/src/compaction-vault-worker.ts`) instead of calling `createSyncAccessHandle()` on the `Overview` window thread.
   - Fix `loadCompactionStrip()` in `apps/extension/entrypoints/rewind/data.ts` to open `await dir.getDirectoryHandle('compactions')` before calling `getFileHandle(row.sprite.id)`.
6. **Clean up minor `T-28` defects and repo state.**
   - Remove unused `readRequest` import in `packages/storage/src/search-sync.ts:3` (0 `oxlint` warnings).
   - Update `jumpToResult()` in `Overview.svelte` so clicking a search hit selects the exact matching `step` (`block.moments.findIndex(m => m.frame === row.id)`) rather than `0`.
   - Fix `shard-sync.ts` line 52 (`edits[key]?.title || block.captured || ...`) so clearing a label falls back to captured title / hostname instead of `""`.
   - Clean up or revert uncommitted edits in `tests/artifacts/smoke/windows-smoke-draft.md`.

**Done when.**
- `pnpm check:all` passes with 0 `oxlint` warnings/errors and 0 `svelte-check` errors/warnings.
- All GitHub Actions workflows on `main` (`Gate 2`, `Gate 3 Browser Storage`, `Gate 3 Browser Compaction`, `Gate 4 Image Bridge`, `Gate 7 Privacy and Soak`, `Gate 8 Supply Chain`, `Gate Optional Tab Capture`, `Playwright Native Capture`, `Windows Native History Consent`, `Windows Native Save As`) pass on the exact commit SHA.
- Loading unpacked `chrome-mv3` and `edge-mv3` and temporary `firefox-mv3` lets a human click **Save current tab**, save, trigger duplicate + **Save anyway**, start/stop a bounded `tabCapture` session, and trigger idle compaction + sprite scrubbing with zero console errors.

---

## Phase 3. Opt-in Rewind continuous auto-capture

### T-31 · Two-tier permission model and consent controls for continuous auto-capture

**Scope.** `apps/extension/wxt.config.ts`, `apps/extension/entrypoints/welcome/`, `apps/extension/entrypoints/overview/rewind`, `scripts/check-build.mjs`, `docs/foreground-auto-capture.md`.

**Context.** `activeTab` and `tabCapture` cannot survive tab switches, navigations, or restarts without a fresh toolbar click. Continuous multi-tab capture requires explicit runtime-granted host permissions on top of the zero-host-permission manual baseline.

**Requirements.**
1. Split capture configuration in `earlier-privacy-v1` into two explicit modes (default stays Tier 1 manual-only with zero host permissions at install):
   - **Tier 1 (Default).** Manual Save (`activeTab`) plus Chromium single-tab bounded session (`tabCapture`).
   - **Tier 2 (Opt-in Rewind Auto-Capture).** Declare `optional_host_permissions: ['http://*/*', 'https://*/*']`, plus optional/required `alarms` and `idle` in `wxt.config.ts` across Chrome, Edge, and Firefox.
2. Update `scripts/check-build.mjs` to keep mandatory `host_permissions` banned while allowing `optional_host_permissions` strictly behind an explicit runtime permission request.
3. Build an **Auto-Capture Consent & Guardrails** panel in Welcome/Settings disclosing:
   - Sampling cadence, active-only behavior, and idle/lock pause.
   - Locked exclusions (incognito, browser stores, sensitive auth/checkout/2FA/password/banking rules in `PolicyEngine`, plus user blocklist).
   - An optional **Allowlist-only** toggle (`PolicyOptions.allowlistOnly` in `packages/core/src/policy.ts`) so users can restrict auto-capture to specific work domains.
   - One-click Pause (`15m`, `1h`, `today`, `off`), permission revocation instructions, and instant wipe controls.
4. Listen to `browser.permissions.onRemoved`; if host permissions are revoked outside the UI, disable Tier 2 immediately, clear alarms, and reset the badge.

**Done when.**
- Fresh install holds zero host permissions and captures zero frames.
- Enabling Tier 2 requires a trusted user gesture on `browser.permissions.request`, persists explicit mode state, and immediately disables capture if permissions are revoked in browser settings.
- `pnpm check:all` passes across Chrome, Edge, and Firefox with strict CSP (`connect-src 'none'`).

---

### T-32 · Continuous background auto-capture coordinator (multi-tab, idle/pause-aware, dHash-deduped)

**Scope.** `apps/extension/entrypoints/background.ts`, `apps/extension/media/`, `packages/core/src/capture-coordinator.ts`, `packages/core/src/policy.ts`.

**Requirements.**
1. Implement the Tier 2 scheduler in `background.ts` (active only when Tier 2 is opted in and host permissions are verified):
   - Trigger sampling via `chrome.alarms` / active timer cadence (configurable `5s`, `10s`, or `30s`) plus event triggers on `tabs.onActivated`, `tabs.onUpdated` (`status === 'complete'` after a 900 ms settle delay), and `windows.onFocusChanged`.
   - Pause automatically via `browser.idle` (`onStateChanged` -> `'idle'` or `'locked'`) and whenever `pauseUntil > Date.now()`.
2. Run fail-closed `PolicyEngine` checks before and after `browser.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 85 })`:
   - Verify normal, focused, non-incognito window, completed active tab, no `pendingUrl`, and `shouldCapture() === true`.
   - Re-query active tab/window immediately after capture and run `PolicyEngine.verifyAfterCapture(before, after)`, discarding the JPEG buffer on any tab, focus, or URL change.
3. Route every captured frame through the unified `ImageProcessor` (`T-29`) with per-tab/per-URL `dHash` dedup (`distance <= 4` skipped) and persist via `VaultClient` (hosted in the Chromium offscreen document or Firefox worker so MV3 service worker constraints never break OPFS writes).
4. Record `openerTabId` and finalized `dwellMs` per tab/URL transition so `SegmentClusterer` builds accurate segments and detours.
5. Reflect live state on the toolbar badge (`REC`, `PAUSED`, `BLOCKED`, or clear) and expose 1-click Pause, Exclude Current Site, and Forget 15m in the popup.

**Done when.**
- Switching across 5 permitted tabs in Chrome, Edge, and Firefox with Tier 2 enabled records screenshots automatically on settle and periodic ticks, skips unchanged frames via `dHash`, stops when idle/locked/paused, and writes 0 frames on incognito windows, restricted URLs, or excluded hosts.
- Rapidly switching tabs mid-capture triggers `verifyAfterCapture` failure and discards the mismatched buffer with 0 corrupt URL/pixel commits.
- Packaged network verification (`scripts/network-gate/packaged.mjs`) observes 0 extension-attributable outbound HTTP(S) requests during active Tier 2 capture.

---

## Phase 4. Deep timeline, page context, maintenance, and polish

### T-33 · Opt-in scoped page context extraction and scroll/anchor jump-back (T-07 / T-16)

**Scope.** `apps/extension/entrypoints/`, `packages/core/src/policy.ts`, `packages/storage/src/vault.ts`, `apps/extension/entrypoints/rewind/`.

**Requirements.**
1. Add a separate opt-in setting ("Index visible page text & scroll position", default `false`), independent of screenshot saving.
2. When opted in and capturing an eligible page, inject a `< 4 KiB` helper via `browser.scripting.executeScript` (only after `PolicyEngine` passes, minimum 4s per-tab cooldown):
   - Extract cleaned `document.title`, top `H1–H3` headings, bounded `600–1200` characters of currently visible viewport text, normalized scroll percentage (`scrollY / maxScrollY`), and safe heading anchor if applicable.
   - Exclude `<input>`, `<textarea>`, `[contenteditable]`, `<form>` fields, password/credit-card fields, cross-origin iframes, `<nav>`, `<footer>`, `<script>`, and `<style>`.
3. Strip tracking query params (`utm_*`, `fbclid`, `gclid`, etc.) and store canonical URL (when user enables full URL storage vs origin-only mode) after `PolicyEngine` checks.
4. Implement **Jump back to moment** in `Overview.svelte`:
   - Open the safe URL (`safeOrigin` or sanitized canonical URL, never with embedded credentials or secret tokens), restore scroll ratio via one-shot `scripting.executeScript` (or `#:~:text=` fragment when separately opted in), targeting `±5%` accuracy on scrollable pages.

**Done when.**
- With the text toggle off, zero scripts execute on web pages and `visibleText`/`headings` remain empty.
- With the text toggle on, captured pages index `H1–H3` headings and visible viewport text into `search_shards`, skip form/password/login/checkout inputs, and searching an in-viewport phrase finds the exact frame with a snippet.
- Clicking "Jump back to moment" opens the page and scrolls within `±5%` of the captured viewport position.

---

### T-34 · Continuous day scrubber, Theater mode, and full-day Rewind UI (T-09)

**Scope.** `apps/extension/entrypoints/rewind/Overview.svelte`, `apps/extension/entrypoints/rewind/model.ts`, `packages/ui/src/`.

**Requirements.**
1. Build a continuous **Day Scrubber & Timeline Ribbon** spanning 00:00 to 24:00:
   - Render proportional block widths, idle gaps, and color-coded `TopicOrganizer` buckets.
   - Support dragging across the entire day's timeline to scrub smoothly across segments without leaving the viewer.
2. Add **Full-Day Theater Playback**:
   - Play sequentially through every moment of the selected day (or a filtered search/lane subset) at `1x / 2x / 4x / 8x / 16x`, skipping idle gaps with an explicit gap banner (for example, `Idle 14m`).
   - Show captured title, sanitized URL/origin, bucket badge, timestamp, text snippet, and **Jump back** button inside the Theater bar.
3. Expose `SegmentEditor` controls (`hideDomainFromOverview`, rename, pin, split at moment, merge adjacent) consistently in Overview, persisting hidden-domain filters without deleting stored captures.
4. Ensure responsive layout for both full-tab Overview and narrow Chromium `sidePanel` widths.

**Done when.**
- A user can scrub continuously across an entire multi-hour day, play through all segments in Theater mode with idle-gap indicators, hide a noisy domain non-destructively, and inspect full context + jump-back links for every moment.
- Keyboard controls (`ArrowLeft`/`ArrowRight`, `Space`, `Alt+/`, `Alt+P`, `Home`/`End`) and `prefers-reduced-motion: reduce` work across all views with no focus traps.

---

### T-35 · Automated 6-hour maintenance, background compaction, and safe per-frame redaction/repack

**Scope.** `packages/storage/src/vault-worker.ts`, `packages/storage/src/compaction-vault.ts`, `packages/media/src/compaction.ts`, `apps/extension/entrypoints/background.ts`, `apps/extension/entrypoints/rewind/`.

**Context.** `docs/t06-compaction.md` currently forbids reclaiming raw WebP frames after compaction because deleting or forgetting a single frame would leave its pixels inside the compacted VP9/AVC video reel.

**Requirements.**
1. Schedule background maintenance every 6 hours (`RETENTION_INTERVAL_MS`) using `chrome.alarms` plus idle check so repair and orphan cleanup run without opening Overview; gate automatic age/size pruning behind an explicit user setting (`autoPrune`).
2. Implement **Safe Redaction & Repack** in `vault-worker.ts` and `compaction-vault.ts` whenever `deleteFrames`, `forgetRecent`, or `wipeDomain` touches a compacted segment:
   - If raw WebP sources exist, invalidate the old compaction, delete the target frames, and re-compact remaining frames if `>= 12` remain.
   - If raw WebP sources were already reclaimed, decode remaining kept timestamps via Mediabunny `VideoSampleSink`, re-encode a clean reel and updated 16-tile sprite strip excluding the forgotten frame(s), verify SHA-256 and dHash, swap atomically under the `DIRECTORY` Web Lock, and unlink the old reel/strip.
3. Gate raw-frame reclamation behind an explicit toggle ("Compact closed segments and reclaim raw screenshots") after safe redaction/repack passes verification.
4. Add a **Storage Health & Diagnostics** drawer in Overview showing `navigator.storage.estimate()`, `persisted()` status + Request Persistence button, raw vs compacted counts, last maintenance time, and manual Verify & Repair trigger.

**Done when.**
- Deleting or forgetting (`forgetRecent`, `deleteFrames`, `wipeDomain`) a frame inside a compacted, raw-reclaimed segment leaves 0 pixels of that frame in the updated reel or sprite strip (verified by decoding every kept sample in browser tests).
- Crash-recovery (`scripts/compaction-gate/crash-fixture.mjs`) and 500-frame soak (`scripts/compaction-gate/soak.mjs`) pass with zero orphaned files or leaked references.

---

### T-36 · Popup Svelte 5 refactor, Tab Restore/Parachute (T-10), Optional Local AI (T-18), and Accessibility (T-17)

**Scope.** `apps/extension/entrypoints/popup/`, `packages/core/`, `apps/extension/entrypoints/rewind/`, `apps/extension/public/_locales/`.

**Requirements.**
1. **Popup Svelte 5 rewrite.** Replace imperative `document.createElement` builders in `main.ts`, `manual-capture.ts`, `foreground-session.ts`, and `recovery.ts` with Svelte 5 components inside `Popup.svelte`, preserving `< 25 KiB` gzipped output and `check-extension-sinks.mjs` compliance.
2. **Real Tab Restore / Parachute (`T-10`).** Add confirmed multi-tab window restore on the Recovery shelf (`browser.windows.create`, confirmation above 12 tabs, URL deduplication, pinned-tab preservation on user-confirmed sweep with verified recovery write before closing any tab), unified with OneTab / Session Buddy / Toby imports.
3. **Optional Local Summarization (`T-18`).**
   - Keep deterministic local titles offline by default.
   - Feature-detect Chrome's on-device `Summarizer` API (or an explicitly consented local Ollama endpoint after a separate CSP and trust-boundary review) to populate `Segment.aiSummary` from **titles, headings, and text snippets only** (never raw screenshot pixels).
   - Finalize or close `origin/feat/t18-companion-event-contract` for `source: 'desktop'` events.
4. **Localization & Accessibility (`T-17`).** Move hardcoded UI strings in Popup, Welcome, and Overview into `_locales/en/messages.json` keys (with `apps/demo-site` English fallback), validate pseudo-localized RTL/long-string layouts, and pass `axe-core` with 0 critical/serious violations across Welcome, Popup, Overview, and Demo.

**Done when.**
- Popup renders purely with Svelte 5 components under 25 KiB gzipped.
- Recovery restore opens a deduplicated window after confirmation, and sweep persists and verifies the recovery snapshot before closing any tab.
- Optional summarization writes `Segment.aiSummary` from text metadata while preserving `connect-src 'none'` when off.
- `axe-core` reports 0 critical/serious issues across light, dark, and pseudo-localized views on Chrome, Edge, and Firefox.

---

## Phase 5. Full end-to-end verification runbook

### T-37 · Foolproof step-by-step end-to-end verification of every flow (Chrome, Edge, Firefox)

**Scope.** Whole workspace (`apps/extension`, `apps/demo-site`, `packages/*`, `scripts/*`), verified both in automated CI gates and by manually loading and clicking through every flow on physical Chrome, Edge, and Firefox.

**Why this ticket exists.** Earlier tickets passed unit tests while breaking real browser capture (`T-29`), bounded `tabCapture` (`T-29`), idle compaction (`T-30`), and CI storage gates (`T-28`). This ticket is a literal, zero-assumption checklist: follow every single step in order, record the exact SHA, browser version, and PASS/FAIL for every row, and fix any failure before closing.

**Step 0. Clean build, static checks, and reproducible artifacts**
1. Start from a clean `main` checkout (`git status` must be clean):
   - Run `pnpm install --frozen-lockfile`.
   - Run `pnpm check:all` and confirm 0 `oxlint` warnings/errors, 0 `svelte-check` errors/warnings, all core/extension unit tests passing, Chrome/Edge/Firefox/Demo builds succeeding, `check-build.mjs` passing, and Firefox ZIP + sources ZIP built.
   - Run `pnpm release:packages -- --compare --expected-sha $(git rev-parse HEAD)` and confirm identical build-tree and manifest SHA-256 hashes across two clean `git archive` exports.
   - Confirm every GitHub Actions workflow on that exact `HEAD` SHA is green (`gh run list --commit $(git rev-parse HEAD)`).

**Step 1. Build and load the extension into real browsers (no Playwright mocks)**
1. Start the local synthetic test fixture server (do not browse real private accounts during acceptance):
   - Run `node scripts/smoke/windows-fixture-server.mjs` (or use `scripts/smoke/run-windows-smoke.ps1 -ExpectedSha <HEAD>`) and note the loopback `http://127.0.0.1:<port>/` URL.
2. **Google Chrome (clean profile):**
   - Open `chrome://extensions`.
   - Turn **Developer mode** ON (top-right toggle).
   - Click **Load unpacked** and select `apps/extension/.output/chrome-mv3`.
   - Confirm zero install errors, inspect the **Service worker** link for zero console errors, open the toolbar puzzle-piece menu, and **Pin** Earlier to the toolbar.
3. **Microsoft Edge (clean profile):**
   - Open `edge://extensions`.
   - Turn **Developer mode** ON (left sidebar toggle).
   - Click **Load unpacked** and select `apps/extension/.output/edge-mv3`.
   - Confirm zero install errors, inspect the service worker for zero console errors, and **Pin** Earlier to the toolbar.
4. **Mozilla Firefox (clean profile):**
   - Open `about:debugging#/runtime/this-firefox`.
   - Click **Load Temporary Add-on...** and select `apps/extension/.output/firefox-mv3/manifest.json`.
   - Confirm extension ID `earlier@shivammahajan.com`, open **Inspect** for zero console errors, and pin Earlier to the toolbar.

**Step 2. Onboarding, sample timeline, exclusions, and optional History**
Run in each of Chrome, Edge, and Firefox:
1. Confirm `welcome.html` opens once on fresh install and **zero** frames or permissions are captured before completing setup.
2. Step 1 (Preview): Scrub the 12-frame sample strip with mouse AND with keyboard (`Tab` to slider + `ArrowLeft`/`ArrowRight`). Confirm frame indicator updates 1..12.
3. Step 2 (History): Click **Allow history and preview** -> **Deny** on the native browser prompt first; verify the UI reports denial gracefully and stays usable. Then test **Allow** on synthetic fixture visits -> verify day counts appear -> skip or use import -> click **Next**.
4. Step 3 (Privacy): Add an exclusion (for example, `127.0.0.1` or `blocked.test`), test invalid input rejection, pick retention (`7`, `14`, or `30` days), click **Next**.
5. Step 4 (Launch): Click **Start Visual Timeline** -> confirm summary view loads, click **Open full overview** -> confirm Overview loads with zero errors.
6. History revocation check (where History was granted): Revoke History permission in browser extension settings (or delete synthetic visits in History) -> reopen Overview and confirm imported visits disappear immediately while saved screenshots remain intact.

**Step 3. Tier 1 Manual Save, cross-popup dHash deduplication, Save anyway, and Policy denial**
Run in each of Chrome, Edge, and Firefox:
1. Open the loopback fixture `/article` in a normal tab.
2. Click the Earlier toolbar icon -> verify status pill shows `Ready for manual saves` and the domain matches.
3. Click **Save current tab**:
   - Confirm status becomes `Screenshot saved in this browser.`, thumbnail preview renders inside the popup, and `Open in Overview` link appears.
   - Verify no second automatic screenshot is taken.
4. Without scrolling or changing the tab, click **Save current tab** again:
   - Confirm status becomes `Already saved. This view hasn’t changed.` and the **Save anyway** button appears.
5. Close the popup (`Esc` or click outside), reopen the popup from the toolbar without changing the tab, and click **Save current tab**:
   - Confirm persistent `browser.storage.session` dHash STILL reports duplicate (only 1 WebP saved so far).
6. Click **Save anyway**:
   - Confirm a second frame saves (`2 moments` in Overview).
7. Scroll down >40% on `/article`, reopen popup, click **Save current tab** -> confirm new distinct frame saves (`3 moments`).
8. Test policy blocks (each must refuse and write 0 frames):
   - Navigate to fixture `/login` and `/checkout`: confirm status shows `Protected page (cannot save)` and clicking Save writes 0 frames.
   - Open an Incognito / InPrivate / Private window: confirm extension does not capture (`incognito: not_allowed`).
   - Open `chrome://settings` / `edge://settings` / `about:config`: confirm popup shows `No eligible web tab` and writes 0 frames.
   - Navigate to the domain excluded in Step 2 (or click **Exclude this site** in popup): confirm status shows `Excluded site` and writes 0 frames.

**Step 4. Bounded Tab Capture (`tabCapture`, Chrome & Edge only)**
1. Open an allowed fixture tab -> open Earlier popup -> under **Bounded tab session**, click **Allow tab capture** -> accept the native prompt.
2. Open the fixture page in a **fresh tab** (to mint a new per-tab grant), open Earlier popup, and click **Start 10-minute tab session**.
3. Verify:
   - Toolbar badge changes to `REC`, popup shows `Recording this tab · X / 30 frames · MM:SS left`, and new scrolled frames save automatically at `>= 5s` intervals while static views skip via dHash.
   - Open Overview in another window/tab **Wait—first test live rename without blurring**: verify renaming a running segment later in Overview does not split or orphan frames into a new segment (`T-29` session-owned segment).
   - Switch tabs or navigate within the tab -> confirm recording stops immediately and revokes/clears `REC` badge.
   - Start a fresh session, close/restart the browser -> confirm recording does **not** auto-resume on restart.
   - Verify Firefox never shows `tabCapture` UI (`manifest.json` omits it).

**Step 5. Tier 2 Opt-in Continuous Rewind Auto-Capture (Chrome, Edge, Firefox)**
1. Open **Auto-Capture Consent & Guardrails** (Welcome/Settings), leave it OFF first and confirm zero background captures happen across tab switches.
2. Enable Tier 2 via trusted user click and accept the browser's `optional_host_permissions` prompt.
3. Test **Allowlist-only** mode: add one test domain to allowlist, browse a second allowed domain -> confirm only the allowlisted domain captures; switch back to standard blocklist mode.
4. Browse across 5 allowed tabs/pages for 60+ seconds (scrolling and pausing):
   - Confirm automatic captures appear on settle (`~900ms`) and periodic cadence, static views deduplicate via dHash, and toolbar badge reflects active/paused/blocked state accurately.
   - Visit `/login`, `/checkout`, an excluded domain, and an Incognito/Private window -> confirm **0 frames** saved for all of them.
   - Test **Idle / Lock pause** (wait for `idle` threshold or lock screen) -> confirm capture stops while idle/locked and resumes only when active.
   - Test popup **Pause 15 min / Pause 1 hour / Pause today / Resume** -> confirm capture stops immediately on pause and resumes on click.
   - Revoke site access permission in `chrome://extensions` / `edge://extensions` / `about:addons` -> confirm Tier 2 immediately turns OFF, clears alarms, and clears badge.

**Step 6. Opt-in Scoped Page Context Extraction and Jump-Back**
1. Keep "Index visible page text & scroll position" OFF -> capture a page -> inspect IndexedDB (`earlier-vault-v1` / `search_shards`) and confirm `visibleText` and `headings` are empty.
2. Turn the toggle ON -> open a long scrollable article fixture containing `<input value="SECRET_FORM_VALUE">`, `<input type="password">`, `<h2>Target Section</h2>`, and unique mid-page body text -> scroll to ~55% -> trigger Save / auto-capture.
3. Verify:
   - Search in Overview for the unique mid-page body phrase -> confirm frame matches with highlighted snippet.
   - Search for `SECRET_FORM_VALUE` -> confirm **0 results** (form/input/password fields excluded).
   - Click **Jump back to moment** -> confirm the target page opens in a tab and scrolls within `±5%` of the ~55% captured scroll offset.

**Step 7. Overview Timeline, Cross-Day Search, Topic Lanes, Theater & Edits**
1. Verify Overview shows captured page titles (not bare hostnames) and real `dpr` / `zoomFactor` in IDB.
2. Test **Cross-Day Search** (seed or capture across 2+ days/months):
   - Search by page title, custom label, domain (`domain:127.0.0.1`), date bounds (`after:YYYY-MM-DD before:YYYY-MM-DD`), `pinned:true`, and `bucket:"Coding & Docs"`.
   - Click a result from another day -> confirm Overview switches to that day AND selects the exact matching `step` moment.
3. Switch **Timeline** <-> **Organized**:
   - Verify 6 `TopicOrganizer` buckets (`Coding & Docs`, `Research`, `Design`, `Shopping`, `Comms`, `Media`), short Comms/Media detours collapsed inside parent blocks, and **Copy Standup Markdown** copies clean Markdown with labels, time ranges, durations, detours, and bare origins (no private query/path leaks).
4. Test **Continuous Day Scrubber & Theater**:
   - Drag across the full 24h Day Ribbon -> verify smooth scrubbing across segments.
   - Play **Full-Day Theater** at `2x / 4x / 8x / 16x` -> verify sequential playback across segments with idle-gap banners, context bar, and Jump-back link.
   - Test keyboard shortcuts (`ArrowLeft`, `ArrowRight`, `Space`, `Alt+/`, `Alt+P`, `Home`, `End`) and `prefers-reduced-motion: reduce`.
5. Test **Rename, Pin, Split at selected moment, Merge with next, Hide Domain**:
   - Reload Overview and verify all edits, pins, splits/merges, and hidden domains persist AND immediately reflect in cross-day search (`pinned:true`, renamed label).

**Step 8. Idle Compaction, Hover Sprites, Safe Redaction, Backup & WebM Export**
1. Create or wait for a closed `>= 12`-frame segment in Overview -> confirm idle compaction runs in a worker without freezing UI and creates valid entries in OPFS `earlier-vault-v1/compactions/`.
2. Hover scrub across that compacted segment in Overview DevTools:
   - Confirm sprite strip slices cleanly from `compactions/` with zero per-frame OPFS reads on `pointermove` and live `ImageBitmap` count `<= 28`.
3. **Safe Redaction / Repack test** (with raw-reclamation enabled if `T-35` is active):
   - Delete 1 middle frame (`Delete selected screenshot`), run **Forget 15m**, and run **Wipe domain** on compacted segments.
   - Verify the deleted frame is gone from Overview, gone from cross-day search, and zero pixels of the deleted frame remain in the repacked reel/sprite.
4. **WebM Export**: click **Export segment reel (.webm)** -> save file -> play the `.webm` in a browser tab or media player -> confirm all frames play smoothly and original screenshots in Overview remain untouched.
5. **Metadata Backup + Windows Save As Hold**:
   - Enable browser "Ask where to save each file before downloading" -> click **Export metadata backup** -> hold the native Save As dialog open for **> 2 seconds** -> save `earlier-metadata-v1.json`.
   - Open the JSON -> verify exclusions, labels, and pins are present with **0 screenshots and 0 history**.
   - Re-import into a profile (or after clearing a label/pin) -> verify matching labels/pins restore, `pinned:true` search immediately finds restored pins, and unmatched IDs are reported without fabricating captures.

**Step 9. Popup Recovery, Tab Restore, Local AI, Maintenance, Demo Site, & Automated Gates**
1. **Popup Recovery & Tab Restore / Parachute**:
   - Import sample **OneTab text**, **Session Buddy JSON/CSV**, and **Toby JSON** files -> confirm preview counts, malformed-entry rejection, and origin-only storage.
   - Click **Show active site screenshots** in popup -> scrub slider.
   - Test confirmed **Restore saved sites in a new window** (including `> 12` tab confirmation) and user-confirmed **Sweep** (confirming recovery record persists before tabs close and pinned tabs are preserved).
   - Test **Forget 15m** across a real local-midnight rollover boundary (`23:55` -> `00:05`) -> confirm search and Overview no longer return forgotten frames.
2. **Optional Local AI (`T-18`)**: if supported on the browser/device, opt in to on-device `Summarizer` -> verify `Segment.aiSummary` generates from text metadata only and never runs when disabled.
3. **Storage Health & 6h Maintenance**: open Storage Health drawer -> check `estimate()`/`persist()`, click **Verify & repair vault**, and run **Prune local screenshots** -> confirm unpinned old segments prune cleanly while pinned segments survive.
4. **Demo Site (`apps/demo-site`)**: serve `apps/demo-site/dist`, click through `index.html`, `privacy.html`, and `verify.html` -> confirm zero console errors, zero external HTTP(S) requests, and working interactive demo scrub/pin/search.
5. **Final Gate Sweep**: run `node scripts/network-gate/packaged.mjs` (zero extension-attributable outbound requests), `scripts/capture-gate/packaged-visual.mjs` (`axe-core` 0 serious/critical issues in light/dark), `scripts/compaction-gate/soak.mjs`, and `scripts/compaction-gate/crash-fixture.mjs`.

**Done when.**
- A completed verification report (committed under `docs/` or `tests/artifacts/smoke/` without personal browsing data) records the exact `HEAD` commit SHA, Node/pnpm versions, Chrome/Edge/Firefox installed versions, and explicit **`PASS`** on every step from **Step 0** through **Step 9** across Chrome, Edge, and Firefox, with zero open P0/P1 bugs and all CI workflows green on `HEAD`.
