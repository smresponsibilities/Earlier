# Storage vault (T-04)

The dedicated worker owns OPFS sync access handles. Requests serialize per worker
and acquire the same origin-wide Web Lock before mutation or reconciliation.
Unavailable locks fail closed. There are no page or extension background
integrations yet; all gate inputs are synthetic.

A write creates a unique generation, writes, flushes, closes and checks its
size before committing strict-durability IndexedDB metadata. Reads resolve the
metadata and use getFile. A writer that stops between phases can leave orphan
files; repair removes only unreferenced generation files and reports missing or
wrong-sized committed data without silently deleting its records. Deletion
commits metadata first. This is not an atomic transaction spanning both APIs.

On quota, the writer may permanently remove the oldest eligible, nonempty
unpinned segment, then try once more. Pins and the current logical frame are
preserved. Even if the retry fails the evicted segment is not restored. If no
eligible segment exists the write stops with a storage-full error.

Gate 3 exercises Chromium on Linux and Windows. It reports 200-write p95
against the 25 ms target rather than asserting a hardware-independent promise.
The debug UI and browser integration have not shipped.

The version-1 schema records frame geometry/source and future reel and summary
fields. Settings and rules still expose no application API. The search seam
replays ordered, versioned deltas into the actual T-03 SearchIndex. A month is
compacted before exceeding 50 pending deltas. Delete and forget purge affected
months transactionally with metadata; binary unlink follows the transaction.
Batch writes stage every buffer before publishing any metadata. Relaxed
durability is opt-in for new batches; replacements use strict durability
before unlinking prior generations.

At T-07, distinguish passive collection (explicit opt-in with active user
presence) from an explicit manual capture that demands a browser gesture.
This ticket does not change T-02, acquire a permission, or enable capture.
