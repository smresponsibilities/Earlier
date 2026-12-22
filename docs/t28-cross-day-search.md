# Earlier T-28 · persistent cross-day search and shard sync

## What is in place

- `VaultClient`/`vault-worker` gained `{ kind: 'search'; query: string; limit? }`.
  `searchVault()` in `packages/storage/src/search-storage.ts` enumerates every
  month that holds `search_shards` or `search_deltas` content
  (`vaultMonths()`), prunes months with the query's `after:`/`before:` filters
  (`queryMonthRange()` in `packages/core/src/search.ts`), and runs BM25 over
  the merged in-memory index. The worker joins hits with the frames store so
  results carry `{ id, day, ts, score, snippet, url, title }`; hits whose
  frame row is gone are dropped, keeping the frames store authoritative.
- `SearchHit` in core now carries `day` and `title`.
- Overview metadata mutations keep the persistent index in sync, inside the
  caller's `DIRECTORY` Web Lock:
  - `saveEdit` syncs the frames under the edited block key, so custom labels
    (and their bucket classification) are searchable across days.
  - `setSegmentPin` syncs every frame of the segment so `pinned:true` works
    across days.
  - `groupFrames` re-derives labels and buckets for the regrouped frames.
  - `importMetadata` computes reconciliation deltas against the pre-restore
    state and commits them in the same transaction as the restored labels and
    pins (delta compaction runs first, still under the same lock).
- `packages/storage/src/search-sync.ts` provides the shared primitives:
  `buildShardChanges()` merges patches onto stored shard content (labels,
  pins and buckets never drop fields such as extracted text), and
  `writeShardChanges()` folds pending deltas into monthly shards when the
  per-month delta bound would be exceeded, then appends the new deltas.
- Overview search results are cross-day: typing a query lists matches from
  every stored month with title, day, time, origin and snippet; clicking a
  result opens that day and selects the moment (`jumpToResult`). The single-day
  ephemeral `SearchIndex` is gone. Imported History visits join the results in
  memory only — they are never written into `search_shards` — and the Pinned
  checkbox narrows cross-day results through the existing `pinned:` operator.
- Deleting and forgetting frames already removed shard and delta content
  through `purge()`'s `saveBase()` path; the storage-gate tests assert it.

## Verification performed

- `pnpm test:core` (node): 180 tests pass, including new coverage for hit
  `day`/`title` shape and `queryMonthRange` parsing.
- `pnpm --filter @earlier/extension test:unit`: 83 tests pass across 13 files.
- Storage tsc (gate 3 strict check) and svelte-check: 0 errors, 0 warnings.
- `scripts/storage-gate/vault.browser.test.ts` gained four real-Chromium tests:
  cross-month search with `after:`/`before:` pruning and the worker join,
  rename patches that preserve stored text, cross-month pin sync with
  import-reconciliation overrides, and full-content patches for frames with no
  stored shard content. The suite runs in the Gate 3 browser-storage workflow
  (`node scripts/storage-gate/test.mjs` and the vitest browser config).
