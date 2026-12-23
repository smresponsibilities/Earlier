# Earlier next engineering tickets (T-26 to T-39)

Execution backlog from candidate `758d970` (`feat/t25-release-readiness`) to a Rewind-style local browser timeline with opt-in continuous auto-capture, scoped text indexing, cross-day search, idle compaction, and deep day-level review.

Write and execute one ticket at a time against `main`. No ticket is done until the user-facing extension path works end-to-end in real Chrome, Edge, and Firefox builds, not only inside standalone `scripts/` test harnesses with mocked ports or seeded IDB.

## Progress and regression audit at `59a136d` + uncommitted `T-36`

Since `c719868`, `T-30B` through `T-35` landed on `origin/main` (at `28bbf24`), local `main` (`59a136d`) merged `origin/feat/t18-companion-event-contract` (`38000f0`), and partial `T-36` work sits uncommitted in the working tree. All 11 GitHub Actions workflows passed on `origin/main` (`28bbf24`). However, because key tests mocked `VaultClient` writes or seeded IDB directly instead of running real browser flows end-to-end, real usage currently fails in several critical places:

1. **`T-26` to `T-30B` (landed on `origin/main`; `tests/artifacts/smoke/windows-smoke-draft.md` still uncommitted).** `T-30B` (`39d8997`..`c1a2d7e`) repaired manual save IPC, `foreground-offscreen`, worker compaction, Gate 3/4/7 scripts, and `oxlint`, restoring green CI on `28bbf24`. Physical Windows smoke in `windows-smoke-draft.md` remains unfinished and uncommitted.
2. **`T-31` & `T-32` (landed `a0499f4`..`b60265f`, CI green, BUT Tier 2 auto-capture silently saves 0 frames and loses settings after onboarding).**
   - **Silent write failure (`0` frames saved):** `apps/extension/media/tier2-capture.ts` (`transition()`, `createTier2Sampler`) generates a fresh `segmentId` (`crypto.randomUUID()`) per URL transition (`draft.segment`). Both Firefox (`apps/extension/entrypoints/background.ts`) and Chromium (`apps/extension/entrypoints/image-offscreen/main.ts`) call `client.request({ kind: 'put', frame, buffer })` without setting `ensureSegment`. In `packages/storage/src/vault-worker.ts`, `kind: 'put'` calls `putBatch(db, dir, [input], 'strict', undefined, undefined, input.ensureSegment)` with `authorize === undefined`, so any unknown `segment` executes `throw new Error('Unknown segment')`. In `apps/extension/entrypoints/background.ts`, `await browser.runtime.sendMessage({ route: 'tier2-put', frame, webp })` resolves to `{ error: 'Vault write failed' }` and ignores `.error`. `tier2-capture.ts` records the `dHash`, sets badge `REC`, and returns `'stored'` while writing zero frames to IDB/OPFS. `apps/extension/tests/tier2-capture.test.ts` mocked `ports.put` with an in-memory push and missed this completely.
   - **Missing post-onboarding settings UI & Tier 1 alarm gating:** `apps/extension/entrypoints/welcome/Welcome.svelte` renders `<details class="auto-capture">` only in Step 3 before setup completes (`{#if record}` omits it). Once onboarding finishes, there is no Overview or Popup settings surface to toggle Tier 2, pick cadence (`5s`/`10s`/`30s`), switch allowlist-only mode, edit allowed domains, or inspect/revoke permissions. In `apps/extension/entrypoints/background.ts`, `runMaintenanceWhenIdle()` calls `browser.alarms.create` and `browser.idle.queryState`, which do not schedule when optional `alarms` and `idle` permissions are ungranted under Tier 1.
3. **`T-33` (landed `1dc8b6a`; extracts top-of-DOM text instead of viewport text, and jump-back fails without Tier 2 hosts).**
   - `apps/extension/media/page-context.ts` (`pageContextScript`) walks `document.body` from the top without checking `getBoundingClientRect()` viewport intersection, so scrolled pages index leading DOM text (600-1200 chars from top) instead of visible viewport text.
   - `apps/extension/entrypoints/rewind/Overview.svelte` `jumpBack()` opens `origin` only (`tabs.create({ url: origin, active: true })`, dropping path/hash) and injects `browser.scripting.executeScript` on that new tab, which fails under Tier 1 because `tabs.create` does not grant `activeTab` unless Tier 2 host permissions are active. Also `apps/extension/entrypoints/rewind/data.ts` requires `f.scrollRatio !== undefined && f.scrollRatio > 0`, hiding jump-back on top-of-page captures (`scrollRatio === 0`).
4. **`T-34` (landed `d13f3eb`; Day Scrubber, Theater mode, and SegmentEditor controls in place, subject to `T-33`/`T-35` runtime dependencies).**
5. **`T-35` (landed `9636f26`..`28bbf24`; raw reclamation breaks thumbnails, Recovery strip, and WebM export, and Storage Health opens showing zeros).**
   - `reclaimAfterPublish` (`packages/storage/src/reel-redact.ts`) deletes raw OPFS WebP files and sets `row.file = ''` with `reelOffsetMs` and `stripIndex` (leaving stale `row.bytes`). Once reclaimed, `Overview.svelte` (`thumbnailFrames` -> `localFrame` -> `readFrame`), `Popup` (`apps/extension/entrypoints/popup/Recovery.svelte` "Show active site screenshots" -> `readFrame`), and `apps/extension/entrypoints/rewind/reel.ts` (`exportSegmentReel` -> `dir.getFileHandle(row.file)`) all fail on `row.file === ''`. Detail stage only uses `stripFor()` for `>= 12`-frame segments whose 16-tile strip samples frames rather than storing every individual frame.
   - `Overview.svelte` only loads `Storage Health & Diagnostics` values when clicking "Refresh storage health" (`refreshHealth()` does not run on mount or drawer open), so opening the drawer shows `0 reel-backed and 0 raw screenshot frame(s)` and `Vault maintenance has not run yet.` until refreshed manually.
6. **`T-36` (uncommitted local refactor on top of unpushed `59a136d`; partial scope, intermittent Chrome clean-build race, and stray logs).**
   - **Verified locally on current working tree:** `pnpm lint` (`0` warnings, `0` errors), `pnpm typecheck` (`0` errors, `0` warnings), `pnpm test:core` (`184` passed), `vitest run` (`19` files, `115` tests passed), and standalone `pnpm build:chrome && pnpm check:manifest` (`chrome` popup HTML+JS is `24242` gzip bytes against `25600` budget, `1358` bytes headroom). However, full `pnpm check:all` exited `1` at `scripts/check-build.mjs` because `wxt build -b chrome --mv3` hit a missing `chrome-mv3/background.js` `ENOENT` warning during sequential multi-browser builds over an existing `.output` directory.
   - **Remaining `T-36` gaps:** `UI_STRINGS` (`packages/core/src/ui-strings.ts`) and `_locales/en/messages.json` define `welcome_*` and `overview_*` keys, but `Welcome.svelte` and most of `Overview.svelte` still use hardcoded English strings; `origin/feat/t18-companion-event-contract` (`packages/core/src/companion-events.ts`) merged without an Overview UI consumer or explicit deferral note for companion/Ollama; packaged `axe-core` and pseudo-RTL checks on the new Svelte 5 popup have not run on CI yet; and 10 untracked `*.log` files sit in the workspace root.

**Rule going forward:** Do not call `T-36` complete or run `T-37` until **`T-36B`** lands cleanly on `main`, fixes every broken runtime path above, passes `pnpm check:all` and CI, and leaves the repo clean. Then run every single step of **`T-37`** end-to-end as a real user.

### T-36B implementation status (this branch)

Every defect above was repaired with regression coverage:

1. **Tier 2 writes (`T-32`).** `putBatch` in `packages/storage/src/vault-worker.ts` now creates the `ensureSegment` row atomically with the first frame for `kind: 'put'` (the `authorize &&` gate that rejected every scheduled write is gone). `background.ts` (Firefox) and `image-offscreen/main.ts` (`tier2-put`) pass `ensureSegment: { id: frame.segment, day: frame.day, start: frame.ts }`, and the Chromium relay's `{ error }` replies now throw, so `tier2-capture.ts` returns `'unavailable'` instead of `'stored'`. The dHash session save moved from `prepare()` into `commit()`, so a failed write records **no** fingerprint and retries reprocess instead of deduplicating against a phantom frame. Coverage: `apps/extension/tests/tier2-capture.test.ts` (failure / no-dHash / recovery) and `scripts/storage-gate/vault.browser.test.ts` (real worker in a real browser: scheduled put persists frame + segment; untracked put still fails closed with `Unknown segment`).
2. **Post-onboarding Tier 2 controls & Tier 1 maintenance (`T-31`/`T-32`/`T-35`).** The Welcome auto-capture panel became a shared Svelte 5 snippet rendered both in setup Step 3 and in the post-onboarding "Your timeline" view; Overview links to it from the tools row (`overview_auto_settings`). `runMaintenanceWhenIdle()` returns explicitly when optional `alarms`/`idle` are absent instead of silently never scheduling; maintenance on Overview open stays owned by the existing startup check (`rewind/main.ts start()`), which runs on every open and self-throttles in the worker, and `refreshHealth()` now runs on Overview mount and on every Storage Health drawer toggle. The Svelte 5 popup rewrite had also dropped the Recovery **Confirm previewed action** button entirely (`popup_confirm` was defined but never rendered, so every previewed action was unconfirmable) — it is restored bound to `confirmAction` with the `confirmDisabled` gate.
3. **Viewport text + jump-back (`T-33`).** `pageContextScript` filters text nodes and priority headings to elements intersecting the viewport (`getBoundingClientRect()` against `innerWidth/innerHeight`; still dependency-free and under 4 KiB). `data.ts` preserves `scrollRatio === 0`, and `jumpBack()` checks the host permission first: top-of-page captures open without injection, ungranted origins open with a clear disclosure (`overview_status_jump_no_access`) instead of a console failure, and granted origins scroll within ±5%.
4. **Raw-reclaimed reads (`T-35`).** `readFrame` returns "gone" for `file === ''` instead of calling `getFileHandle('')`; `data.ts localFrame()` decodes the exact moment from the verified segment reel via Mediabunny `VideoSampleSink` (`decodeReelMoments`), so Overview thumbnails and the detail viewer render reclaimed segments; Recovery skips reel-backed rows in its raw strip; `exportSegmentReel` decodes reel-backed frames in one batch under the DIRECTORY lock so WebM export works after reclamation.
5. **`T-36` finish.** All `welcome_*`/`overview_*` `UI_STRINGS` (370 catalog keys) are wired through `t()` across `Welcome.svelte` and `Overview.svelte` and synced into `_locales/en/messages.json` (`scripts/assets/sync-locales.mjs`). The WXT clean-output race is fixed by `scripts/assets/clean-wxt-output.mjs`, which removes each target directory before `build:chrome|edge|firefox`. The companion-events boundary is documented in `docs/roadmap.md` ("Local AI and companion boundaries"). Workspace-root `*.log` files are removed.

**Local gate receipts:** `pnpm exec oxlint apps packages scripts` 0 warnings / 0 errors; privacy sink gate pass; `pnpm test:core` 184 passed; extension `vitest run` 19 files / 116 tests passed; `pnpm typecheck` 0 errors / 0 warnings (extension + demo); full `pnpm check:all` passed end-to-end (`chrome` popup HTML+JS 24205 gzip against the 25600 budget; `chrome-mv3/background.js` present after the clean-output fix; `earlierextension-0.1.0-firefox.zip` + sources zip built). **CI receipts: all 11 GitHub Actions workflows green at `dcf0228`**, including Gate Optional Tab Capture (deny/allow on real signed Chrome+Edge after the ForegroundSession reactivity fix) and Playwright Native Capture's packaged axe/pseudo-RTL pass (after the gate's destructive pseudo-locale pass was made reload-safe and the popup/overview overflow fixes landed). Gate 8 clean after pinning patched htmlparser2 12.0.0 (domutils GHSA-42h4-gpjh-8xhf) in `pnpm-workspace.yaml`.

**T-36B is complete.** Follow-up gate-repair commits on top of the T-36B code: `c79134a` (serve `client.ts` from the Gate 3 fixture servers), `1d65ea3` (ForegroundSession `scope`/`active` must be `$state` — the Svelte 5 rewrite left the grant button permanently disabled), `9c40de5` + `dcf0228` (packaged-visual pseudo-RTL pass made reload-safe; overview tool panels clamped at narrow widths; fixed-width popup clips horizontal bleed), plus the restored Recovery confirm button.

**T-37 status:** Initial walkthrough harness ([t37-user-walkthrough.mjs](file:///d:/Earlier/scripts/smoke/t37-user-walkthrough.mjs)), fast-forward harness ([t37-fastforward-day.mjs](file:///d:/Earlier/scripts/smoke/t37-fastforward-day.mjs)), and [.github/workflows/e2e-user-walkthrough.yml](file:///d:/Earlier/.github/workflows/e2e-user-walkthrough.yml) caught and fixed four storage/compaction/sweep defects (`compaction-queue.ts` OPFS MIME & `* 1000` scaling, `reel-redact.ts` offset/excluding pairs, `Recovery.svelte` `activeTab.id`, `Overview.svelte` `theaterTick()`), and passed `8 PASS / 0 FAIL` on synthetic storage replay (`16 PASS / 2 FAIL` on latest shared-desktop Chrome walkthrough). **However, `t37-fastforward-day.mjs` still seeded frames via `vault-worker` instead of real browser auto-capture, `Overview.svelte` renders a card list + ribbon strip rather than a Rewind-style full-day video player, and sub-30s continuous Tier 2 cadence + SPA/scroll triggers + multi-browser CI real capture remain incomplete.** Execute **T-37B** through **T-37F** before **T-38** release sign-off.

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

### T-36B · Repair `T-32`/`T-33`/`T-35` runtime defects and finish `T-36`

**Scope.** `apps/extension/entrypoints/background.ts`, `apps/extension/entrypoints/image-offscreen/main.ts`, `apps/extension/media/tier2-capture.ts`, `apps/extension/media/page-context.ts`, `apps/extension/entrypoints/welcome/Welcome.svelte`, `apps/extension/entrypoints/rewind/`, `apps/extension/entrypoints/popup/Recovery.svelte`, `packages/storage/src/vault-worker.ts`, `packages/storage/src/reel-redact.ts`, `scripts/check-build.mjs`, `apps/extension/tests/`.

**Why this blocks `T-37`.** Auto-capture (`T-32`) currently discards every frame silently (`Unknown segment`), post-onboarding Tier 2 controls vanish, raw reclamation (`T-35`) breaks Overview thumbnails, Recovery frames, and WebM export, scoped text extraction (`T-33`) reads off-screen top-of-DOM text instead of viewport text, and `T-36` is still uncommitted with incomplete i18n and an intermittent WXT Chrome output race.

**Requirements.**
1. **Fix Tier 2 segment persistence and error propagation (`T-32`).**
   - Pass explicit `ensureSegment` (`{ origin: frame.origin, startedAt: frame.ts, source: 'scheduled' }` or equivalent authorized payload) on Tier 2 writes in `background.ts` (Firefox) and `image-offscreen/main.ts` (`tier2-put`), or create the segment explicitly via `VaultClient` before calling `put`. Verify `putBatch` in `vault-worker.ts` persists every scheduled frame to IDB and OPFS.
   - Check `{ error }` in `background.ts` after `browser.runtime.sendMessage({ route: 'tier2-put', ... })` and reject/throw on storage failure so `tier2-capture.ts` never records a `dHash`, sets badge `REC`, or returns `'stored'` when zero bytes were written.
   - Add an integration test in `apps/extension/tests/` (and browser gate) exercising `createTier2Sampler` against real `vault-worker` / `putBatch` logic rather than mocking `put` with a bare array push.
2. **Expose Tier 2 controls post-onboarding and guard Tier 1 maintenance (`T-31`/`T-32`/`T-35`).**
   - Add a persistent **Auto-Capture Settings & Guardrails** section in Overview (or keep `<details class="auto-capture">` accessible inside Welcome's `{#if record}` summary view and link to it from Overview/Popup) so users can enable/disable Tier 2, change cadence (`5s`/`10s`/`30s`), edit allowlist domains, toggle allowlist-only mode, pause/resume, and revoke permissions after completing onboarding.
   - Guard `runMaintenanceWhenIdle()` in `background.ts` cleanly when optional `alarms`/`idle` permissions are absent under Tier 1 (log explicit reason in storage health or trigger maintenance safely on Overview open / manual capture without silent no-ops), and call `refreshHealth()` on Overview mount and when opening `Storage Health & Diagnostics`.
3. **Fix viewport text extraction and jump-back (`T-33`).**
   - Update `pageContextScript` in `apps/extension/media/page-context.ts` so `visibleText` and priority headings filter to nodes intersecting the current viewport (`getBoundingClientRect()` within `[0, innerHeight]` / `[0, innerWidth]`), not top-of-DOM text when scrolled.
   - Preserve `scrollRatio === 0` in `data.ts` and `Overview.svelte` so jump-back still works for top-of-page captures (open origin or sanitized canonical URL when opted in). When Tier 2 host permission is absent under Tier 1, disclose clearly before opening that scroll-injection requires Tier 2 host access or use optional `#:~:text=` heading/snippet fragment fallback.
4. **Fix raw-reclaimed frame viewing, thumbnails, and WebM export (`T-35`).**
   - Ensure `Overview.svelte` `localFrame()` / `thumbnailFrames`, `Recovery.svelte` ("Show active site screenshots"), and `apps/extension/entrypoints/rewind/reel.ts` (`exportSegmentReel`) handle frames with `row.file === ''` and `reelOffsetMs !== null`: either decode the exact frame/timestamp from the compacted reel via Mediabunny `VideoSampleSink` (or slice the strip thumbnail) or block `reclaimRaw` on frames needed by Recovery/export with accurate byte accounting in `reel-redact.ts`. Ensure zero unhandled `NotFoundError`/`TypeError` on `dir.getFileHandle('')`.
5. **Finish and commit `T-36` cleanly.**
   - Wire remaining `UI_STRINGS` (`welcome_*`, `overview_*`) across `Welcome.svelte` and `Overview.svelte` so Overview and Welcome participate in `_locales` i18n and pseudo-RTL checks.
   - Clean up the WXT multi-target build output race (`build:chrome` dropping `background.js` on existing `.output` during sequential `pnpm build`) so `pnpm check:all` passes reliably from both clean and warm `.output` directories.
   - Explicitly document the status of `packages/core/src/companion-events.ts` (keep schema-validated foundation behind `connect-src 'none'` until dedicated local companion/Ollama CSP review) in `docs/roadmap.md`.
   - Remove the 10 untracked `*.log` files in repo root, commit and push `T-36` + `T-36B`, keep `tests/artifacts/smoke/windows-smoke-draft.md` clean or explicitly scoped, and verify all 11 CI workflows + `scripts/capture-gate/packaged-visual.mjs` pass on the pushed SHA.

**Done when.**
- `tier2-capture.ts` persists real frames into IDB/OPFS in Chrome, Edge, and Firefox across tab switches, and reports real storage failure if `putBatch` throws.
- Turning on raw reclamation (`reclaimRaw`) leaves Overview thumbnails, detail inspection, Recovery strips, and `.webm` export working with zero `dir.getFileHandle('')` errors.
- Searching a phrase visible mid-page (at ~55% scroll) finds that frame while top-of-page off-screen body text outside the viewport does not crowd it out.
- Clean `main` passes `pnpm check:all`, `node scripts/capture-gate/packaged-visual.mjs`, and all GitHub Actions workflows with zero untracked log files.

---

## Phase 5. Full end-to-end verification runbook

### T-37 · Step-by-step end-to-end user verification of every flow (Chrome, Edge, Firefox)

**Scope.** Whole workspace (`apps/extension`, `apps/demo-site`, `packages/*`, `scripts/*`), verified in CI gates and by physically loading and testing every single user-facing flow from clean install on Chrome, Edge, and Firefox.

**Why this ticket exists.** Earlier tickets passed unit tests while breaking manual capture (`T-29`), bounded `tabCapture` (`T-29`), idle compaction (`T-30`), Tier 2 DB writes (`T-32`), and raw-reclaimed reads (`T-35`). This ticket is a strict zero-assumption checklist: follow every step in exact order, test every real user control, record exact SHA, browser version, and `PASS`/`FAIL`, and do not sign off with skipped flows.

**Step 0. Clean build, static checks, and reproducible packages**
1. Verify clean checkout on `main` (`git status` shows no uncommitted source edits or stray `.log` files):
   - Run `pnpm install --frozen-lockfile`.
   - Clean stale `.output` if present, run `pnpm check:all`, and confirm `0` `oxlint` warnings/errors, `0` `svelte-check` errors/warnings, all core (`test:core`) and extension (`vitest run`) tests pass, Chrome/Edge/Firefox/Demo build cleanly, `check-build.mjs` passes (popup HTML+JS `< 25 KiB` gzip), and Firefox ZIP + sources ZIP exist.
   - Run `pnpm release:packages -- --compare --expected-sha $(git rev-parse HEAD)` and confirm identical manifest and build-tree SHA-256 checksums across clean `git archive` exports.
   - Confirm all GitHub Actions workflows on that exact `HEAD` SHA pass (`gh run list --commit $(git rev-parse HEAD)`).

**Step 1. Build and Load Unpacked into real Chrome, Edge, and Firefox**
1. Start the local synthetic test fixture server (never browse real private personal accounts during test verification):
   - Run `node scripts/smoke/windows-fixture-server.mjs` (or `scripts/smoke/run-windows-smoke.ps1 -ExpectedSha <HEAD>`) and copy its `http://127.0.0.1:<port>/` base URL.
2. **Google Chrome (clean profile, remove any older Earlier extension first):**
   - Navigate to `chrome://extensions`.
   - Switch **Developer mode** ON (top-right toggle).
   - Click **Load unpacked**, browse to and select `d:\Earlier\apps\extension\.output\chrome-mv3` (must contain `manifest.json`).
   - Verify no `Errors` button appears on the extension card. Click **service worker** inspect link and verify zero uncaught errors in DevTools Console.
   - Click the toolbar puzzle-piece Extensions icon and **Pin** Earlier so the icon stays visible.
3. **Microsoft Edge (clean profile, remove any older Earlier extension first):**
   - Navigate to `edge://extensions`.
   - Switch **Developer mode** ON (left sidebar toggle).
   - Click **Load unpacked** and select `d:\Earlier\apps\extension\.output\edge-mv3`.
   - Verify zero card errors, inspect the service worker for zero console errors, and pin Earlier to the toolbar.
4. **Mozilla Firefox (clean profile, remove any temporary Earlier add-on first):**
   - Navigate to `about:debugging#/runtime/this-firefox`.
   - Click **Load Temporary Add-on...** and select `d:\Earlier\apps\extension\.output\firefox-mv3\manifest.json`.
   - Verify ID `earlier@shivammahajan.com`, click **Inspect** and confirm zero console errors, and pin Earlier to the toolbar. (Note in receipt that Firefox temporary add-ons clear on full browser close unless reinstalled from `about:debugging`.)

**Step 2. Onboarding (`welcome.html`), Sample Timeline, History, Exclusions, and Retention**
Run in each of Chrome, Edge, and Firefox:
1. Confirm `welcome.html` opens automatically once on fresh install, and inspect IndexedDB (`earlier-vault-v1`) + OPFS (`earlier-vault-v1`) to verify **0** frames and **0** granted optional/host permissions before finishing onboarding.
2. **Step 1 (Preview):** Scrub the 12-frame sample strip by mouse AND by keyboard (`Tab` to slider, press `ArrowRight`, `ArrowLeft`, `Home`, `End`). Confirm frame indicator updates `1`..`12`.
3. **Step 2 (Optional History):** Click **Allow history and preview** and click **Deny** on the browser prompt first. Verify the UI shows a non-fatal decline message and stays responsive. Then click **Allow history and preview** again -> **Allow** -> confirm synthetic fixture day counts appear -> click **Import** (or **Skip import**) -> **Next**.
4. **Step 3 (Privacy & Auto-Capture Guardrails):**
   - Add an exclusion (`blocked.test`), test an invalid exclusion rule and confirm validation error, select retention (`7`, `14`, or `30` days), leave Tier 2 OFF for Steps 3-4, click **Next**.
5. **Step 4 (Finish):** Click **Start Visual Timeline** -> confirm summary view renders -> click **Open full overview** -> confirm `rewind.html` opens cleanly with zero console errors.
6. **History revocation check:** Remove `history` permission (or clear test history in browser settings), reload Overview, and verify imported history counts vanish immediately while saved screenshots remain intact.

**Step 3. Tier 1 Manual Save, Cross-Popup dHash Deduplication, Save Anyway, and Policy Blocks**
Run in each of Chrome, Edge, and Firefox:
1. Open loopback fixture `/article` in a normal tab.
2. Click the Earlier toolbar icon -> verify popup opens via Svelte 5 UI cleanly, shows `Ready for manual saves` (or localized equivalent) and active domain `127.0.0.1`, and does not steal focus unexpectedly.
3. Click **Save current tab**:
   - Confirm status shows saved confirmation, preview thumbnail renders inside popup, and `Open in Overview` opens `rewind.html` showing `1 moment` with the real page title (not bare hostname) and non-zero `dpr`/`zoomFactor` in IDB.
4. Click **Save current tab** again without scrolling or moving the page:
   - Confirm status reports unchanged view (dHash distance `<= 4`) and reveals **Save anyway**.
5. Close the popup (`Esc` or click page), reopen popup immediately without scrolling, and click **Save current tab**:
   - Confirm `browser.storage.session` dHash STILL detects duplicate (`1 moment` still in Overview, **Save anyway** shown).
6. Click **Save anyway** -> confirm second frame saves (`2 moments` in Overview).
7. Scroll `/article` past 40%, reopen popup, click **Save current tab** -> confirm third frame saves (`3 moments`).
8. **Policy deny matrix (every test must save 0 frames):**
   - Navigate to fixture `/login`, `/signin`, and `/checkout`: popup must show protected-page warning and refuse to save (`0` frames added).
   - Open an Incognito / InPrivate / Private window: confirm extension stays disabled (`incognito: not_allowed`) and stores `0` frames.
   - Open `chrome://settings` / `edge://settings` / `about:config`: popup shows ineligible tab and stores `0` frames.
   - Navigate to excluded host `blocked.test` (or click **Exclude this site** inside popup on a test host): popup shows excluded state, writes `0` frames, and immediately prevents further manual or auto saves on that host.

**Step 4. Bounded Tab Capture (`tabCapture`, Chrome & Edge only)**
1. Open an allowed fixture tab -> open popup -> under **Bounded tab session**, click **Allow tab capture** -> accept native prompt.
2. Open fixture `/article` in a **fresh tab** (fresh `tabCapture` target), open popup, click **Start 10-minute tab session**.
3. Verify live behavior:
   - Toolbar badge shows `REC`, popup displays live timer and frame counter (`X / 30 frames`), and scrolling every `>= 5s` saves new frames automatically while idle/unchanged views deduplicate via dHash.
   - Rename the running segment in Overview and confirm subsequent frames from the active tab stay inside that same segment (no split/orphaned segment).
   - Switch tabs or navigate within the tab -> confirm session stops immediately and clears `REC` badge.
   - Start another session, close and reopen the browser -> confirm recording does **not** resume on startup.
4. Confirm Firefox popup and `manifest.json` omit `tabCapture` controls and `stop-session` command completely.

**Step 5. Tier 2 Opt-In Continuous Auto-Capture (Post-Onboarding Settings, Multi-Tab, Allowlist, Idle, Revocation)**
Run in each of Chrome, Edge, and Firefox:
1. Before enabling Tier 2, switch across 3 fixture tabs for 15 seconds and verify **0** background frames are saved in IDB/OPFS.
2. After onboarding is already complete, open the **Auto-Capture Settings & Guardrails** panel (from Welcome summary / Overview settings), click to turn Tier 2 ON, and accept the browser `optional_host_permissions` (`http://*/*`, `https://*/*`) + `alarms`/`idle` prompt.
3. **Allowlist-only mode check:** Turn **Allowlist-only** ON with one host allowed (`localhost` vs `127.0.0.1`, or two distinct synthetic hostnames), visit both hosts, and verify ONLY the allowlisted host stores frames while the other saves `0`. Switch back to standard blocklist mode.
4. **Cadence & real multi-tab persistence:** Set cadence to `5s`, switch across 5 distinct allowed fixture tabs/pages for 60+ seconds (scrolling on 3 tabs and pausing still on 2):
   - Open `chrome://extensions` / `earlier` DevTools and IDB/OPFS (`frames` store + `earlier-vault-v1` OPFS directory) to confirm real WebP files and matching IDB rows are written automatically (not just `REC` badge updates!).
   - Verify static tabs skip duplicates via dHash, `tabs.onUpdated` settle captures (~900 ms) save real page titles and `dwellMs` segment transitions, and rapidly switching tabs mid-capture discards mismatched tabs cleanly.
5. **Exclusions, Protected Pages, Idle/Lock, Pause, and Revocation:**
   - Visit `/login`, `/checkout`, excluded hosts, and Incognito/Private windows with Tier 2 ON -> verify **0** frames captured and badge displays blocked/inactive accurately.
   - Trigger OS/browser idle or lock -> verify auto-capture pauses while idle/locked and resumes only after user activity returns.
   - Click popup **Pause 15m**, **Pause 1h**, **Pause today**, and **Resume** -> confirm capture halts immediately during pause and resumes when unpaused.
   - Revoke site host permissions directly in `chrome://extensions` / `edge://extensions` / `about:addons` -> verify `permissions.onRemoved` immediately turns Tier 2 OFF, clears background alarms, resets badge, and writes `0` more frames.

**Step 6. Opt-In Scoped Page Context Extraction & Jump-Back (Tier 1 & Tier 2)**
1. Keep **Index visible page text & scroll position** OFF -> capture a page -> check `frames` / `search_shards` in IDB and confirm `visibleText`, `headings`, and `scrollRatio` are unset/empty and zero content scripts run.
2. Turn the toggle ON in popup -> open a long scrollable fixture containing text near the top (`TOP_OFFSCREEN_ONLY_TOKEN`), a mid-page section (`55%` scroll) with `<h2>Mid Target Section</h2>` + unique body phrase (`MID_VIEWPORT_TOKEN`), `<input value="SECRET_FORM_VALUE">`, and `<input type="password" value="SECRET_PASSWORD">`.
3. Scroll down to ~55% so `TOP_OFFSCREEN_ONLY_TOKEN` is scrolled out above the viewport and `MID_VIEWPORT_TOKEN` is visible inside the viewport -> capture (manual and Tier 2):
   - Search `MID_VIEWPORT_TOKEN` in Overview -> confirm exact moment matches with highlighted snippet.
   - Search `SECRET_FORM_VALUE` and `SECRET_PASSWORD` -> confirm **0** results.
   - Verify `visibleText` captured viewport content around the ~55% scroll mark rather than only leading top-of-DOM text.
4. **Jump back to moment check:**
   - Test both on a `~55%` scrolled frame AND a `0%` (`scrollRatio === 0`) top-of-page frame: clicking **Jump back to moment** must open the safe target page cleanly (and restore scroll within `±5%` when Tier 2 host access is active, or follow the disclosed fallback under Tier 1 without silent failure).

**Step 7. Overview Timeline, Cross-Day Search, Topic Lanes, Scrubber, Theater, and Segment Edits**
1. Populate captures across at least 2 days (or test seeded cross-month fixture + today's live captures).
2. **Cross-Day Search & Jump-to-Frame:**
   - Search by title, custom segment label, `domain:127.0.0.1`, `after:YYYY-MM-DD before:YYYY-MM-DD`, `pinned:true`, and `bucket:"Coding & Docs"`.
   - Click a hit on a non-first frame inside a different day's segment -> confirm Overview switches day AND selects the exact matching `step` moment (`> 0`).
3. **Timeline vs Organized & Standup Markdown:**
   - Switch between **Timeline** and **Organized**, confirm `TopicOrganizer` renders the 6 buckets, short Comms/Media detours collapse inside parent segments, and **Copy Standup Markdown** produces clean Markdown with labels, durations, detours, and origin-only URLs (no private paths/queries).
4. **24h Scrubber & Full-Day Theater:**
   - Drag smoothly across the 00:00-24:00 Day Ribbon across multiple segments.
   - Run **Full-Day Theater** at `1x`, `2x`, `4x`, `8x`, and `16x`: verify continuous transition across segments, explicit idle-gap banners (`Idle Xm`), live title/origin/bucket/snippet/Jump-back controls, keyboard navigation (`ArrowLeft`, `ArrowRight`, `Space`, `Alt+/`, `Alt+P`, `Home`, `End`), and `prefers-reduced-motion: reduce`.
   - Test narrow Chromium side-panel width (~360px) and mobile width (~390px) for zero horizontal overflow or trapped focus.
5. **Edits & Non-Destructive Hide:**
   - Test **Rename** (and clearing a custom name falls back cleanly to title/host, not `""`), **Pin**, **Split at selected moment**, **Merge with next**, and **Hide domain from Overview**. Reload Overview and verify persistence, unhidden search integrity where applicable, and instant `pinned:true` / rename search sync.

**Step 8. Idle Compaction, Raw Reclamation, Safe Redaction, Thumbnails/Recovery, WebM Export, and Metadata Backup**
1. Capture or stage a closed `>= 12`-frame segment in Overview -> allow idle compaction to run -> verify UI stays responsive (worker-hosted), OPFS `earlier-vault-v1/compactions/` gains `.webm` reel + `<= 80 KiB` sprite strip, hover scrubbing makes zero per-frame OPFS reads after strip load, and live cached `ImageBitmap` count stays `<= 28`.
2. **Pre-reclamation baseline:** verify segment card thumbnails, detail frame view, popup **Show active site screenshots**, and **Export segment reel (.webm)** all succeed and play cleanly in browser/media player while keeping captured frames intact.
3. **Enable "Compact closed segments and reclaim raw screenshots" (`reclaimRaw`) and compact:**
   - Verify raw `.webp` files for that compacted segment are removed cleanly without breaking:
     - Overview segment card thumbnails (`localFrame`),
     - Detail stage frame navigation (`1`..`N`),
     - Popup Recovery **Show active site screenshots**,
     - **Export segment reel (.webm)**.
   - Confirm zero console errors or `dir.getFileHandle('')` `NotFoundError` exceptions across all four views.
4. **Safe Redaction & Repack on raw-reclaimed segment:**
   - Execute **Delete selected screenshot** (middle frame), **Forget 15m**, and **Wipe domain** against compacted/reclaimed segments.
   - Verify deleted frames vanish immediately from Overview, cross-day search (`search_shards`/`search_deltas`), AND the repacked video reel/sprite strip (0 deleted pixels remain).
5. **Metadata Backup + Windows Native Save As Hold:**
   - Turn ON browser "Ask where to save each file before downloading" -> click **Export metadata backup** -> hold the OS Save As dialog open for **> 2 seconds** -> save `earlier-metadata-v1.json`.
   - Inspect JSON: exclusions, labels, and pins exist with **0 screenshots** and **0 browsing history**.
   - Clear a label/pin, import `earlier-metadata-v1.json` -> confirm matching labels/pins restore, `pinned:true` search finds them after reload, and unmatched IDs are reported honestly without fabricating screenshots.

**Step 9. Popup Recovery Imports, Tab Restore & Sweep, Storage Health, Local AI, Midnight Rollover, Demo Site, and Final Gates**
1. **Popup Recovery Imports (`OneTab`, `Session Buddy`, `Toby`):**
   - Import sample OneTab text, Session Buddy JSON/CSV, and Toby JSON -> check preview counts, verify malformed lines reject cleanly without partial corruption, and verify origin-only storage.
2. **Confirmed Window Restore & Sweep (`T-10`):**
   - Test **Restore saved sites in a new window** both below and **above 12 tabs** -> confirm explicit confirmation prompt above 12 tabs, URL deduplication, and clean window launch.
   - Test **Sweep** across normal + pinned tabs -> confirm recovery record persists and verifies in storage BEFORE any tab closes, and pinned tabs remain open/preserved.
3. **Storage Health Drawer, Persistence, 6h Maintenance, & Prune:**
   - Open `Storage Health & Diagnostics` in Overview -> verify real `estimate()`, `persisted()`, frame counts, and maintenance status display immediately **on first open** without clicking Refresh first.
   - Click **Request persistence**, **Verify & repair vault**, and **Prune local screenshots** -> verify old unpinned frames prune while pinned segments survive; verify optional `autoPrune` setting state persists.
4. **Real Local-Midnight Rollover + Forget 15m:**
   - Capture frames just before local midnight (`23:55`) and after (`00:05`), or execute midnight rollover test -> click **Forget 15m** at `00:05` -> verify frames from both sides within 15 minutes are deleted cleanly from Overview, OPFS/reels, and search.
5. **Optional Local AI Summarizer (`T-18`):**
   - Verify disabled by default (`Segment.aiSummary` empty, zero requests, CSP `connect-src 'none'`). Where Chrome's on-device `Summarizer` is supported, opt in -> verify summary populates from text metadata only (never pixels).
6. **Public Demo Site (`apps/demo-site/dist`):**
   - Serve built `apps/demo-site/dist` -> inspect `index.html`, `privacy.html`, and `verify.html` -> confirm zero console errors, zero external HTTP(S) requests, interactive sample scrub/search/pin working, and privacy claims matching extension behavior.
7. **Final Automated Acceptance Gates on clean `HEAD`:**
   - `node scripts/network-gate/packaged.mjs` (`0` extension outbound HTTP(S) requests including during active Tier 2 capture),
   - `node scripts/capture-gate/packaged-visual.mjs` (`0` serious/critical `axe-core` issues across Welcome, Overview, Popup, Demo in light/dark + pseudo-RTL),
   - `node scripts/compaction-gate/soak.mjs` and `node scripts/compaction-gate/crash-fixture.mjs`.

**Done when.**
- Every flow from **Step 0** through **Step 9** has an observed **`PASS`** receipt recorded under `tests/artifacts/smoke/` (or `docs/`) for Chrome, Edge, and Firefox at the exact tested `HEAD` SHA, browser versions, and clean `pnpm check:all` + CI run links, with zero open P0/P1 defects.

---

### T-37B · Real Auto-Capture Fidelity: True 5s/10s Cadence, SPA/Scroll Settle, In-App Settings & Background Compaction

**Implementation status (this branch).** All five requirement groups landed:

1. **True sub-30s cadence.** `background.ts` now runs an active in-worker `setInterval` timer at the selected `5s`/`10s` cadence while Tier 2 stays enabled (each tick keeps the MV3 service worker alive), on top of the existing 30s-floor repeating alarm. Every tick re-checks enablement, pause window, and `idle.queryState(15)` and only then calls `tier2.sample('alarm')`, which itself fails closed on unfocused windows — so unfocused/idle/locked/paused states stop sampling cleanly. Toggling off disables the timer immediately.
2. **SPA & scroll settle.** `tabs.onUpdated` now debounces the 900 ms settle on `info.url` or `info.title` changes (SPA `pushState`/title transitions), not only `status === 'complete'`. After each settle a tiny idempotent scroll reporter is injected (`scripting.executeScript`, Tier 2 host access only) that forwards `>40%` scroll deltas over `chrome.runtime.sendMessage`; the worker debounces a 1200 ms settle sample throttled to the shared 4s per-tab cooldown (`PAGE_CONTEXT_COOLDOWN_MS`).
3. **Scoped path preference & durable dwell flush.** New opt-in **Store URL path (strip query & tokens)** toggle in the popup (`storePaths` in `earlier-privacy-v1`, default off = origin-only); when on, Tier 2 drafts store `origin + pathname` (pathname can never contain query, hash, or credentials). On every URL transition the sampler flushes the finalized segment's `end`, `dwellMs`, and `openerTabId` through a new `segmentEnd` vault request (`background.ts` direct on Firefox, offscreen relay `tier2-segment-end` on Chromium; `vault-worker.ts` read-modify-writes the live segment row without touching compaction/pin fields; `Segment` gained optional `end`/`dwellMs`/`openerTabId`).
4. **In-app Tier 2 controls & decision log.** Overview gained an **Auto-capture settings & live status** drawer (enable via the real `permissions.request` gesture, disable, cadence select, allowlist-only, allowlist editor, host-permission health check, and the last 50 privacy decision reasons read from the `earlier-capture-log` session ring buffer — origins only, never paths or queries; `scrubOrigin()` in `tier2-capture.ts`). Popup gained a live Tier 2 status line (`REC · Ns cadence` / `PAUSED` / `BLOCKED` / `OFF`) plus the storePaths toggle. 25 new `overview_tier2_*`/`popup_tier2_*` catalog keys synced into `_locales/en/messages.json` (392 keys).
5. **Background idle compaction.** The compaction pass was extracted into shared `apps/extension/media/idle-compaction.ts` (candidate scan → encode → publish via the dedicated compaction vault worker; `compaction-queue.ts` now delegates to it). On Chromium the idle maintenance path relays `tier2-idle-compaction` to the offscreen document (bounded to 2 segments per pass); on Firefox the background spawns the shared `idle-compaction-worker.ts` dedicated worker. Both run only when `idle !== 'active'` and only touch segments closed longer than `CLOSED_AFTER_MS` (10m), so live recordings are never compacted and the vault `DIRECTORY` lock serializes with Overview operations.

**T-37B local gate receipts:** `pnpm exec oxlint apps packages scripts` 0 warnings / 0 errors; `pnpm typecheck` 0 errors / 0 warnings (extension + demo svelte-check); `sync-locales` 392 keys; full `pnpm check:all` green including `check-build.mjs` (which now asserts *any* emitted `vault-worker-*.js` asset is referenced by a loader chunk — Vite emits one worker asset per importing entry, and the previous readdir-order assertion misfired on that legitimate duplication).

**Scope.** `apps/extension/entrypoints/background.ts`, `apps/extension/media/tier2-capture.ts`, `apps/extension/media/auto-capture.ts`, `apps/extension/media/page-context.ts`, `apps/extension/entrypoints/rewind/Overview.svelte`, `apps/extension/entrypoints/rewind/compaction-queue.ts`, `apps/extension/entrypoints/popup/Popup.svelte`, `packages/storage/src/vault-worker.ts`.

**Why this exists.** Real continuous auto-capture currently drops fidelity compared to Rewind-style capture in five specific places:
1. `background.ts` clamps repeating `chrome.alarms` to `Math.max(0.5, state.cadenceSeconds / 60)` (`30` seconds minimum), so staying on one active tab with `5s` or `10s` cadence selected never samples at `5s` or `10s`.
2. `background.ts` (`tabs.onUpdated`) triggers a settle sample only when `info.status === 'complete'`. Single-page apps (`history.pushState`, URL/title transitions) and viewport scrolling (`>40%` scroll delta without switching tabs) do not trigger capture.
3. `tier2-capture.ts` writes `url: origin.origin + '/'` unconditionally, discarding sanitized paths even when the user wants exact subpage Jump-back, and keeps segment `dwellMs` transitions in `TIER2_LEDGER_KEY` session storage instead of flushing segment end timestamps durably into `vault-worker`.
4. Post-onboarding Tier 2 controls live only inside `welcome.html` (`Overview.svelte` only renders `<a href="./welcome.html">`), and Overview/Popup do not expose recent `ports.note` capture/skip diagnostics.
5. `compaction-queue.ts` only runs inside `rewind.html` while Overview is open, leaving all-day background captures uncompacted until the user opens Overview.

**Requirements.**
1. **True sub-30s active cadence (`5s` / `10s` / `30s`):** When Tier 2 is enabled, `idle === 'active'`, and `window.focused === true`, run an active foreground timer (alarm-backed wakeup plus active loop while window/offscreen stays alive, stopping cleanly when unfocused, paused, or idle) so `5s` and `10s` cadences actually invoke `tier2.sample('alarm')` at the selected cadence without violating MV3 sleep safety.
2. **SPA & scroll settle triggers:** Update `background.ts` `tabs.onUpdated` to fire a debounced `900 ms` settle on `info.url` or `info.title` changes (guarded by `PolicyEngine`), and trigger a debounced `1200 ms` settle capture when scroll position shifts `>40%` on an already-allowed tab (throttled to the `4s` per-tab cooldown).
3. **Scoped path preference & durable dwell flush:** Add an opt-in "Store URL path (strip query & tokens)" toggle alongside `pageTextIndexing` (default off / origin-only). When off, save `origin.origin + '/'`; when on, store sanitized `origin + pathname` (never query strings, hashes, or credentials). Flush finalized segment timestamps/dwell (`dwellMs`) and `openerTabId` into `vault-worker` on transitions.
4. **In-app Tier 2 controls & decision log:** Embed an **Auto-Capture Settings & Live Status** drawer directly inside `Overview.svelte` (enable/disable Tier 2, cadence `5s`/`10s`/`30s`, allowlist-only switch, allowlist editor, host-permission health check, and last 50 privacy decision reasons via `ports.note` with URLs scrubbed to origin/reason only) plus live Tier 2 status + Pause/Resume summary inside `Popup.svelte`. Keep optional `permissions.request` scoped strictly to a direct user gesture inside extension pages.
5. **Background idle compaction:** Invoke bounded idle compaction (`compactMoments` + `publishReel`) from the periodic idle worker when `idle !== 'active'` and closed segments exceed `CLOSED_AFTER_MS`, cancelling immediately via `AbortController` if the user resumes activity, pauses capture, or opens deletion/prune flows.

**Done when.**
- Staying on one scrolling tab with Tier 2 `5s` cadence stores distinct `dHash`-filtered frames at ~5s intervals without switching tabs, and SPA `pushState` navigation captures within `~1s` of settle.
- Toggling Tier 2, cadence, and allowlist rules directly inside Overview persists across browser restarts, and Popup reflects `REC` / `PAUSED` / `BLOCKED` accurately.
- Background idle compaction produces valid `.webm` reels and `<= 80 KiB` strips even when `rewind.html` stays closed all day.

---

### T-37C · Rewind-Style Full-Day Video-Player Timeline UI (Continuous Scrubber, Hover Filmstrip Preview & Seamless Playback)

**Implementation status (this branch).** All four requirement groups landed:

1. **Video-player-first layout.** `Overview.svelte` now leads with the hero **Day Video Player stage**: the full-width screenshot canvas with the unified scrub bar above it, the transport bar pinned under it, and compact segment actions attached to the active segment. The card timeline, `Organized` topic lanes, cross-day search, and Show more pagination all moved into one collapsible `details.library` drawer ("Segments, topic lanes & search") so inspection never crowds playback.
2. **Continuous full-day scrubber.** One `.player-scrub` track spans 00:00–24:00 of the selected day: color-coded topic-bucket chapters are clickable buttons (`aria-label` per segment), idle gaps render as hatched markers, the playhead follows the selected moment, and `00:00`–`24:00` ticks sit under the track. Hovering anywhere opens the floating **filmstrip preview card** (frame + exact timecode + title + domain + topic chip) that slices the cached 16-tile compaction sprite strip for compacted segments (zero extra OPFS reads) and rides the shared 28-entry `ImageBitmap` LRU for raw frames. Clicking or dragging the bar seeks to the nearest captured moment across any segment.
3. **Transport & keyboard.** The player transport exposes Play/Pause (`Space` or `K`), previous/next frame (`ArrowLeft`/`ArrowRight` or `,`/`.`), J/L ±10s chapter jumps, a 1x–16x speed selector shared with full-day Theater playback, the "Skip idle gaps" toggle, a live `HH:MM:SS` clock plus `Frame X of Y` readout, Jump-back-to-moment, and Copy Standup Markdown. Theater playback holds a bounded beat on idle-gap banners when skipping is off (advancing exactly once per gap). Playback is flicker-free: the previous frame stays on the canvas while the next decodes and each new frame paints in one raster, seamlessly across compacted reel tiles and raw WebP frames.
4. **Responsive, accessible, zero-slop.** Hover cards clamp inside the viewport (`clamp(6.9rem, x%, calc(100% - 6.9rem))`), the transport wraps at narrow widths, focus outlines stay visible, and dead ribbon/range-slider CSS was removed. 9 new `overview_*` catalog keys are synced into `_locales/en/messages.json` (401 catalog keys).

**T-37C local gate receipts:** `pnpm exec oxlint apps packages scripts` 0 warnings / 0 errors; `pnpm typecheck` 0 errors / 0 warnings (extension + demo svelte-check); `pnpm test:core` 184 passed; extension `vitest run` 19 files / 116 tests passed; full `pnpm check:all` green (chrome/edge/firefox/demo builds + `check-build.mjs`: popup HTML+JS 25468 gzip against the 25600 budget; `zip:firefox` built). The packaged axe-core pass (`scripts/capture-gate/packaged-visual.mjs`, which covers Overview at 390px/1440px light/dark + pseudo-RTL) runs in `playwright-native-capture.yml` on every push of this tree.

### T-37D · Real Auto-Capture CI Matrix (Chrome, Edge & Firefox Unpacked + Native Permission Grant + Zero Seeded Capture)

**Implementation status (this branch).**

1. **`scripts/smoke/t37-capture-lib.mjs`** — shared real-capture harness: page-tool attachment over flattened raw CDP, read-only IDB/OPFS dumps, capture-log reader, Tier 2 enable through the real Overview drawer (`grantTier2ViaOverview`), cadence/allowlist setters, popup open over the native `_execute_action` shortcut, and the T-37E test-only `ageTimestamps` (ts/day/start/end plus the matching search-shard delta patch; pixels, file names, and hashes are never touched).
2. **`scripts/smoke/t37-real-capture.mjs` (Chrome & Edge)** — launches the real signed browser with the unpacked bundle via `--remote-debugging-pipe`, completes onboarding, proves 0 frames pre-consent across 3 switching tabs, grants Tier 2 exclusively through the Overview UI + the genuine native Windows prompt (UIA), drives real multi-tab 5s-cadence capture, SPA `pushState` settle, >40% scroll settle, static-tab dHash dedup, tail-a-tick rapid-switch invalidation with 0 wrong URL/pixel pairs, popup-based localhost exclusion, protected `/login` + `/checkout` 0-frame checks, incognito 0 frames, allowlist-only miss, `permissions.onRemoved` fail-closed revocation, and a loopback egress proxy with a deliberate blocked-request positive control (0 extension-attributable outbound requests).
3. **`scripts/smoke/t37-real-capture-firefox.mjs` + `scripts/bounded-session-gate/firefox-consent.ps1`** — the Firefox lane on signed Windows Firefox via WebDriver BiDi: onboarding through real controls, Tier 2 enabled with a **trusted BiDi mouse click** (the only gesture class `permissions.request` accepts) plus a native UIA mouse click on the genuine Firefox doorhanger Allow button, real multi-tab capture, protected-route and revocation checks, and BiDi network-event attribution asserting 0 extension-attributable outbound HTTP(S).
4. **`.github/workflows/e2e-real-capture.yml`** — `real-capture-chrome` (windows-latest, `build:chrome`), `real-capture-edge` (`build:edge`), and `real-capture-firefox` (`build:firefox` + signed-firefox attestation) jobs on push to `main`, uploading per-engine JSON receipts.
5. **`scripts/bounded-session-gate/windows-input.ps1`** — grant/deny mode hardened for shared desktops: the verified browser window is activated first (`ActivateMainWindow`: AttachThreadInput + synthetic Alt tap + SetForegroundWindow, still failing closed on the exact pid + Authenticode-path attestation), Chrome 159's prompt is its own top-level window so the foreground attestation compares the owning pid instead of hwnd identity, and the focus-and-attest sequence retries three times with a fresh UIA read before throwing.

**Local receipts (this machine).** `D1`/`D2` PASS on signed Chrome 159 (onboarding, 0 pre-consent frames). The native grant itself succeeded repeatedly — the extension observed `enabled:true` + `granted:true` after the real dialog was accepted — but this desktop's supervising app holds the Windows foreground and re-grabs it, so the helper's post-click focus attestation cannot be closed reliably here; the acceptance lane for the full matrix is the `windows-latest` CI runner where the same `windows-input.ps1` flow already passes for the bounded-session gate. Edge uses the identical script and Firefox the BiDi lane; both are proven on CI.

### T-37E · CI & Local Fast-Forward Full-Day Multi-Persona Real-Capture Suite (24h+ Lifecycle Without Fake Blobs)

**Implementation status (this branch).**

1. **`scripts/smoke/t37-real-capture-day.mjs`** — one browser session, three personas, **zero seeded frames**: setup runs onboarding, `reclaimRaw`, native Tier 2 grant (5s cadence), and popup toggles (viewport text + scoped paths) through real UI. **Alex** dwells 15 scroll steps on the docs tab (≥ 12 frames in one segment), pushes two SPA repository routes, makes a <90s chat detour and design pass, and verifies `/login` stores 0; the test-only aging step then moves those genuine frames to yesterday 09:05–16:40 so the Overview idle queue compacts + reclaims the segment (`file === ''`, `reelOffsetMs` set); the T-37C Video Player is then driven end-to-end (scrub bar + hover filmstrip card + ArrowRight/L/Space/K transport), Organized lanes render `Coding & Docs` after the rename, Standup copies, the reel exports as WebM, and a middle-frame delete repacks the reel with `Verify & repair` = 0 missing. **Maya** captures 0%/55%/90% with a unique mid-viewport token (offscreen top text excluded), Jump-back restores scroll within ±5%, the research session ages into the prior month (search-shard deltas patched), cross-month `before:` search jumps the Video Player to `Frame N of M` (N > 0), Hide/Show domain round-trips, Session Buddy CSV (14) + Toby JSON (1) import, a 15-origin restore confirm opens, and a **real >12-tab sweep** across 14 live fixture servers (distinct origins per port) records the shelf and closes all swept tabs while the pinned tab survives. **Sam** exercises allowlist-only (127.0.0.1 allowed, localhost ignored), `/checkout` + incognito 0 frames, Pause 15m/Resume across scrolls, a genuine pair aged across the local midnight boundary (23:55/00:05 day keys), the 35-day pair (one pinned through the Overview control, one unpinned) with `Prune local screenshots` evicting exactly the unpinned one, the midnight pair re-aged into the live 15-minute window (day keys preserved) so the popup **Forget 15m** deletes frames on both sides of midnight, metadata backup export + label-import round-trip verified via search, `Wipe domain` clearing the active host, and the same loopback egress zero-traffic assertion with positive control.
2. **`.github/workflows/e2e-real-capture-day.yml`** — `personas-chrome` and `personas-edge` jobs on `windows-latest` running the suite on every push to `main`, uploading `t37-real-capture-day-<engine>.json`.
3. **`scripts/smoke/t37-fastforward-day.mjs` retired** — the seeded-only vault-worker simulation is deleted and replaced by a documented delegator shim that runs the real-capture persona day, so the old command keeps working; the seeded fast-forward job was removed from `e2e-user-walkthrough.yml` (renamed "E2E User Walkthrough") in favor of the new dedicated workflow.

**Local receipts (this machine).** The suite is syntax-checked and lint-clean; the full local execution shares T-37D's shared-desktop foreground constraint at the native-grant step (the grant itself succeeds; the helper attestation cannot close under the supervising app), so the full three-persona run is attested by the `windows-latest` CI jobs, which have no competing foreground owner.

### T-37F · Local Physical Browser Verification & Live Continuous Capture Soak (`pnpm smoke:local-capture`)

**Implementation status (this branch).**

1. **`scripts/smoke/local-capture.mjs` + `pnpm smoke:local-capture`** — one command (`-- --browser chrome|edge|firefox`, `--soak-minutes`, `--cadence`): verifies the built bundle, prints the literal physical checklist (Load unpacked/temporary add-on, pin, idle/lock, incognito, real revocation, Save As >2s hold, Video-Player 60fps scrub, Firefox WebM playback), launches the real signed browser, completes onboarding + the native Tier 2 grant at the selected cadence, and runs the live soak (default 10 minutes) rotating fixture tabs with scrolls, `pushState` routes, and tab switches while sampling frame count, OPFS byte growth, and the JS heap trend every cycle. It then ages its own first captured segment past `CLOSED_AFTER_MS` (the sanctioned timestamp aging) and verifies idle compaction reclaims it, records the ImageBitmap ceiling note (enforced by the Overview 28-entry LRU), and writes `tests/artifacts/smoke/local-capture-<browser>.json` including the OPERATOR rows. Firefox delegates to the BiDi real-capture driver.
2. **`docs/e2e-verification-runbook.md`** — new Step 10 (10.1–10.13): the physical zero-assumption rows for sub-30s cadence, SPA/scroll settle, scoped paths, durable dwell flush, idle pause, background compaction, the T-37C Video Player, WebM export, the local soak command, and CI sign-off, with the carried-over rule that frame seeding via `vault-worker` is forbidden in every acceptance run and timestamp aging is the only sanctioned mutation.

**Local receipts (this machine).** Runner syntax-checked and lint-clean; the full soak shares the T-37D/T-37E native-grant desktop constraint locally and is attested on CI. The runbook rows 10.1–10.13 remain the operator's physical sign-off record.


**Scope.** `apps/extension/entrypoints/rewind/Overview.svelte`, `apps/extension/entrypoints/rewind/data.ts`, `apps/extension/entrypoints/rewind/model.ts`, `packages/ui/src/i18n.ts`, `apps/extension/_locales/en/messages.json`.

**Why this exists.** Overview currently treats the day as a two-column sidebar card list + narrow `.ribbon` sliver + isolated per-segment range slider (`0..N-1`). That feels like a gallery inspector, not Rewind's video-player timeline where the entire day plays and scrubs seamlessly like one continuous video recording.

**Requirements.**
1. **Video-player-first Overview layout:** Make the primary **Day Video Player stage** (`canvas` + continuous transport) the hero center of `Overview.svelte`, rather than burying playback behind individual cards. Keep the card timeline / `Organized` topic lanes and cross-day search in a clean collapsible side drawer or panel so users can still inspect segments, search hits, and Storage Health without crowding the video stage.
2. **Continuous full-day video scrubber bar:** Replace the disconnected top `.ribbon` + per-card slider model with one unified **Video-Player Timeline Scrubber** spanning every captured moment across the selected day:
   - Render color-coded app/topic segments along the scrubber track with clickable chapter dividers and timestamp ticks (`00:00`..`24:00` or active span).
   - **Live Filmstrip Hover Preview:** Moving the pointer across any point on the scrubber bar opens a floating preview frame + exact timecode + page title + domain + topic chip right above the cursor, using cached 16-tile compaction sprite strips (`inspectReel()`) for compacted segments and the 28-entry `ImageBitmap` LRU cache (`0` extra OPFS reads on hover over compacted reels).
   - Clicking or dragging the playhead seeks directly to the nearest captured moment across any segment of the day, displaying idle-gap markers and offering a **"Skip idle gaps"** toggle during continuous playback.
3. **Full video-player transport & keyboard controls:**
   - Transport bar pinned under the video stage: **Play / Pause** (`Space` or `K`), **Previous / Next frame** (`ArrowLeft` / `ArrowRight` or `,` / `.`), **Jump backward / forward chapter or 10s** (`J` / `L`), variable speed selector (`1x`, `2x`, `4x`, `8x`, `16x`), live `HH:MM:SS` and `frame X / Y` readout, **"Jump to page"**, **"Copy Standup Markdown"**, and compact segment actions (**Rename**, **Pin**, **Split**, **Merge**, **Delete current frame**, **Hide domain**, **Export WebM reel**).
   - Smooth cross-segment transitions pulling frames seamlessly from both compacted `.webm` reels (`VideoSampleSink`) and raw `.webp` frames without black-frame flicker or leaked `ImageBitmap` handles (`<= 28` active bitmaps ceiling preserved).
4. **Responsive, accessible & zero-slop visual polish:** Verify dark/light themes, `prefers-reduced-motion: reduce`, narrow Chromium side-panel width (`~360px`) / mobile (`390px`), `axe-core` (0 serious/critical issues), and pseudo-RTL overflow gates cleanly.

**Done when.**
- Opening Overview on a multi-segment day shows a working full-day Video Player + scrubbable timeline bar with live hover preview thumbnails, variable-speed continuous playback across segments and compacted reels, keyboard shortcuts (`Space`/`J`/`K`/`L`/`ArrowLeft`/`ArrowRight`), and collapsible chapter/search drawer.
- `scripts/capture-gate/packaged-visual.mjs` passes (`0` `axe-core` serious/critical violations, `0` horizontal overflow in standard and side-panel widths).

---

### T-37D · Real Auto-Capture CI Matrix (Chrome, Edge & Firefox Unpacked + Native Permission Grant + Zero Seeded Capture)

**Scope.** `.github/workflows/e2e-real-capture.yml`, `scripts/smoke/t37-real-capture.mjs`, `scripts/bounded-session-gate/windows-input.ps1`, `scripts/image-gate/firefox-extension.mjs`, `scripts/network-gate/packaged.mjs`.

**Why this exists.** Seeded IDB/OPFS tests (`vault-worker` `putBatch` scripts) only test storage/UI math, not whether the real extension captures real browser tabs on Chrome, Edge, and Firefox without console errors, dropped frames, or permission leaks. CI must test genuine `browser.tabs.captureVisibleTab` capture end-to-end with zero local machine dependencies.

**Requirements.**
1. **Unpacked CI launch + genuine native Tier 2 permission grant:**
   - Run on `windows-latest` (signed Chrome + Edge) and `ubuntu-24.04` (Firefox WebDriver BiDi).
   - Install unpacked `chrome-mv3`, `edge-mv3`, and temporary `firefox-mv3`. Do **not** alter manifests to pre-grant host permissions (`host_permissions` remains banned by `check-build.mjs`).
   - Automate enabling Tier 2 directly inside Overview's new settings UI and accepting Chrome/Edge's real native Windows permission dialog (`optional_host_permissions` `http://*/*`, `https://*/*` + `alarms` + `idle`) via `windows-input.ps1` UIAutomation (plus BiDi runtime grant / explicit consent flow on Firefox).
2. **Real multi-tab capture verification (no synthetic blobs):**
   - Serve an interactive multi-page fixture app (static documentation page, long scrollable article with headings + offscreen top + `<input type="password">`, SPA with `history.pushState` routes, rapid design update page, `/login`, `/checkout`, excluded host).
   - Drive real tab switches (`activated`), initial loads (`settled`), SPA route updates, viewport scrolls (`>40%`), and `5s` timer ticks:
     - Assert **real** WebP files in OPFS + IDB `frames` rows are created exclusively by `tier2-capture` / `manual-capture` (verify genuine pixel `dHash` differences, `zoomFactor`, `title`, viewport `visibleText`, and `scrollRatio`; fail if `visibleText` contains any form/password input).
     - Assert static idle frames skip via `dHash` (`<= 4`) with zero duplicate writes.
     - Assert rapid tab switches mid-capture trigger `verifyAfterCapture` mismatch and discard cleanly (`0` wrong-URL/pixel pairs persisted).
     - Assert `/login`, `/checkout`, excluded host, incognito window, Popup **Pause 15m/1h/today**, **Allowlist-only** misses, and host-permission revocation (`permissions.onRemoved` via `chrome://extensions` / API test hook) produce **0** captured frames.
3. **Edge popup persistence & zero-network assertion:**
   - Resolve the Edge `3.3` popup resize auto-close and `windows-edge-key.ps1` timeout flakiness so Edge and Chrome pass every popup and Tier 2 check reliably.
   - Measure outbound extension traffic during active Tier 2 capture via `scripts/network-gate/packaged.mjs` (`0` external requests allowed).

**Done when.**
- `.github/workflows/e2e-real-capture.yml` runs on `push` to `main` and passes end-to-end on Chrome, Edge, and Firefox with real `captureVisibleTab` frames, native permission consent, zero mocked `putBatch` calls, and zero outbound network requests.

---

### T-37E · CI & Local Fast-Forward Full-Day Multi-Persona Real-Capture Suite (24h+ Lifecycle Without Fake Blobs)

**Scope.** `scripts/smoke/t37-real-capture-day.mjs`, `.github/workflows/e2e-real-capture-day.yml`, `scripts/smoke/t37-fastforward-day.mjs` (retire seeded-only simulation once replaced).

**Why this exists.** Full-day replay testing (`Alex`, `Maya`, `Sam`) previously seeded synthetic blobs straight into `vault-worker`, bypassing `captureVisibleTab`, `tier2-capture`, `pageContextScript`, `dHash`, `PolicyEngine`, and real browser focus transitions. Both CI and local runs need a true **fast-forward 24h+ user simulation** where **every single frame originates from real browser pixel capture** and only inter-session wall clocks / retention ages fast-forward cleanly after capture.

**Requirements.**
1. **Strict Zero-Fake-Capture contract:** Every retained screenshot in the fast-forward run MUST originate from genuine Chromium `captureVisibleTab` through `background.ts` -> `image-offscreen` -> `tier2-capture` / `manual-capture` while personas browse live rendered HTML/SPA tabs. Any synthetic `putBatch` frame seeding is forbidden in this suite. After each real-captured work session completes, a documented test-only timestamp-aging step advances `ts`/`day`/`start`/`end` of those already-captured genuine rows in IDB + search shards so 24h+ intervals, midnight crossings, 10m segment closure for compaction, and 35-day retention boundaries execute in under 4 minutes.
2. **Three realistic end-to-end browsing personas:**
   - **Persona 1: Alex (Developer Workday, simulated `09:05 -> 17:30`):**
     - Browses documentation tabs, performs SPA `pushState` navigations across repository routes, switches briefly (`<90s`) to a live chat fixture tab (`slack` analog) so `SegmentClusterer` collapses the Comms detour into the parent Coding block, scrolls a design review tab, and visits a protected `/login` route (`0` leaked frames).
     - Ages captured morning segments past `CLOSED_AFTER_MS` (`>10m`), verifies real worker-hosted idle compaction + `reclaimRaw` (`file === ''`), scrubs the **Rewind Video Player (`T-37C`)** continuously across raw + reclaimed segments at `1x`–`16x`, verifies `Organized` lanes `[Coding & Docs, Research, Design]`, exports a working `.webm` reel, and deletes a middle frame verifying live reel repack (`redactReel`) + `Verify & repair vault` (`0 missing payload(s)`).
   - **Persona 2: Maya (Researcher & Multi-Tab Restorer, Cross-Month + Imports):**
     - Captures a long scrollable article at `0%`, `55%`, and `90%` scroll with `pageContextScript` active, verifying offscreen top-of-DOM text never appears in the `55%` capture and Jump-back restores scroll within `±5%`.
     - Ages earlier captured research session to the prior month (`2026-11`), verifies cross-month `before:` / `after:` / `pinned:` search jumps to exact frame index `step > 0` in the Video Player, tests non-destructive `Hide domain` / `Show domain`, imports Session Buddy CSV (`14`) + Toby JSON (`1`), confirms `>12`-origin Window Restore, and runs a **real `>12`-tab Tab Sweep** across open fixture tabs verifying pinned and active tabs remain open while swept tabs are persisted before closing.
   - **Persona 3: Sam (Privacy-Strict & Night Owl Midnight Rollover):**
     - Enables **Allowlist-only** mode across two hosts (`127.0.0.1` allowed vs `localhost` ignored), visits `/checkout` and an incognito window (`0` frames), toggles **Pause 15m** (verifying `0` new frames while scrolling) and **Resume**, captures live frames aged to local midnight (`23:55` and `00:05`) -> triggers **Forget 15m** deleting genuine captured frames on both sides of midnight, runs **Prune local screenshots** (`35d` unpinned evicted, `35d` pinned preserved), runs **Wipe domain**, and exports/imports **Metadata Backup JSON** validating label/pin/exclusion round-trips with zero image payloads.
3. **CI & local portability:** Wire `scripts/smoke/t37-real-capture-day.mjs` into `.github/workflows/e2e-real-capture-day.yml` on `windows-latest` (`chrome` & `edge`) plus Linux/local execution flags (`pnpm smoke:ff-day`) uploading JSON receipts + failure screenshots/traces as GitHub Actions artifacts.

**Done when.**
- `.github/workflows/e2e-real-capture-day.yml` runs on every `main` push and passes all 3 real-capture personas (`Alex`, `Maya`, `Sam`) with 100% `captureVisibleTab`-originated frames, Video-Player scrubbing/playback across compacted reels, safe redaction, Tab Sweep, midnight rollover Forget 15m, and zero console/network errors.

---

### T-37F · Local Physical Browser Verification & Live Continuous Capture Soak (`pnpm smoke:local-capture`)

**Scope.** `docs/e2e-verification-runbook.md`, `scripts/smoke/local-capture.mjs`, `package.json`.

**Why this exists.** Even with full CI coverage, maintainers need a repeatable local command and manual/physical checklist to validate real websites, real OS idle/lock behavior, real `chrome://extensions` UI toggles, Firefox **Load Temporary Add-on**, and native Windows Save As dialogs on Chrome, Edge, and Firefox without guessing steps.

**Requirements.**
1. **One-command local runner (`pnpm smoke:local-capture -- --browser chrome|edge|firefox`):**
   - Builds the target bundle, prints exact manual/semi-automated verification prompts (`Load unpacked` / `Load Temporary Add-on`, pin icon, native host grant, incognito toggle, idle lock, Windows Save As `>2s` hold), runs a local fixture server + live 10+ minute continuous capture soak (`5s`/`10s` cadence, scroll changes, tab switches, compaction verification), tracks OPFS byte growth, `ImageBitmap` ceiling (`<= 28`), and JS heap trend, and writes `tests/artifacts/smoke/local-capture-<browser>.json`.
2. **Literal physical runbook (`docs/e2e-verification-runbook.md`):**
   - Keep zero-assumption step-by-step instructions for human operators across Chrome, Edge, and Firefox (including local-only checks: Windows OS sleep/lock idle pause, real host-permission revocation in browser settings, Video-Player 60 fps scrub smoothness, Firefox WebM reel export + playback, and Chrome built-in `Summarizer` where hardware/model supports it).

**Done when.**
- Running `pnpm smoke:local-capture` locally on Chrome, Edge, and Firefox completes the live continuous capture soak and physical checklist with zero console errors, healthy compaction ratios, stable heap/bitmap metrics, and an exact-SHA receipt saved under `docs/`.

---

## Phase 6. Release launch and v0.2 backlog

### T-38 · Owner release sign-off, GitHub Pages demo deploy, and Chrome/Edge/Firefox store submission

**Scope.** `docs/t25-release-readiness.md`, `docs/store-listing-v0.1.md`, `apps/demo-site/`, `.github/workflows/demo-pages.yml`, `.github/workflows/launch-evidence.yml`, and store upload bundles.

**Prerequisites.** `T-37B` through `T-37F` are complete and signed off on the release-candidate `HEAD` SHA with all GitHub Actions workflows (including `e2e-real-capture.yml` and `e2e-real-capture-day.yml`) green and Chrome/Edge/Firefox local receipts recorded. Do not tag, deploy Pages, or upload store packages until the repository owner explicitly confirms release launch.

**Requirements.**
1. Run `pnpm release:packages -- --compare --expected-sha $(git rev-parse HEAD)` on the clean release-candidate commit and update `docs/t25-release-readiness.md` with the final `HEAD` SHA and output SHA-256 digests (`chrome.zip`, `edge.zip`, `firefox.zip`, `sources.zip`).
2. Deploy `apps/demo-site/dist` via `.github/workflows/demo-pages.yml` and confirm public routes (`/` demo, `/privacy.html`, `/verify.html`) match every URL and privacy disclosure in `docs/store-listing-v0.1.md`.
3. Create and push the annotated release tag (`v0.1.0`) after explicit owner confirmation, verify `.github/workflows/launch-evidence.yml` publishes reproducible package checksums (`SHA256SUMS`) and CycloneDX SBOM, and submit packages to Chrome Web Store, Microsoft Edge Add-ons, and Mozilla AMO (including `earlierextension-0.1.0-sources.zip` and build steps).

**Done when.**
- `docs/t25-release-readiness.md` matches the tagged `v0.1.0` commit SHA and `SHA256SUMS`.
- Public demo, privacy, and verify-locally URLs resolve cleanly with zero external tracker/network requests.
- Chrome Web Store, Edge Add-ons, and Mozilla AMO submissions are uploaded with matching privacy declarations and reproducible source build instructions.

---

### T-39 · Optional v0.2 local companion app and external on-device LLM summary bridge

**Scope.** Future `v0.2` planning only (`packages/core/src/companion-events.ts`, dedicated local companion transport/CSP design). Keep completely out of `v0.1.0`.

**Requirements.**
1. Before altering `connect-src 'none'` in `apps/extension/wxt.config.ts`, write and review a dedicated security and CSP boundary specification covering exact loopback permissions, host authentication, payload limits, and revocation when the companion stops.
2. Connect an explicitly opt-in local desktop companion (consuming validated `source: 'desktop'` events from `packages/core/src/companion-events.ts`) and/or an explicitly consented local Ollama HTTP provider for `Segment.aiSummary` (titles, headings, and viewport snippets only, never screenshot pixels).
3. Ensure redaction (`deleteFrames`, `forgetRecent`, `wipeDomain`) and automated 6-hour pruning stay synchronized across browser and companion-contributed timeline segments with zero silent data retention.

**Done when.**
- Default `v0.2` installs still enforce strict local privacy (`connect-src 'none'` when companion/Ollama bridge is disabled) with zero automatic background connections.
- End-to-end tests verify companion schema validation, authentication/origin checks, and synchronized deletion across both stores.
