# T‑10 popup privacy and local recovery

Earlier captures only on an authorized manual save. The popup can preview up to eight local screenshot frames for the focused site, using the latest 500 frame records. Screenshots are decoded only on demand. Pause does not enable capture; automatic capture and production compaction remain off.

The confirmation control distinguishes **Forget screenshots from the last 15 minutes**, **Wipe exact active hostname**, and **Clear the pinned recovery shelf**. Forget spans UTC day keys when needed. Screenshot deletions invoke the serialized vault worker, invalidate derived reels/strips and update search entries. They do not remove site-visit history, pinned recovery metadata or independent exports. File removal errors can leave unreferenced artifacts until vault repair. The UI does not promise disk-level erasure.

The recovery shelf accepts bounded OneTab text, Session Buddy JSON/CSV and Toby JSON. It saves at most 100 deduplicated HTTP(S) site origins, not full URLs, titles, pasted queries, paths or fragments. Preview does not save or open anything. Confirmed writes are read back under a local lock. Explicit links reopen sites; there is no batch open. One active site can also be previewed and pinned before manually closing a tab.

**Not an automatic Tab Parachute:** activeTab grants the current tab only, and there is no reliable general unsaved-page signal. The popup never closes tabs or attempts a whole-window tab inventory. This remains out of scope unless a separately reviewed consent and safe-restore approach is approved.

Test data are synthetic. Popup runtime coverage checks import preview, reload, origin minimization, cancel and shelf clear. Storage browser coverage exercises exact-host and cross-midnight erasure and search/file absence. Native swipe/keyboard toolbar interactions and popup first-paint latency are not certified by this fixture.
