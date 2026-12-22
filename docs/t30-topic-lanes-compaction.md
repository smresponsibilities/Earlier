# Earlier T-30 · topic lanes, detours, sprite scrubbing, idle compaction

## What is in place

- **SegmentClusterer wiring.** `cluster()` in `apps/extension/entrypoints/
  rewind/model.ts` now feeds the day's moments through the core
  `SegmentClusterer` (visits carry per-origin pseudo tab identities and
  gap-to-next dwell). Short Comms/Media origin switches the clusterer
  classifies as detours collapse into the parent block (`Block.detours`)
  instead of rendering as standalone cards; long visits stay standalone.
  Persisted group/segment keys still own block boundaries, so Overview
  renames, pins, splits and merges — and the T-28 shard sync keys — survive
  unchanged.
- **TopicOrganizer drives Organized mode.** Blocks map to core `Segment`s and
  `TopicOrganizer.organize()` produces the six topic lanes (`Coding & Docs`,
  `Research`, `Design`, `Shopping`, `Comms`, `Media`), clustering similar
  segments into shared lanes. **Copy Standup Markdown** renders the lanes with
  time ranges, labels, durations, detours and bare origins only — never page
  paths.
- **Hover scrubbing without per-frame decodes.** A single bounded 28-entry
  `ImageBitmap` LRU serves both card thumbnails and the detail stage, closing
  bitmaps on eviction and on unmount. Compacted segments load their 16-tile
  WebP sprite strip once (`inspectReel()` via `inspectCompaction()` /
  `loadCompactionStrip()`) and hover scrubbing slices the cached strip — zero
  per-frame OPFS reads after the strip loads.
- **Idle compaction queue.** `rewind/compaction-queue.ts` compacts closed
  (quiet for a whole bounded-session lifetime) unpinned-or-pinned segments
  with 12–120 frames, one at a time, only while the Overview is visible. Each
  verified `compactMoments()` result publishes through `publishReel()` under
  the same AbortController; deletion and pruning pause the in-flight pass
  immediately, closing Overview stops the queue. Raw WebP frames stay intact
  for T-35 safe redaction.

## Verification performed

- Extension unit tests: 87 pass, including a new model test asserting short
  Comms detours collapse into the parent block while long ones stay
  standalone, and the pre-existing boundary test (idle/midnight/origin) still
  passes against the SegmentClusterer-backed implementation.
- svelte-check and the Gate 3 strict storage tsc: 0 errors. Full
  `pnpm check:all` passes.
- The compaction queue reuses the proven `compactMoments`/`publishReel`
  pipeline exercised by `scripts/compaction-gate/` (crash fixture, soak, and
  the `<= 80 KiB` sprite budget with `inspectReel()` verification).
