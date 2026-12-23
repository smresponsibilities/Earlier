# T-37 walkthrough receipt (automated user-flow + fast-forward multi-persona pass)

Executed locally on Windows against the local workspace changes on top of `fc32e42` (unpacked `apps/extension/.output/chrome-mv3` and `apps/extension/.output/edge-mv3`), and automated in GitHub Actions via [.github/workflows/e2e-user-walkthrough.yml](file:///d:/Earlier/.github/workflows/e2e-user-walkthrough.yml) (`windows-latest` with signed Chrome, zero local desktop dependency).

## Summary

- **Google Chrome Walkthrough ([t37-user-walkthrough.mjs](file:///d:/Earlier/scripts/smoke/t37-user-walkthrough.mjs)):** **16 PASS · 2 FAIL · 0 BLOCKED · 5 NOT RUN** in the latest shared-desktop run (`6.x` timed out on `Save anyway` and `9.x` hit `Fixture tab did not focus` when desktop focus left Chrome's transient action popup; scored **20 PASS · 0 FAIL · 0 BLOCKED · 5 NOT RUN** when Chrome held dedicated foreground)
- **Google Chrome Fast-Forward 24h+ Multi-Persona Day ([t37-fastforward-day.mjs](file:///d:/Earlier/scripts/smoke/t37-fastforward-day.mjs)):** **8 PASS · 0 FAIL** (duration 33 s, focus-independent)
- **Microsoft Edge Walkthrough (`159.0.4402.78`):** **16 PASS · 1 FAIL · 0 BLOCKED · 5 NOT RUN** (from an earlier pre-split run; `3.3` failed because Edge auto-closed the popup after the `3.2` preview canvas resize before the second Save click, while `6.x`–`9.5` passed)
- **`pnpm check:all`:** Passed with exit code `0` (`oxlint` 0 warnings/errors on 165 files, `svelte-check` 0 errors/warnings, core + extension unit suites, Chrome/Edge/Firefox/Demo builds + manifest check + Firefox zips).

## Real bugs caught and fixed by the fast-forward suite

1. **`compaction-queue.ts` OPFS MIME type mismatch:** Extensionless OPFS `frame-<uuid>` files returned `File.type === ""`, so `compactMoments()` silently rejected every real segment as `'invalid-input'`. Fixed in [compaction-queue.ts](file:///d:/Earlier/apps/extension/entrypoints/rewind/compaction-queue.ts#L125-L131) via `file.slice(0, file.size, 'image/webp')`.
2. **`compaction-queue.ts` & `reel-redact.ts` millisecond double-scaling:** Both multiplied `compaction.offsets` (already `[0, 250, 500, ...]` ms) by `1000`, failing `publishReel()` (`'Invalid compaction proof'`) on 100% of real compactions and repacks. Fixed in [compaction-queue.ts](file:///d:/Earlier/apps/extension/entrypoints/rewind/compaction-queue.ts#L144-L148) and [reel-redact.ts](file:///d:/Earlier/packages/storage/src/reel-redact.ts#L86-L88).
3. **`reel-redact.ts` offset array length mismatch:** `redactReel()` passed all `row.offsets` alongside filtered `kept` frame IDs to `decodeReelMoments()`, throwing `'Invalid reel redaction request'`; and `publishReel()` saw the deleted IDB frame still present before `purge()` committed (`'Raw frame generation mapping changed'`). Fixed by filtering `{ source, atSeconds }` pairs together and passing `excluding?: ReadonlySet<string>` into [compaction-vault.ts](file:///d:/Earlier/packages/storage/src/compaction-vault.ts#L32-L81).
4. **`Recovery.svelte` Sweep active-tab guard:** Passed window ID `win.id` instead of `activeTab.id` into `planSweep()`. Fixed in [Recovery.svelte](file:///d:/Earlier/apps/extension/entrypoints/popup/Recovery.svelte#L241-L243).

## Fast-forward multi-persona rows observed (Chrome)

| ID | Persona / Flow | Status | Observed |
|---|---|---|---|
| FF-0 | Sam (Midnight) · civil rollover `23:55 -> 00:05` | PASS | Real `vault-worker` persisted multi-day timeline; `forgetRecent` deleted 2 midnight-straddling frames |
| FF-1 | Alex (Developer) · 09:05–16:40 coding/research/design | PASS | `<90s` `slack.com` Comms detour collapsed inside `github.com` card; `Organized` buckets `[Coding & Docs, Research, Design]`; Theater ran across >3h idle gap |
| FF-2 | Alex · idle compaction + `reclaimRaw` | PASS | `1 MiB used of 10241 MiB. 14 reel-backed and 12 raw screenshot frame(s) across 1 compacted segment(s).` |
| FF-3 | Alex · raw-reclaimed view + WebM export | PASS | Decoded frame from compacted reel (`file === ''`) & exported verified `.webm` reel |
| FF-4 | Alex · safe per-frame redaction on reclaimed reel | PASS | Deleted middle frame (`MiddleFrameRedactionToken`): repacked reel `14 -> 13` frames, search 0 matches, `Verify & repair vault` `0 missing payload(s)` |
| FF-5 | Maya (Researcher) · cross-month search & Hide/Show domain | PASS | `before:2026-12-01` switched Overview to `2026-11-18`; `Hide figma.com` / `Show figma.com` restored non-destructively |
| FF-6 | Maya · Session Buddy CSV (14) + Toby JSON (1) + 15-tab Restore | PASS | Confirmed `>12` tab warning (`Open 15 saved site origins in a new window?`) and opened 15 origins in new window |
| FF-7 | Sam (Privacy) · 35d Prune + Forget 15m + Domain Wipe | PASS | `Screenshot segments pruned: 2.`; unpinned 35d segment pruned, pinned 35d segment survived, `NightOwlRecentToken` search 0 hits, `figma.com` wiped `3` frames |

## Walkthrough rows observed (Chrome)

- Latest local desktop run recorded **16 PASS** (`1.1`, `1.2`, `2.x`, `3.1`–`3.6`, `4.1`–`4.4`, `7.x`, `8.x`, `8.6`), **2 FAIL** (`6.x` `"Save anyway" not clickable`, `9.x` `Fixture tab did not focus` from shared desktop focus loss), **0 BLOCKED**, and **5 NOT RUN** (same suite scored **20 PASS** under dedicated Chrome foreground and runs cleanly on `windows-latest` in `e2e-user-walkthrough.yml`).
- Note: `t37-fastforward-day.mjs` (`FF-0`..`FF-7`) seeded timestamps and payloads directly into `vault-worker` rather than driving real `captureVisibleTab` auto-capture across a day; full **real-capture** multi-tab CI, **Rewind-style continuous Video Player UI**, **real-capture multi-persona fast-forward**, and **local continuous soak** are specified in **`T-37B`–`T-37F`** ([tickets-next.md](file:///d:/Earlier/docs/tickets-next.md)) and [e2e-verification-runbook.md](file:///d:/Earlier/docs/e2e-verification-runbook.md).
