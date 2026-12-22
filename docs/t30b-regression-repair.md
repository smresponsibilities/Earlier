# T-30B · Regression repair receipt (`T-28` / `T-29` / `T-30`)

Executed against `main` in two commits on top of the audit commit `c719868`:

- `39d8997` — *T-30B: repair T-28/T-29/T-30 runtime and CI regressions* (all six audit items)
- `655633d` — *T-30B: store the sanitized page title on the frame row* (masked `T-29` defect exposed once Gate 3 Browser Storage's vitest step could run again)
- `Overview card origin fix` — *T-30B: render the origin alongside stored titles on Overview cards* (second masked `T-29` defect: once session frames carried real page titles, `title(b)` no longer fell back to the hostname and Overview cards stopped showing the origin at all, failing Gate Optional Tab Capture's real-card attestation on both `allow` scenarios; `T-29`'s done-when is titles *alongside origins*)

Docs `docs/tickets-next.md` and `docs/roadmap.md` were committed separately first (`606cbb5`). `tests/artifacts/smoke/windows-smoke-draft.md` remains untouched in the working tree per instruction.

## What was broken and how it was fixed

1. **Manual save IPC (Chromium).** `image-offscreen/main.ts` now calls `runImageWithBuffer()` and projects the result with `toImageReplyWire()`; `protocol.ts` gained `encodeBase64`/`decodeBase64`, `ImageReplyWire`, and a `projectManualImageReply()` that decodes the base64 WebP back into a real `ArrayBuffer` and checks `byteLength === metadata.bytes`. `background.ts` handles both engine branches through the same wire type and forwards `{ metadata, webp }` to the popup; the Firefox worker path is unified through `toImageReplyWire`. Dead `runImage()` was removed. `Playwright Native Capture` (signed Chrome and Edge) passes.
2. **Bounded `tabCapture` schema.** `foreground-offscreen.ts` accepts `['streamId','origin','expiresAt','segmentId','zoomFactor','title']` on `foreground-offscreen/begin`, matching what `foreground-background.ts` sends since sessions own their segment. `Gate Optional Tab Capture` passes on signed Chrome and Edge.
3. **Gate 3 / Gate 7 module servers.** `search-sync.ts` is served by `scripts/storage-gate/test.mjs` and `scripts/compaction-gate/browser.mjs`. Both gates pass on Linux and Windows.
4. **Gate 4 strict-mode locator.** The popup save buttons carry explicit classes (`.save-current`, `.save-anyway`); the gate locates `.manual-save .save-current`. During re-runs the gate also exposed two stale expectations from before the `T-28` cross-day search UI (empty state text and `.card` click target); the gate now verifies the real product (`No matching moments.`, `.result` row click through `jumpToResult`). `Gate 4 Image Bridge` passes end to end, including MV3 worker restart dedup, rename/pin/split/merge, and Forget 15m.
5. **Idle compaction and sprite scrubbing.** `compaction-queue.ts` routes reel snapshot/publication through the dedicated `compaction-vault-worker.ts` (`?worker` client with replace-on-failure, timeouts, and cancel-on-pause) because `createSyncAccessHandle()` exists only in dedicated workers. `loadCompactionStrip()` opens the vault's `compactions/` subdirectory before reading `row.sprite.id`.
6. **`T-28` leftovers.** Unused `readRequest` import removed from `search-sync.ts` (`pnpm lint`: 0 warnings, 0 errors); `jumpToResult()` selects the exact matching moment (`block.moments.findIndex(m => m.frame === row.id)`); cleared labels fall back through `edits[key]?.title || block.captured || hostname` instead of storing `""`.

**Masked `T-29` defect (found on CI re-run).** `vault-worker.ts` `putBatch` rebuilt the write draft without `title`, so frame rows never stored the sanitized page title although the searchable copy did. The draft now carries `title` (`writeFrame` already propagated it), and an empty title stays omitted on both the row and the search delta.

## Verification

- `pnpm lint`: 0 oxlint warnings/errors; extension sink checks pass.
- `pnpm typecheck` (svelte-check extension + demo): 0 errors, 0 warnings.
- `pnpm test:unit`: core 180 pass; extension 87 pass.
- `pnpm build` (chrome/edge/firefox/demo) + `pnpm check:manifest` + `pnpm zip:firefox`: pass; the built `chrome-mv3` emits the dedicated `compaction-vault-worker` chunk.
- Real-browser gates executed locally on this Windows desktop:
  - `node scripts/storage-gate/test.mjs` (Node 24, Playwright Chromium): pass, 200 writes under concurrent immutable reads.
  - `node scripts/compaction-gate/browser.mjs`: pass — verified VP9 reel, 62.9% reduction, seek p95 16.7 ms, sprite 5120×200.
  - `node scripts/image-gate/chromium-extension.mjs`: pass end to end against the built unpacked `chrome-mv3` with zero console errors and zero outbound requests.
  - `EARLIER_NATIVE_SIGNED_CHROME=1 node scripts/capture-gate/native-chromium.mjs`: pass on signed Google Chrome 159.0.8154.113 with OS-keyboard input — real `Save current tab` produced a durable row and the local popup preview canvas.
  - Signed Edge: the desktop focus attestation (`windows-edge-key.ps1` foreground check) is deterministic-flaky on this machine because the hosting app window keeps winning foreground over Edge; Chrome passed the identical check. Edge remains covered by the signed-CI matrix, which passed on `39d8997`/`655633d`.
- Harness note: `scripts/smoke/official-edge.mjs` gained an optional `EARLIER_FORCE_DSF` Chromium flag for scaled test desktops (125% Windows scaling renders DPR 1.25; the gate pins DPR 1 or 2). Unset in CI, so CI behavior is unchanged.

## CI on the final commit

`gh run list --commit 0c2ebaef0752a9c854de8ad66a88b8f9b8e2dc23` — **all workflows green** on the exact final `T-30B` commit: `Gate 1 Static and Build`, `Gate 2 Pure Core`, `Gate 3 Browser Storage`, `Gate 3 Browser Compaction`, `Gate 4 Image Bridge` (including the real-Firefox BiDi suite `scripts/image-gate/firefox-extension.mjs`), `Gate 7 Privacy and Soak`, `Gate 8 Supply Chain`, `Gate Optional Tab Capture` (signed Chrome/Edge × allow/deny + acceptance), `Playwright Native Capture` (signed Chrome/Edge), `Windows Native History Consent`, `Windows Native Save As`.

One disclosure: the `signed-edge-native-save-as` job failed once on `0c2ebae` (`native-input-failed` at the OS keystroke arm stage, `verifiedBrokerDialogCount: 0` — Windows runner UI-automation flake; the identical job passed on `655633d` and the popup/backup code is untouched by the Overview card change). `gh run rerun --failed` passed it. No code changes accompanied the rerun.

Intermediate commit results: `39d8997` was 10/11 green (only the then-masked `title` vitest failure), `655633d` was 10/11 green (the `no-real-overview-card` failure that led to the card-origin fix above).
