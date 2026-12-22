# Earlier T-27 · demo privacy disclosure, verify guide, and physical receipt status

## What is in place

- `apps/demo-site` now ships three pages from one build (`pnpm build:demo`,
  vite multi-entry):
  - `index.html` — the interactive demo (unchanged behavior, plus page nav).
  - `privacy.html` — public Privacy Policy matching the storage, optional
    History, bounded Chromium capture, export and deletion disclosures in
    `docs/store-listing-v0.1.md`.
  - `verify.html` — Verify Locally guide covering the frozen install, source
    builds, the strict packaged CSP (`connect-src 'none'`), the packaged
    network gate (`node scripts/network-gate/packaged.mjs` after
    `pnpm build:chrome`), and `pnpm release:packages -- --compare`.
- `scripts/launch-gate/demo-media.mjs` serves and asserts all three pages,
  clicks through the page navigation, and fails on any external request
  observed from the site (global counter across demo, reduced-motion, mobile
  and docs contexts). It records `06-privacy.png` and `07-verify-locally.png`.
- The built demo tree is well under the 1.2 MB budget (about 83 KB total on
  the T-27 machine, measured from `pnpm build:demo` output).
- The T-12 competitor comparison pages are explicitly deferred in
  `docs/roadmap.md`; no competitor claim exists in the repository.
- Store listing drafts point at the exact Pages routes (privacy, verify,
  demo) served by `.github/workflows/demo-pages.yml`.

## Verification performed

- `pnpm --filter @earlier/demo typecheck`: 0 errors, 0 warnings.
- Page probe against the built `dist` (Playwright Chromium, loopback server
  with the same allowlist as the launch gate): three pages render, nav works
  in both directions, zero external requests, no horizontal overflow at
  390 px. Log: `tests/artifacts/t27-probe3.log`.
- The full launch gate additionally records the 15s demo MP4 and therefore
  needs ffmpeg; that ran in the Launch evidence workflow on CI and remains
  the canonical media evidence run.

## What remains (owner action)

The physical Windows receipt (`docs/v0.1-smoke-receipt.md`) is still the
owner's run: `powershell -NoProfile -File .\scripts\smoke\run-windows-smoke.ps1
-ExpectedSha <full-candidate-SHA>` on a physical desktop with Chrome, Edge and
Firefox, including the real local-midnight row and the native Save As hold.
Hosted or synthetic results cannot substitute for it, so every physical row
stays `NOT RUN` until that pass. The packaging preparation evidence at the
T-26 candidate SHA is complete (`docs/t25-release-readiness.md`).
