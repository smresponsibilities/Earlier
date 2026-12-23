# Visual timeline extension — engineering roadmap

Earlier is a local-first browser extension for reviewing screenshots you manually save as visual segments and topic lanes. The demo uses only authored synthetic examples. The Firefox release candidate uses `earlier@shivammahajan.com`.

## Acceptance status

This roadmap describes full ticket scope, not a list of completed or released features. The baseline here is [`d7e653f4`](https://github.com/smresponsibilities/Earlier/commit/d7e653f4a1f8d298254a06f49bc03d3e79d318a9) (PR [#21](https://github.com/smresponsibilities/Earlier/pull/21)). Seven workflows passed on that exact main push, including [Image Bridge](https://github.com/smresponsibilities/Earlier/actions/runs/50393728907), [Privacy and Soak](https://github.com/smresponsibilities/Earlier/actions/runs/50393728961), and [Supply Chain](https://github.com/smresponsibilities/Earlier/actions/runs/50393728824). A green workflow does not mean every scenario or physical acceptance row ran.

| Tickets | On the v0.1 candidate baseline | Remaining or deferred |
| --- | --- | --- |
| T-01–T-05 | Three-browser MV3 packages; pure policy and segmentation/search; IndexedDB/OPFS storage and image processing | Physical browser acceptance and any unrecorded target benchmarks remain separate |
| T-06 | Tested compaction/recovery and explicit local WebM export | No production background compaction, source-frame replacement or raw purge |
| T-07–T-11 | Manual Save, optional History, local Overview and popup, storage recovery, backup and privacy/soak evidence | No passive capture or optional page-text collector; physical toolbar, native dialogs and related checks are not certified by hosted results |
| T-12 | Authored standalone demo, verified launch media and extracted Firefox build | Live Pages, store publication and unverified companion/comparison deliverables |
| T-13 | URL, message and markup boundary hardening | Extend regression coverage as new inputs or privileged features are added |
| T-14 | Local icon/monogram scope only | Optional bounded raster/favicon cache is deferred; no remote icons |
| T-15 | Schema v1; connection-cache recovery work is not a version upgrade | Future schema migration, recovery and rollback matrix |
| T-16 | Manual capture identity and focus checks | Full mixed-DPI, zoom, scroll replay and physical matrix |
| T-17 | Existing keyboard UI and English browser labels | Full accessibility assessment, localization and pseudo-locale evidence |
| T-18 | Local deterministic baseline; no summarization or desktop transport | Optional on-device summarization and a companion contract/transport have separate review gates |
| T-19 | License/advisory gates, SBOM validation, build inventory and reproducible Firefox source tests | Official tagged artifacts and store review are not yet certified |

**T-12 competitor comparison pages: explicitly deferred.** The evidence-backed
comparison pages for Toby, OneTab/Session Buddy, Dayflow on Windows and
Better History/TraceMind remain unwritten. Publishing comparisons would
require reproducible observations of each competitor's current behavior,
version, and privacy posture; none has been collected, and no claim about a
competitor is made anywhere in this repository or on the demo site. The
deferral is recorded here instead of shipping unverified comparisons.

See the [physical browser acceptance receipt](v0.1-smoke-receipt.md). Keep draft backlog work separate from the v0.1 candidate. Do not interpret the roadmap or this table as authorization to tag, deploy, publish, or silently widen extension permissions.

## Cross-cutting requirements

- No capture, page extraction, or history import before separate, informed consent. No private/incognito or unknown-identity capture, no remote analytics, upload, favicon fetch, external CDN, or cloud sync. Strict CSP, local libraries, synthetic fixtures, and extension-attributable traffic checks; ordinary user browsing traffic is out of scope for the privacy assertion.
- Chrome documents `activeTab` or `<all_urls>` for visible-tab screenshots. HTTP(S) match patterns alone are not a substitute. Preserve the no-`<all_urls>` constraint: MVP screenshots are deliberate toolbar/shortcut actions in the current foreground tab. The unpublished Chromium draft separately gates a bounded session on optional tabCapture and explicit start; it targets a tab, not an immutable document, with no resume after restart. Firefox remains manual-only. Installed packages do not establish observed native capture; Edge and physical Windows proof remain separate. Do not work around the browser permission model. Firefox requires a version supporting activeTab screenshot capture (126 or later).
- Permissions are introduced at use: no required broad host grants; history, Chromium tab grouping and Chromium tab capture optional where supported. Separate opt-in for history/metadata. Default to no body text; stage text extraction only after a distinct privacy review and granular site grant. A blocklisted URL is not the only way sensitive data can appear: page pixels and text can show private information on otherwise allowed pages. Show active state, meaningful controls, and clear revocation and deletion.
- Fail closed at both capture boundaries: check site policy, stable window/tab ID, focus, navigation generation, URL and incognito/revocation again before any durable write. Skip absent, ambiguous, restricted, or changing context. Redact persisted query/fragment data by default; do not embed captured text fragments in outbound links by default.
- Benchmarks in this document are acceptance targets on named fixtures, not measured results, store-compliance claims or timing guarantees. Record OS, browser, hardware, dataset, sample count and p95; report hardware coverage separately from hosted CI. Work one ticket at a time; status advances on evidence, not calendar dates. No deployment or store submission during foundation.

## Epic 1 — Cross-browser foundation and pure core

### T-01 · Workspace, target matrix, branding, CSP
- Create a pinned pnpm workspace: pure TypeScript `packages/core`, boundary packages `media` and `storage`, Svelte 5 `packages/ui`, WXT `apps/extension`, and `apps/demo-site`. Keep feature work out of stubs.
- Build Chrome, Edge, and Firefox MV3. Use `__MSG_extName__`/`__MSG_extDesc__` and stable Firefox dev ID; background shapes may differ. Keep Chromium-only offscreen out of Firefox and capability-gate other permissions. The brief listed tabs/storage/alarms/idle/unlimitedStorage plus optional history/tabGroups; defer unused privileged permissions rather than pre-grant them. Reject wildcard/file hosts. Strict `script-src 'self'; object-src 'self'; worker-src 'self'; connect-src 'none'` for extension pages; packaged workers, no inline/remote scripts. The scaffold must record nothing.
- Use Vitest and `WxtVitest()`/fake browser; typecheck, lint, check all emitted manifests, build all targets and package Firefox. Keep service worker below 40 KiB gzipped and keep UI/media out of it. Inspect generated manifest/entrypoint differences in the job summary. Gate 1 Linux and Windows; actually load browsers before claiming runtime parity.

### T-02 · dHash and privacy policy
- Luma sample to 9×8 using coefficients .299/.587/.114, compare each adjacent pair into 64 bits, and implement Hamming distance with XOR/popcount. Validate sizes and malformed inputs.
- Pure pre-capture policy: opt-in and active session, incognito, non-HTTP(S), browser stores, sensitive auth/checkout/2FA/password-manager/banking/tax presets, exact/wildcard subdomain or explicit allowlist, pause expiry. Normalize hostname/punycode, parse paths rather than matching entire raw URLs, precompile domain sets and pattern rules. Check again before persistence and discard bytes on redirects or uncertain state.
- Gate 2: 120+ table/fuzz cases and synthetic RGBA fixtures, identical hash distance 0, cursor ≤2 and scroll ≥14 for specified fixtures only. Evaluate 0.05 ms policy target without brittle CI thresholds. `inspect:dhash` renders paired keep/drop images and distances.

### T-03 · Segments, topics, offline search
- Deterministic boundaries: idle >8m, local midnight, 45m cap; a lineage-breaking switch with >90s dwell and cosine <.12 can split. Attach <90s allowed chat/music/mail detours to parent; never exempt privacy. Organize day/week using domain and cleaned title/heading similarity with Coding & Docs, Research, Design, Shopping, Comms and Media buckets.
- Rename, merge, split at frame, pin, hide domain. Maintain IDs, frame ordering, shard membership, and no orphans. BM25 weights title/headings/domain-URL/text = 3/2/1.8/1, prefix and domain/after/before/pinned/bucket operators, script-aware tokenization with CJK/Devanagari fixtures; optional text only. Monthly shards and incremental vectors; bind date parsing to documented timezone behavior.
- Gate 2: 500-event GitHub/chat/docs/video/flight fixture; 10 ms/event and 60 ms/10k frames targets. `inspect:segments` writes raw trace, timeline and topic lanes. Merge/split/rename round-trip invariants.

## Epic 2 — Storage and media

### T-04 · OPFS binary vault and batched IndexedDB
- v1 IDB metadata: frames (day+time, segment, domain, URL), segments (day+start, status, pinned), search_shards, settings, rules. Images/video/sprites in OPFS, not IDB. One dedicated storage worker owns sync handles; UI uses immutable finalized files via `getFile()`. Transfer ArrayBuffers.
- Write, flush, close and verify generation files before committing metadata last. Use feature-detected moves or an immutable-generation journal, not assumed portable atomic rename. Never await OPFS/fetch/bitmap work inside an IDB transaction. Use getAll/bounded indexes and benchmark relaxed durability only where recovery permits it; confirm deletion and expiry with crash recovery. Feature-probe persist/estimate; on quota evict oldest unpinned only, preserve pins or pause with a visible storage warning.
- Gate 3: 200 writes + concurrent reads, quota, eviction/retry, zero dangling committed references, recover orphans; p95 <25 ms target. Storage debug page displays counts, types, bytes, persistence and integrity check.

### T-05 · Chromium/Firefox bridge and two-pass image filtering
- Chromium single-flight offscreen startup with context detection and workers/blob reason as appropriate; page uses runtime messaging, background owns browser APIs. Firefox worker/event-page adapter with tested named fallback. Do not design around a version-only convenience API.
- Decode JPEG data URL locally without fetch under `connect-src 'none'`. Downsample 9×8, hash, and skip same-URL distance ≤4 before a full frame decode/encode. Encode unique frame to WebP at width ≤1280, even height, quality .72; reuse bounded canvases, close all bitmaps, and serialize shared buffers. Scope session dedup state to tab/navigation identity without persisting private content.
- Gates 3/4/5: ten simultaneous startup calls, 300 captures across suspension/restart, hash cross-engine comparisons with deterministic fixtures; heap/bitmap traces and <15 ms processing target. No claim that browser-level downsampling avoids internal decoder work.

### T-06 · Compaction and hover sprites
- Probe encoder+decoder and prove a round trip: VP9 profile 0 WebM, then AVC/H.264 MP4 fast start, then AV1 only when actual execution indicates a usable hardware path; `isConfigSupported` alone never proves hardware. Fall back to native WebP if unsupported or repeated failure; software retry after evidence of failure.
- Align video dimensions to multiples of 16 where appropriate, 4 fps, keyframe every two seconds, ≤4 queued frames, close frames in finally, yield every eight frames. Only compact in allowed idle time, cancel on pause and preserve source on errors. Pack 12–20 sampled 320×200 tiles into a WebP sprite strip; keep native playback out of hover.
- Before marking compaction committed, verify decoded first/mid/last dHash ≤6 and old/new index parity; preserve raw frames until durable pointer update and recovery pass. Gate 3 Linux/Windows: 60-frame trace, 60% size reduction target, 10 seeks <50 ms p95 target, sprite <80 KiB target, injected errors and zero frame loss. Upload original/decoded/5× diff and sprite; log hardware and fallback.

## Epic 3 — Capture and interaction

### T-07 · Capture coordinator and scoped hints
- MVP: explicit active-tab screenshot gesture, opt-in, active idle state, verified foreground, policy before any browser capture, after capture and before persistence, rate ≤1 call/1.5s, JPEG 85, bounded transient handling without logging sensitive URLs. No silent background screenshots. Store an opener lineage reference only when authorized.
- If separately approved and granted: sub-4 KiB document-idle page helper, strip campaign params, extract title/H1–H3, optional 600–1200 chars viewport text plus scroll percentage. Exclude forms, editable areas, private frames, auth/payment, scripts/nav/footer; evaluate sensitive page contexts, not just fields. SPA settle 900 ms, >40% viewport delta settle 1200 ms, signals no more than every four seconds; passive listeners and bounded idle work. Do not retain optional jump anchors without clear consent.
- Gates 4/5: local fixture article, SPA, login, checkout, infinite scroll and idle; rapidly switch 15 tabs, verify no blocked/racing frames and no password text. Debug last 50 decisions by reason/size only. Automated test examples must distinguish gesture-gated behavior from deferred features.

### T-08 · Visual onboarding and optional seven-day history
- Fresh install opens welcome once and cannot record. Four screens: interactive packaged 12-frame sprite (45 KiB target), optional seven-day history (≤2,000 metadata visits; never render past screenshots), privacy controls with private exclusion locked and 7/14/30-day retention, then browser-aware pin/shortcut/start with explicit opt-in. Link optional imports. Explain local storage and acknowledge denied permissions.
- Hydrate in bounded batches with processing progress; handle history revocation/removal; do not hide app-specific deletion behind browser permission. Gates 4/5/6 test zero pre-opt-in frames, scrub and seed history grouping, blocked domain, permission denial, and light/dark contact sheets. 25 visits <300 ms and 2,000 across batches <250 ms are targets subject to measurement.

### T-09 · Overview, simulator theater and restore
- Svelte full tab and optional side panel: proportional Day Ribbon, Timeline vs Organized switcher, virtualized cards with range, title, bucket, local badges/counts, collapsible detours, hover sprite canvas, accessible keyboard seeking. Theater plays selected segment at 2/4/8/16× with idle gaps, timeline, optional excerpt and Copy Standup Markdown. Rename/merge/split/pin/delete persist.
- One-click jump uses canonical safe URL and optional scoped scroll fallback, separate opt-in for text fragments. Restore deduped opened links with optional group support/fallback window; confirm above 12 tabs. No remote favicons. Use rAF pointer coalescing, close bitmaps on eviction, max 28 cache entries, target six mounted cards and 60 fps.
- Gates 4/6: hover pixels and timestamp, view regrouping, edit persistence, offline search highlight, jump ±5% on suitable fixtures, light/dark visuals.

### T-10 · Popup, Tab Parachute and import
- Status + active summary/scrub, overview, pause 15m/1h/today (also stop compaction), exclude site, Forget Last 15m/Wipe Domain. Avoid opening multiple readers to display counts. Target <25 KiB gzipped and <80 ms first paint.
- User-initiated sweep: show tabs and confirm; permission/legal context check; persist and verify a recovery record before any tab closes. Preserve pinned/unsaved or uncertain tabs by default; handle partial closing and offer restore. No silent tab closes. Parse OneTab pipe text, Session Buddy JSON/CSV, and Toby JSON with bounded size, malformed-entry feedback, safe URLs, dedup and pinned output.
- Gates 2/4/5: imports, immediate pause, durable frame/index deletion in <500 ms target, recover and restore after sweep; popup screenshots/profile.

## Epic 4 — Reliability, privacy evidence and release

### T-11 · Prune/recovery/portable backups/zero-network proof
- Best-effort maintenance every six hours, prune in groups of five, age/size/pin policy, temporary generation cleanup and IDB/OPFS reconciliation. Optional local weekly metadata backup <500 KiB target and explicit timelapse exports. Be clear what blur does and doesn't protect; validate imports as untrusted input.
- Gate 4/7: extension-attributable outbound detection across page/worker lifecycles, deterministic loopback-only fixtures and a deliberately failing negative control, crash during compaction, 500-frame heap slope soak. Test storage intact after crash before retry. CI summary: external extension traffic, orphan count, crash recovery, heap delta; don't log browsing data or claim the browser never uses the Internet.

### T-12 · Interactive demo and reproducible releases
- Same Svelte overview in zero-install site with 4 authored sample reels/sprites, <1.2 MB total target, theater lazy. Publish evidence-backed comparison pages for Toby, OneTab/Session Buddy, Dayflow on Windows, and Better History/TraceMind, with policy and verify-local guide. No blanket claims about competitor behavior.
- Five 1280×800 screenshots, silent 15s clip, AMO reproducibility docs, Firefox source ZIP rebuild in clean container, tag-only CycloneDX SBOM. Validate Lighthouse 98+ target across categories on pinned runner and check desktop/mobile; get store-specific assent before submitting Chrome Web Store, AMO or Edge Add-ons. Gates 1 and 6.

## Epic 5 — Hardening, assets and capture correctness

### T-13 · Untrusted page data and extension boundaries
- Parse navigation and import URLs once; allow only absolute HTTP(S), reject embedded credentials, and avoid retaining sensitive anchors or query values. Text-fragment hints are opt-in, minimized, bounded and never appended to a URL with credentials or token-like fragment data.
- Render page-derived data and search highlights as escaped text nodes. Validate exact message shapes and trusted sender context for each operation; content scripts cannot delete data, export, or change policy. Centralize unsafe-sink checks and keep strict CSP.
- Inspect the lint report and synthetic malformed-input/authorization fixtures. Gates 1/2/4: strict build, URL and message invariants, inert rendering in an isolated browser profile.
- [Chrome extension CSP](https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy).

### T-14 · Offline site icons
- Start with deterministic local monograms on all browsers. Never dereference a remote favicon or call a third-party icon proxy, including during import or on cache misses. Chromium's browser-local favicon endpoint is an optional enhancement only after no-network behavior is verified; no Firefox permission or policy weakening.
- Bound any later rasterized local icon cache to one per registrable scope with byte and entry caps, expiry, and eviction. No raw page-supplied SVG in extension UI; bounded bitmap cache and release on teardown.
- Inspect using offline DevTools and gate artifacts. Gates 3/4/5: cold and warm caches, imported domains with no icons, decode failures and zero extension-attributable external image requests.
- [Chrome favicon API guide](https://developer.chrome.com/docs/extensions/how-to/ui/favicons).

### T-15 · Crash-safe migrations
- Before requesting an IndexedDB version upgrade, coordinate writers and finalize a local recovery snapshot. Inside the upgrade transaction use transaction-scoped IDB operations only; don't await OPFS. Prefer additive changes or copy/verify/swap; never delete and recreate a user store as recovery.
- Test version fixtures, blocked upgrades, concurrent readers, injected failure, record and pinned-frame parity, and restart recovery. Put rescue export/retry in the storage diagnostic screen. Keep snapshots local, time-bounded, and visible to users.
- Gate 3: run Chromium upgrade and rollback fixtures on Linux and Windows. Inspect the version and recovery artifact, with no real user data in CI.

### T-16 · Multi-window, zoom and capture hygiene
- Require the active, focused normal window and verify tab/window identity immediately before and after capture. Pass the explicit window ID. Skip popups, private windows, tiny or unknown windows. Keep dedup state per window/tab/navigation.
- Store finite, bounded CSS viewport, zoom, DPR and scroll ratios; prefer a safe fragment when opted in and otherwise reapply the ratio against the new scroll extent. Keep fixture tests separate from physical Windows mixed-DPI acceptance.
- Gate 4: two normal windows and popup exclusion, independent dedup, zoom/resize replay and jump-back within the agreed tolerance. Inspect sanitized diagnostics; no sensitive URLs in logs.

## Epic 6 — Accessibility, future interfaces and supply chain

### T-17 · Keyboard, accessibility and localization
- Typed browser i18n with shared English keys and demo fallback. Check key parity, direction-aware CSS, long strings, and reduced motion. Respect focused inputs, provide remapping or an off switch for single-character shortcuts, and avoid focus traps.
- Use native seek controls where practical; expose spoken timestamps and support keyboard-only search, scrub, pin and jump-back. Measure axe findings separately from manual WCAG assessment.
- Gates 2/4/6: locale parity, keyboard E2E, light/dark plus pseudo-localized screenshots and axe report; manually inspect focus order and screen-reader announcements.

### T-18 · Optional local summarization and companion contracts
- Keep deterministic titles offline by default. Feature-detect on-device summarization only after opt-in; disclose browser-managed model downloads separately. Pass minimal titles/headings, never raw pixels. Keep the versioned browser/desktop event contract independent of transports; validate bounds, payload version and provenance, never auto-navigate deep links.
- Ollama and native messaging are future explicit opt-ins. A loopback adapter would require a separate trust-boundary and CSP review, minimal host permissions and exact prompt preview. Do not loosen default CSP or add network/native access now.
- T-18A implements only the pure companion event decoder: compact v1 JSON from an expected browser or desktop role, with a 256-byte cap, session lifecycle kinds, and bounded elapsed time. No URLs, free text, pixels, wall-clock time, transport, or peer authentication. No existing runtime uses it; independent future adapters must establish the expected peer and review privacy before connecting it.
- Gates 2/4: missing/downloadable/error summarizer fallbacks, mixed synthetic contract fixtures and unchanged zero-network behavior with optional features off.
- [Chrome on-device AI](https://developer.chrome.com/docs/ai/built-in) · [Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging).

**Firefox store identity:** `earlier@shivammahajan.com` is the release manifest ID. A developer build with a different ID has separate local storage; do not expect an automatic migration. The ID configuration is not AMO signing, approval, or publication.

### T-19 · Dependency governance and reproducible store artifacts
- Generate third-party notices from shipped dependencies. Parse SPDX expressions and require review for unknown terms, exceptions, bundled copyleft and MPL secondary-license restrictions; a license label alone is not an approval. Check the exact Mediabunny package before adoption and preserve its upstream notices.
- Run production dependency audit and review high/critical findings. Pin Actions and use least-privilege jobs. On release tags generate CycloneDX SBOM and SHA-256 ZIP checksums, and rebuild Firefox from the source archive with only the declared install phase using network.
- Gate 8: synthetic incompatible/NOASSERTION package failures, SBOM validation, hash readback and clean Firefox rebuild. Store uploads are out of scope until credentials and platform-specific draft semantics are verified; no automatic publishing.
- [Mozilla MPL FAQ](https://www.mozilla.org/en-US/MPL/2.0/FAQ/) · [AMO source submissions](https://extensionworkshop.com/documentation/publish/source-code-submission/) · [CycloneDX](https://cyclonedx.org/).

## Epic 7 — v0.1 review closure and v0.2 feasibility

The review branch is [draft #34](https://github.com/smresponsibilities/Earlier/pull/34).
The earlier review baseline `b9cb0bf469866a4bbf27ef548be6f5c7899cd609` passed all ten
hosted workflows, including [native Chromium one-click save and policy denial](https://github.com/smresponsibilities/Earlier/actions/runs/50495296334).
That evidence is for the baseline only. Judge subsequent changes against the exact
review head, not that run, and never infer physical hardware or store sign-off.

| Ticket | Review scope | Exit evidence |
| --- | --- | --- |
| T-20 · Capture policy and popup truthfulness | Consistent protected URL decisions; informative state before a click; clock-rollback-safe throttle. | Synthetic policy and throttle tests; native denied attempt leaves zero frames. |
| T-21 · Real-save continuity and visual craft | Group eligible same-origin saves; keyboard play/scrub; shared light/dark styling. | Independent real toolbar saves can be reviewed as a reel without IDB seeding; separate Split/Merge and WebM receipts. |
| T-22 · CI acceptance and accessibility | Native and packaged evidence, pixel and layout checks, accessibility and reduced motion, retained failure logs. | Exact-head receipt and visual artifacts; distinguish Linux native, Windows native, Windows packaged, and physical Windows. Mark unexercised scenarios explicitly. |
| T-23 · Bounded foreground session (v0.2) | Synthetic lifetime probe and offline scheduler; no live timer, extra permissions, or background storage. | Grant observation alone does not prove the browser targets the chosen tab. See [foreground auto-capture](foreground-auto-capture.md). |
| T-24 · Merge and cleanup | Consolidate this draft after owner review; only then review superseded drafts #31–#33. | Reviewed exact head, main CI, and independent confirmation before closing superseded work. |
| T-25 · Release readiness | Owner's physical Windows run; reproducible store packages and release artifacts. | Exact-SHA manual receipt and separate authorization before tag, Pages, or store changes. |

## Epic 8 — v0.1 cleanup, core wiring, and Rewind auto-capture

Full execution specifications, file boundaries, and acceptance gates live in [next engineering tickets](tickets-next.md). Work one ticket at a time against `main` and prove user-facing browser flows, not only isolated harnesses.

| Ticket | Scope | Exit evidence |
| --- | --- | --- |
| T-26 · Branch cleanup, drop `tabGroups`, toolchain alignment | Land or close unmerged fix branches, remove unused `tabGroups`, fix lint warnings, align Node version, refresh `T-25` receipt. | Clean `origin/main` branch list, zero warnings on `pnpm check:all`, exact-SHA `release:packages -- --compare` receipt. |
| T-27 · Privacy disclosure, demo completion, physical Windows sign-off | Add public Privacy Policy and Verify Locally pages to `apps/demo-site` and complete physical Windows Chrome/Edge/Firefox smoke. | Sub-1.2 MB demo build with privacy route; signed physical receipt with no `NOT RUN` rows. |
| T-28 · Cross-day BM25 search and shard sync | Read `search_shards`/`search_deltas` across months in Overview and sync edits, pins, groups, and backup restores. | Cross-day and `pinned:true` search work across restarts and after metadata backup import. |
| T-29 · Unified dHash capture pipeline and safe page metadata | Unify `manual-capture.ts` and `ImageProcessor` (`dHash` in `session` storage), decouple `foreground-offscreen.ts` from `manualBurst`, store `title`/`dpr`/`zoomFactor`. | Popup reopens still deduplicate via dHash (`<= 4`); bounded sessions survive segment renames; real titles saved. |
| T-30 · Wire `SegmentClusterer`, `TopicOrganizer`, sprites, and idle compaction | Drive Overview from `packages/core/src/chaptering.ts`, add 28-entry bitmap cache + sprite slicing, enable idle `compactMoments`. | Zero per-frame OPFS reads while hovering compacted segments; topic lanes, detours, and Standup Markdown work. |
| T-30B · Repair `T-28`/`T-29`/`T-30` runtime and CI regressions | Fix Chromium manual-save IPC (`ArrayBuffer` over `sendMessage`), `foreground-offscreen` `isExactRecord` allowlist, worker-hosted `publishReel` + `compactions/` strip path, Gate 3/4/7 scripts, and `search-sync.ts` lint. | Green CI across all workflows on `main`; real unpacked save, duplicate/save-anyway, `tabCapture`, and idle compaction verified in Chrome/Edge/Firefox. |
| T-31 · Two-tier permission model for continuous auto-capture | Add opt-in Tier 2 (`optional_host_permissions`, `alarms`, `idle`), consent/allowlist UI, and revocation shutdown; keep Tier 1 zero-host at install. | Fresh install grants zero hosts; Tier 2 requires trusted gesture and stops immediately on permission removal. |
| T-32 · Continuous multi-tab auto-capture coordinator | Background scheduler across tab switches/navigations/idle with pre/post `PolicyEngine` verification, `dHash` dedup, and `dwellMs`/`openerTabId`. | Multi-tab auto-capture pauses on idle/lock, skips unchanged views, rejects restricted/racing tabs, and emits zero outbound HTTP(S). |
| T-33 · Opt-in scoped page context extraction and jump-back | Separate opt-in `< 4 KiB` viewport text/`H1–H3`/scroll extractor excluding forms/passwords, plus `±5%` jump-back restore. | Zero execution when off; in-viewport text searchable when on; one-click jump-back restores scroll within `±5%`. |
| T-34 · Continuous day scrubber, Theater mode, and full-day Rewind UI | Full 24h drag scrubber, sequential full-day Theater playback across idle gaps, `SegmentEditor` domain hiding, side-panel layout. | Smooth full-day scrub and `2x/4x/8x/16x` playback with context bar and accessible keyboard controls. |
| T-35 · Automated 6h maintenance, compaction, and safe per-frame redaction | Alarm-driven maintenance, safe decode/re-encode redaction when deleting from compacted reels, optional raw reclamation, Storage Health drawer. | Zero deleted-frame pixels remain in compacted reels/sprites after forget/wipe; crash and 500-frame soak gates pass. |
| T-36 · Popup Svelte 5 rewrite, Tab Restore, Local AI, Accessibility | Svelte 5 popup refactor, confirmed window restore/sweep (`T-10`), opt-in local summary (`T-18`), i18n keys and `axe-core` audit (`T-17`). | `< 25 KiB` Svelte popup, safe restore/sweep, text-only optional AI summary, zero critical/serious `axe-core` issues. |
| T-36B · Repair `T-32`/`T-33`/`T-35` runtime defects and finish `T-36` | Pass `ensureSegment` + propagate `{ error }` in Tier 2 writes, expose post-onboarding Tier 2 controls, check viewport bounds in `pageContextScript`, decode raw-reclaimed frames across thumbnails/Recovery/WebM export, finish Welcome/Overview i18n, fix `build:chrome` clean-output race, commit and clean logs. | Real Tier 2 captures persist in IDB/OPFS; raw-reclaimed segments render/export cleanly; clean `pnpm check:all` + CI green. |
| T-37 · Full step-by-step E2E user verification | Baseline walkthrough + synthetic fast-forward scaffolding (`t37-user-walkthrough.mjs`, `t37-fastforward-day.mjs`) uncovering compaction/sweep fixes. | Replaced synthetic-seeded fast-forward claims with **T-37B**..**T-37F** before sign-off. |
| T-37B · Auto-capture fidelity (`5s`/`10s`, SPA/scroll, in-app UI, idle compaction) | Deliver real sub-30s active cadence below Chrome's 30s alarm floor, SPA `info.url` + scroll settle, scoped path toggle, Overview/Popup Tier 2 UI, and background idle compaction. | Active `5s`/`10s` capture + SPA/scroll settle + background WebM compaction verified without leaving `welcome.html`. |
| T-37C · Rewind-style continuous Video-Player Timeline UI | Replace card-list + narrow ribbon strip in `Overview.svelte` with a hero full-day Video Player, continuous hover-filmstrip scrub bar, chapter markers, and `Space`/`J`/`K`/`L` transport. | Smooth cross-segment/reel video scrubbing with hover thumbnails, `<= 28` bitmaps, and `axe-core` clean responsive panels. |
| T-37D · Real auto-capture CI matrix (Chrome, Edge & Firefox) | Grant genuine `optional_host_permissions` + `alarms` + `idle` via native prompt in CI; drive real multi-tab `captureVisibleTab`, `dHash`, `verifyAfterCapture`, pause, and zero-network checks. | Green Chrome, Edge, and Firefox CI runs using 100% genuine browser captures and zero synthetic blobs. |
| T-37E · CI & local 24h+ real-capture multi-persona fast-forward | Capture live browser pixels for `Alex`, `Maya`, and `Sam`, age genuine captured segment timestamps across 24h+ / midnight / `35d` prune, and verify Video Player + compaction + redaction + `>12` Tab Sweep. | Multi-persona full-day replay passes in CI and locally using genuine `captureVisibleTab` frames (zero `putBatch` seeding). |
| T-37F · Local physical browser verification & live capture soak | One-command `pnpm smoke:local-capture` + updated `docs/e2e-verification-runbook.md` covering physical Chrome/Edge/Firefox load, 10m+ live capture soak, idle/lock, and Windows Save As hold. | Signed local receipts (`PASS`) across Chrome, Edge, and Firefox with stable heap/bitmap counts and zero console errors. |
| T-38 · Release sign-off, Pages demo deploy, store launch | Reconcile `docs/t25-release-readiness.md` on final `HEAD` (gated on `T-37B`..`T-37F`), deploy `apps/demo-site` Pages routes, tag `v0.1.0` on owner approval, submit Chrome/Edge/Firefox packages + AMO sources. | Live Pages privacy/verify routes, verified `launch-evidence.yml` `SHA256SUMS`, and store submissions matching disclosures. |
| T-39 · Optional v0.2 local companion & LLM bridge | Post-v0.1 security/CSP review and opt-in bridge for `companion-events.ts` (`source: 'desktop'`) and/or consented local Ollama text-only summaries. | `connect-src 'none'` preserved when disabled; authenticated loopback contract and synchronized deletion verified. |

## Local AI and companion boundaries

`packages/core/src/companion-events.ts` is a schema-validated, transport-free event contract (v1). It ships as a foundation only: nothing in the extension sends or receives companion events, and the manifest CSP keeps `connect-src 'none'`, so no network destination exists. Wiring a local companion/Ollama integration requires a dedicated CSP and permission review before `connect-src` changes; until then the contract stays dormant and covered by unit tests.

## CI, scripts and sequencing

| Gate | Evidence | Commands |
| --- | --- | --- |
| 1 | Linux + Windows, frozen dependencies, lint/typecheck, three outputs, Firefox packaging and manifest diff | `pnpm check:all`, `pnpm build:chrome`, `pnpm build:edge`, `pnpm build:firefox`, `pnpm zip:firefox` |
| 2 | Deterministic pure core and generated fixture imagery | `pnpm test:unit`, `pnpm inspect:dhash`, `pnpm inspect:segments` |
| 3 | Real Chromium media/OPFS on Linux + Windows, preserved test artifacts | `pnpm test:browser-media`, `pnpm inspect:compression` |
| 4 | Playwright bundled Chromium MV3 persistent context, Linux + Windows | `pnpm test:e2e:chromium`, `pnpm test:e2e:ui` |
| 5 | Firefox WebDriver BiDi + verified `installExtension`, Linux | `pnpm test:e2e:firefox` |
| 6 | Screenshots/visual review, tagged fixture manifests | Browser-specific visual suites |
| 7 | Crash, soak, privacy and integrity reports | Dedicated privacy/recovery job |
| 8 | Dependency license/audit review, SBOM and release reproducibility | `gate-8-supply-chain.yml` |

Days 1–3: T-01/02/03; Days 4–6: T-04/05 and gesture-only T-07 + thin T-09, then 48 hours of deliberate dogfooding; Days 7–10: T-06/08/09/10; Days 11–14: T-11/12, privacy review, evidence and launch readiness. No deadline is promised. T-01 establishes Gate 1 and starts Gate 2; later commands belong to their tickets.

### Primary references

- [WXT unit tooling](https://wxt.dev/guide/essentials/unit-testing), [Chrome extensions reference](https://developer.chrome.com/docs/extensions/reference/api), [Chrome policy update](https://developer.chrome.com/blog/cws-policy-updates-2026).
- [Chrome tabs](https://developer.chrome.com/docs/extensions/reference/api/tabs), [Firefox captureVisibleTab](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/tabs/captureVisibleTab), [offscreen](https://developer.chrome.com/docs/extensions/reference/api/offscreen), [storage](https://developer.chrome.com/docs/extensions/reference/api/storage), [history](https://developer.chrome.com/docs/extensions/reference/api/history).
- [Sync file handles](https://developer.mozilla.org/en-US/docs/Web/API/FileSystemSyncAccessHandle), [Mediabunny](https://mediabunny.dev/), [source](https://github.com/Vanilagy/mediabunny), [WebCodecs](https://developer.mozilla.org/en-US/docs/Web/API/WebCodecs_API), [VideoEncoder](https://developer.mozilla.org/en-US/docs/Web/API/VideoEncoder).
- [Playwright extension tests](https://playwright.dev/docs/chrome-extensions), [WebdriverIO Web Extensions](https://webdriver.io/docs/extension-testing/web-extensions), [Vitest Browser Mode](https://vitest.dev/guide/browser/), [Vitest Playwright provider](https://vitest.dev/config/browser/playwright).
