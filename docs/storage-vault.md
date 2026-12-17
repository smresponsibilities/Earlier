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
