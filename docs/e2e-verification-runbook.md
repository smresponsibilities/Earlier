# Earlier end-to-end verification runbook (T-37)

This is the literal, zero-assumption checklist for verifying every user flow on
physical Chrome, Edge, and Firefox. Follow the steps in order, record the exact
SHA, browser version, and PASS/FAIL for every row, and fix any failure before
closing T-37. Companion evidence for the automated portions lives in
`docs/t37-walkthrough-receipt.md` (raw JSON outputs in `tests/artifacts/smoke/`).

**Rules.**

- Start from a clean `main` checkout: `git status` must be clean before Step 0.
- Use the local synthetic fixture server for browsing (Step 1.1). Never browse
  real private accounts during acceptance.
- Record observations without personal data. A row may only be marked PASS when
  the expected outcome was observed on that exact browser build and commit.
- Do not mark PASS automatically, and do not interpret a green CI workflow as a
  physical PASS.

## Step 0 — Clean build, static checks, reproducible artifacts

| # | Action | Expected | Evidence cell |
|---|---|---|---|
| 0.1 | `git rev-parse HEAD` | exact commit SHA, clean `git status` | |
| 0.2 | `pnpm install --frozen-lockfile` | installs with no lockfile drift | |
| 0.3 | `pnpm check:all` | 0 oxlint warnings/errors; 0 svelte-check errors/warnings; core+extension unit tests pass; chrome/edge/firefox/demo builds succeed; `check-build.mjs` passes (incl. popup HTML+JS ≤ 25 KiB gzip); Firefox ZIP built | |
| 0.4 | `pnpm release:packages -- --compare --expected-sha $(git rev-parse HEAD)` | identical build-tree and manifest SHA-256 across two clean `git archive` exports | |
| 0.5 | `gh run list --commit $(git rev-parse HEAD)` | every GitHub Actions workflow green on that SHA | |

## Step 1 — Build and load the extension into real browsers (no Playwright mocks)

| # | Action | Expected | Chrome | Edge | Firefox |
|---|---|---|---|---|---|
| 1.1 | `node scripts/smoke/windows-fixture-server.mjs` (or `scripts/smoke/run-windows-smoke.ps1 -ExpectedSha <HEAD>`) | loopback `http://127.0.0.1:<port>/` URL noted | | | |
| 1.2 | Extensions page → Developer mode → **Load unpacked** `apps/extension/.output/<browser>-mv3` | zero install errors | `chrome://extensions` | `edge://extensions` | `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on...** → `.output/firefox-mv3/manifest.json` |
| 1.3 | Inspect the service worker / background console | zero console errors | | | extension ID `earlier@shivammahajan.com`; **Inspect** shows zero errors |
| 1.4 | Toolbar menu → **Pin** Earlier | pinned; toolbar icon visible | | | |

## Step 2 — Onboarding, sample timeline, exclusions, optional History

| # | Action | Expected |
|---|---|---|
| 2.1 | Fresh install | `welcome.html` opens once; **zero** frames or permissions captured before setup completes |
| 2.2 | Step 1 (Preview): scrub the 12-frame sample strip with mouse AND keyboard (`Tab` to slider, `ArrowLeft`/`ArrowRight`) | frame indicator updates 1..12 |
| 2.3 | Step 2 (History): **Allow history and preview** → **Deny** the native prompt first | UI reports denial gracefully and stays usable |
| 2.4 | **Allow** on synthetic fixture visits → day counts appear → skip or import → **Next** | preview populated from fixture visits only |
| 2.5 | Step 3 (Privacy): add exclusion `127.0.0.1` (or `blocked.test`); test invalid input; pick retention 7/14/30 → **Next** | invalid input rejected with the domain-format message |
| 2.6 | Step 4 (Launch): **Start Visual Timeline** → **Open full overview** | Overview loads with zero errors |
| 2.7 | History revocation (where granted) → reopen Overview | imported visits disappear immediately; saved screenshots remain intact |

## Step 3 — Tier 1 Manual Save, dHash dedup, Save anyway, policy denial

| # | Action | Expected |
|---|---|---|
| 3.1 | Open fixture `/article` → click the Earlier toolbar icon | status pill `Ready for manual saves`; domain matches |
| 3.2 | Click **Save current tab** | `Screenshot saved in this browser.`; thumbnail renders; **Open in Overview** appears; no automatic second screenshot |
| 3.3 | Without scrolling, click **Save current tab** again | `Already saved. This view hasn’t changed.` and **Save anyway** appears |
| 3.4 | Close popup (`Esc`), reopen, click **Save current tab** | session dHash STILL reports duplicate (only 1 WebP saved) |
| 3.5 | Click **Save anyway** | second frame saves (`2 moments` in Overview) |
| 3.6 | Scroll >40% on `/article`, reopen popup, **Save current tab** | new distinct frame (`3 moments`) |
| 3.7 | Fixture `/login` and `/checkout`, click Save | `Protected page (cannot save)`; 0 frames written |
| 3.8 | Incognito/InPrivate/Private window | extension does not capture (`incognito: not_allowed`) |
| 3.9 | `chrome://settings` / `edge://settings` / `about:config` | popup shows `No eligible web tab`; 0 frames |
| 3.10 | The excluded domain (or **Exclude this site**) | `Excluded site`; 0 frames |

## Step 4 — Bounded Tab Capture (`tabCapture`, Chrome & Edge only)

| # | Action | Expected |
|---|---|---|
| 4.1 | Allowed fixture tab → popup → **Allow tab capture** → accept native prompt | permission granted; nothing records yet |
| 4.2 | Fresh tab with the fixture (new per-tab grant) → **Start 10-minute tab session** | badge `REC`; `Recording this tab · X / 30 frames · MM:SS left`; scrolled frames save at ≥ 5 s intervals; static views skip via dHash |
| 4.3 | Rename the running segment in Overview (another window) | live rename does not split or orphan frames |
| 4.4 | Switch tabs or navigate within the tab | recording stops immediately; `REC` cleared |
| 4.5 | Fresh session → close/restart the browser | recording does NOT auto-resume |
| 4.6 | Firefox | never shows `tabCapture` UI (`manifest.json` omits it) |

## Step 5 — Tier 2 opt-in continuous auto-capture

| # | Action | Expected |
|---|---|---|
| 5.1 | **Auto-Capture Consent & Guardrails** left OFF; switch tabs | zero background captures |
| 5.2 | Enable Tier 2 via trusted click; accept the host-permission prompt | site access granted; alarms/idle optional permissions in use |
| 5.3 | **Allowlist-only** with one test domain; browse a second allowed domain | only the allowlisted domain captures; then back to blocklist mode |
| 5.4 | Browse 5 allowed tabs/pages for 60+ seconds (scroll + pause) | captures on settle (~900 ms) and periodic cadence; static views dedup; badge reflects active/paused/blocked |
| 5.5 | `/login`, `/checkout`, excluded domain, Incognito/Private | 0 frames for all |
| 5.6 | Idle/lock pause | capture stops while idle/locked; resumes when active |
| 5.7 | Popup **Pause 15 min / 1 hour / today / Resume** | stops immediately on pause; resumes on click |
| 5.8 | Revoke site access in the extensions page | Tier 2 OFF immediately; alarms cleared; badge cleared |

## Step 6 — Opt-in scoped page-context extraction and jump-back

| # | Action | Expected |
|---|---|---|
| 6.1 | "Index visible page text & scroll position" OFF → capture | `search_shards`: `visibleText`/`headings` empty |
| 6.2 | Toggle ON → article fixture with `SECRET_FORM_VALUE` input, password input, `<h2>Target Section</h2>`, unique mid-page text → scroll ~55% → capture | context stored with the frame |
| 6.3 | Search the unique mid-page phrase | frame matches with highlighted snippet |
| 6.4 | Search `SECRET_FORM_VALUE` | 0 results (form/input/password fields excluded) |
| 6.5 | **Jump back to moment** | page opens and scrolls within ±5% of the captured offset |

## Step 7 — Overview timeline, cross-day search, topic lanes, Theater, edits

| # | Action | Expected |
|---|---|---|
| 7.1 | Overview | captured page titles (not bare hostnames); real `dpr`/`zoomFactor` in IDB |
| 7.2 | Cross-day search: page title, custom label, `domain:127.0.0.1`, `after:YYYY-MM-DD before:YYYY-MM-DD`, `pinned:true`, `bucket:"Coding & Docs"` | each query returns the expected rows |
| 7.3 | Click a result from another day | Overview switches to that day AND selects the exact matching moment |
| 7.4 | Switch **Timeline** ↔ **Organized** | 6 buckets (Coding & Docs, Research, Design, Shopping, Comms, Media); short Comms/Media detours collapsed; **Copy Standup Markdown** copies clean Markdown (labels, time ranges, durations, detours, bare origins; no private query/path leaks) |
| 7.5 | Continuous Day Scrubber + **Theater** at 2x/4x/8x/16x | smooth full-day scrub; sequential playback across idle gaps with banners, context bar, Jump-back; keyboard (`ArrowLeft/Right`, `Space`, `Alt+/`, `Alt+P`, `Home`, `End`); `prefers-reduced-motion: reduce` respected |
| 7.6 | Rename, Pin, Split at selected moment, Merge with next, Hide domain → reload Overview | all edits persist and immediately reflect in cross-day search (`pinned:true`, renamed label) |

## Step 8 — Idle compaction, hover sprites, safe redaction, backup & WebM export

| # | Action | Expected |
|---|---|---|
| 8.1 | Closed ≥ 12-frame segment | idle compaction runs in a worker without freezing UI; valid entries in OPFS `earlier-vault-v1/compactions/` |
| 8.2 | Hover scrub the compacted segment (DevTools) | sprite strip slices from `compactions/`; zero per-frame OPFS reads on `pointermove`; live ImageBitmap count ≤ 28 |
| 8.3 | Safe redaction/repack: delete 1 middle frame, **Forget 15m**, **Wipe domain** on compacted segments (raw reclamation enabled when active) | frame gone from Overview and cross-day search; zero pixels of the deleted frame remain in the repacked reel/sprite |
| 8.4 | **Export segment reel (.webm)** → play the file | all frames play smoothly; originals untouched |
| 8.5 | Enable "Ask where to save each file" → **Export metadata backup** → hold Save As open > 2 s → save `earlier-metadata-v1.json` | download completes after the delayed dialog |
| 8.6 | Inspect the JSON; re-import after clearing a label/pin | exclusions/labels/pins present; 0 screenshots and 0 history; matching labels/pins restore; `pinned:true` finds restored pins; unmatched IDs reported without fabricating captures |

## Step 9 — Popup recovery, Tab Restore/Sweep, Local AI, maintenance, demo, gates

| # | Action | Expected |
|---|---|---|
| 9.1 | Import sample **OneTab text**, **Session Buddy JSON/CSV**, **Toby JSON** | preview counts; malformed-entry rejection; origin-only storage |
| 9.2 | **Show active site screenshots** → scrub slider | recent saves render with `Showing X of Y recent saves.` |
| 9.3 | **Restore saved sites in a new window** (confirm when > 12 origins) | one deduplicated window opens with the shelf origins |
| 9.4 | **Preview tab sweep** → confirm | recovery record written AND verified before any tab closes; pinned, active and unidentified tabs stay open; closed count reported; restore re-opens swept origins |
| 9.5 | **Forget 15m** across a real local-midnight rollover (23:55 → 00:05) | search and Overview no longer return forgotten frames |
| 9.6 | Optional Local AI (T-18): where supported, enable **Summarize saved segments on this device** in the popup, then **Summarize segment on this device** in Overview | `Segment.aiSummary` generated from text metadata only; never runs when disabled; `connect-src 'none'` unchanged |
| 9.7 | Storage Health drawer: `estimate()`/`persist()`, **Verify & repair vault**, **Prune local screenshots** | unpinned old segments prune; pinned segments survive |
| 9.8 | Demo site: serve `apps/demo-site/dist`, click through `index.html`, `privacy.html`, `verify.html` | zero console errors; zero external HTTP(S); interactive demo scrub/pin/search work |
| 9.9 | Final gate sweep: `node scripts/network-gate/packaged.mjs`; `node scripts/capture-gate/packaged-visual.mjs`; `node scripts/compaction-gate/soak.mjs`; `node scripts/compaction-gate/crash-fixture.mjs` | zero extension-attributable outbound requests; axe-core 0 serious/critical in light/dark (plus the pseudo-locale/RTL pass); soak and crash gates pass |

## Completion

A completed verification report (committed under `docs/` or
`tests/artifacts/smoke/` without personal browsing data) records the exact
`HEAD` SHA, Node/pnpm versions, installed Chrome/Edge/Firefox versions, and an
explicit **PASS** on every step above across Chrome, Edge, and Firefox, with
zero open P0/P1 bugs and all CI workflows green on `HEAD`.

## Step 10 — T-37B..T-37F addendum: sub-30s cadence, Video Player, real-capture CI, and the local soak

These rows extend the checklist after T-37B landed. Automated coverage lives in
`.github/workflows/e2e-real-capture.yml` (T-37D), `.github/workflows/e2e-real-capture-day.yml`
(T-37E), and `pnpm smoke:local-capture` (T-37F); the rows below are the physical,
zero-assumption counterparts.

| # | Action | Expected | Chrome | Edge | Firefox |
|---|---|---|---|---|---|
| 10.1 | Overview → **Auto-capture settings & live status** → Enable → accept the browser's native permission prompt | prompt lists host origins + `alarms`/`idle`; drawer flips to "Tier 2 auto-capture is on"; badge shows `REC` | native dialog | native dialog | doorhanger Allow |
| 10.2 | Stay on one scrolling tab with cadence `5s` for 60s | distinct `dHash`-filtered frames at ~5s intervals without switching tabs; decision log records `sample alarm` + `result stored` | | | |
| 10.3 | SPA page: `history.pushState` route + title change | settled capture within ~1s of the 900ms debounce | | | |
| 10.4 | Scroll > 40% viewport on an allowed tab | 1200ms-debounced settle capture throttled to the 4s cooldown; `scrollRatio` stored | | | |
| 10.5 | Popup toggle **Store URL path (strip query & tokens)** | new frames store `origin + pathname`; off = origin-only | | | |
| 10.6 | Rename a segment and watch a transition | segment `end`/`dwellMs` flushed durably (segment row shows `end`) | | | |
| 10.7 | Leave the browser idle (or lock the OS) ≥ 15s | badge `PAUSED`, 0 new frames; resumes on activity | | | |
| 10.8 | Close Overview; keep Tier 2 running 10+ minutes; reopen Overview | closed segments compacted in the background with valid WebM reels + ≤ 80 KiB sprite strips (Storage Health shows reel-backed counts) | | | |
| 10.9 | T-37C Video Player: drag the full-day scrub bar, hover the filmstrip, chapters, Skip idle gaps toggle | hover preview shows frame + timecode + title + domain + topic chip with zero per-frame OPFS reads on compacted segments; Space/K/J/L/Arrow keys drive the transport; ≤ 28 live bitmaps | | | |
| 10.10 | Play the day at 1x–16x across raw + compacted segments | no black-frame flicker; idle-gap banners; speed selector applies instantly | | | |
| 10.11 | Export segment reel (.webm) and play it in the browser player | valid VP9 WebM handed to the browser; plays in Firefox too | | | |
| 10.12 | `pnpm smoke:local-capture -- --browser <chrome\|edge\|firefox>` | live soak completes with per-30s samples (frames, OPFS bytes, heap trend), compaction check, and `tests/artifacts/smoke/local-capture-<browser>.json`; the OPERATOR rows in the receipt are filled by hand | | | |
| 10.13 | CI sign-off on the exact SHA | `E2E Real Auto-Capture Matrix` and `E2E Real-Capture Multi-Persona Fast-Forward Day` workflows green with zero synthetic blobs and zero extension-attributable outbound requests | | | |

Rules carried over: never seed frames via `vault-worker` in any acceptance run;
the only sanctioned mutation is the documented test-only timestamp aging of
already-captured genuine frames (`ageTimestamps` in `scripts/smoke/t37-capture-lib.mjs`).





