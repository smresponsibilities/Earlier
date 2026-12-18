# T-11 retention and startup diagnosis
Manual pruning reads the current onboarding retention (7, 14 or 30 days) before showing the same limit in confirmation and passing it to the vault. Missing or invalid settings do not authorize deletion. The size threshold can still select a newer unpinned segment, as disclosed in confirmation. Imported visits are not changed by screenshot pruning.

Startup detects missing committed screenshot files without deleting their metadata or running retention. The six-hour throttle preserves only the previous aggregate count, never URLs, IDs or filenames. A successful subsequent reconciliation clears the diagnostic. Manual pruning also reconciles first and refuses retention if committed screenshot files are missing.

Selected segments flow through the existing strict purge transaction: it removes screenshot metadata and invalidates compaction pointers in the same transaction, then unlinks source files and invalidated reel/sprite generation after commit. Startup only unlinks unreferenced generations. No new extension permissions.
