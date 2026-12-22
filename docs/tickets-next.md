# Earlier next engineering tickets (T-26 to T-36)

Execution backlog from candidate `758d970` (`feat/t25-release-readiness`) to a Rewind-style local browser timeline with opt-in continuous auto-capture, scoped text indexing, cross-day search, idle compaction, and deep day-level review.

Write and execute one ticket at a time against `main`. No ticket is done until the user-facing extension path works end-to-end in real Chrome, Edge, and Firefox builds, not only inside standalone `scripts/` test harnesses.

## Baseline audit at `758d970`

- **Stranded `packages/` modules.**
  - `apps/extension/entrypoints/background.ts` handles `route: 'synthetic-image'` via `validSyntheticRequest` (`apps/extension/media/protocol.ts`), while real manual saving in `apps/extension/entrypoints/popup/manual-capture.ts` runs its own inline `OffscreenCanvas` encoder and an in-popup SHA-256 check (`lastSaved.digest`) that forgets on popup close.
  - `packages/core/src/chaptering.ts` implements `SegmentClusterer`, `TopicOrganizer`, and `SegmentEditor`, while `apps/extension/entrypoints/rewind/Overview.svelte` ignores all three and uses `cluster()` in `apps/extension/entrypoints/rewind/model.ts`.
  - `packages/storage/src/vault-worker.ts` writes `search_shards` and `search_deltas` on every write and purge, while `Overview.svelte` builds a single-day ephemeral `SearchIndex` in RAM and never reads `search_shards` (`searchMonth` in `packages/storage/src/search-storage.ts`). `saveEdit`, `setSegmentPin`, and `groupFrames` in `apps/extension/entrypoints/rewind/data.ts`, plus `importMetadata` in `apps/extension/entrypoints/rewind/backup.ts`, do not sync edits or pins into `search_shards`.
  - `compactMoments` (`packages/media/src/compaction.ts`) and `publishReel` / `inspectReel` (`packages/storage/src/compaction-vault.ts`) only run in `scripts/compaction-gate/`. Hover scrubbing in `Overview.svelte` reads and decodes full WebP files from OPFS on every `pointermove`.
- **Capture metadata and session limits.** Both `manual-capture.ts` and `apps/extension/media/foreground-offscreen.ts` persist `url: origin + '/'` with no title, headings, DPR, or zoom factor (`vault-worker.ts` defaults to `dpr: 1, zoomFactor: 1`). `foreground-offscreen.ts` also sets `manualBurst: true` to piggyback on `extendManualSegment()`, which stops extending at 120 frames or when a user renames the segment.
- **Browser permission boundary for auto-capture.** `apps/extension/wxt.config.ts` declares `activeTab` plus optional `tabCapture` (Chrome/Edge), and `scripts/check-build.mjs` forbids `host_permissions` and `optional_host_permissions`. `tabCapture` cannot follow tab switches, navigations, or browser restarts without a new popup click, so continuous multi-tab auto-capture requires explicit opt-in `optional_host_permissions` or a desktop companion.
- **Branch and release drift.** `758d970` is unmerged on `feat/t25-release-readiness`, `docs/t25-release-readiness.md` records package hashes for `1d9e5e6` instead of `758d970`, eight branches sit unmerged relative to `origin/main`, `wxt.config.ts` still declares unused `tabGroups`, `oxlint` reports 13 warnings, local Node is `v26.7.0` against `"node": ">=24 <25"` in `package.json`, and physical Windows smoke rows in `tests/artifacts/smoke/windows-smoke-draft.md` remain `NOT RUN`.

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
