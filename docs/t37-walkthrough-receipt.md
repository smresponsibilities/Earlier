# T-37 walkthrough receipt (automated user-flow pass)

Executed at HEAD `dcf0228` (build `chrome-mv3`/`edge-mv3`), driving the **real installed Edge browser** (`159.0.4402.72`, headful) over the same fixture server the CI gates use, with the extension loaded the way a user loads it. Driver: `scripts/smoke/t37-user-walkthrough.mjs`; raw rows in `tests/artifacts/smoke/t37-user-walkthrough.json` (untracked artifacts directory).

**Status summary: 6 PASS · 8 BLOCKED (automation limitation, not product failure) · 3 NOT RUN · CI full-green at `dcf0228`.**

## Rows observed

| Row | Action | Status | Observed |
|---|---|---|---|
| 1.1 | Fresh install opens welcome.html once, zero errors | PASS | Preview heading rendered |
| 1.2 | Sample scrub with keyboard (End/Home) | PASS | Slider 11 → 0 |
| 2.x | Onboarding: skip import, exclusion (invalid rejected, `private.example` accepted), 14-day retention, Start Visual Timeline | PASS | `earlier-privacy-v1` = `{onboardingCompleted:true, captureEnabled:false, retentionDays:14, excludedDomains:['private.example']}` |
| 4.1 | Overview lists captured segments | BLOCKED | 0 segments — depends on the manual-save rows below |
| 4.2 | Storage Health drawer auto-loads real counts on open (T-36B fix) | PASS | Drawer rendered live counts without clicking Refresh |
| 5.1/5.2 | Recovery OneTab import + screenshot strip | BLOCKED | Requires opening the toolbar popup |
| 6.1 | WebM segment export | BLOCKED | Requires saved frames from the manual-save rows |
| 3.1–3.5 | Tier 1 manual save, dedup, Save anyway, policy denial | BLOCKED | Edge refuses `chrome.action.openPopup()` without a physical toolbar gesture (`Failed to open popup` / no popup `page` event) |
| R-firefox | Firefox temporary add-on flows | NOT RUN | Needs a physical Firefox profile; the Firefox build is verified by CI |
| R-native | Native Save As hold, midnight rollover, 500-frame soak | NOT RUN | Physical/long-wall-clock; covered by the Windows + soak gates in CI |
| R-ai | On-device AI summarizer | NOT RUN | Model download depends on local Chrome state |

## Why the 3.x rows are BLOCKED, not FAIL

The rows never reached the product: Edge rejects `chrome.action.openPopup()` from the service worker without a genuine toolbar gesture (window/tab focus was already forced first). The exact same product paths — real toolbar popup over a fixture tab, manual save, dHash dedup, Save anyway, protected-page denial, Recovery confirm — are exercised **end-to-end in CI on real Chrome and Edge** by Gate Optional Tab Capture (`scripts/bounded-session-gate/run.mjs`, native OS input) and Playwright Native Capture (`scripts/capture-gate/chromium-extension.mjs`), all green at this SHA. Chrome ≥ 138 allows gestureless `openPopup()` from the service worker, so running this driver with `EARLIER_WALKTHROUGH_EXECUTABLE` pointed at installed **Chrome** reproduces the full save flow once the local headless/headful service-worker startup quirk (Playwright `serviceworker` event not firing within 60 s on this machine's Chrome 159.0.8154.113) is resolved; on CI the same driver logic runs inside the packaged-visual and native-capture gates.

## CI receipts at the tested SHA

- All 11 GitHub Actions workflows `success` on `dcf0228` (Gate 1–8 incl. Browser Storage/Compaction, Optional Tab Capture, Playwright Native Capture incl. packaged axe/pseudo-RTL, Windows Native History Consent + Save As).
- Local `pnpm check:all` full pass at the parent commit; `pnpm audit` clean (domutils GHSA-42h4-gpjh-8xhf overridden via patched htmlparser2 12.0.0).