# T-06b deletion privacy and T-07b capture feasibility

## T-06b pre-beta gates

The synthetic browser gate proves the marker exists in the original reel and sprite, exercises the real vault's Forget Range, checks that neither old derived path is readable, repacks from surviving raw OPFS WebPs, and decodes every published survivor and scans the entire new strip. It then exercises whole-segment deletion and verifies both repacked artifact paths disappear. This is a test-only repack driver; no scheduler, new public deletion control or automatic raw purge ships here.

Before enabling production compaction or raw reclamation:

1. Run the Linux/Windows Chromium matrix for exact Delete Frame, Forget Range and Wipe Domain across multiple days and segments, including the zero-survivor and below-threshold WebP paths. All surviving images must remain readable, with order and timestamps preserved. Verify old immutable generation pointers and filenames become unreachable on restart; failed unlink must be journaled and retried rather than called complete.
2. Separate a crash before deletion commits (previous generation remains valid) from a crash after deletion commits (deleted pixels must never become readable again, even if unlink/repack is pending). Inject failure before reel flush, between reel and strip staging, before/after the strict IDB metadata commit, and between each unlink. Recovery must be repeatable and must not purge surviving originals. Compare against the latest revision when asynchronous compaction and deletion race.
3. Purge search base shards and deltas for unique synthetic deleted tokens; rerun search after reopening and inspect persisted bases/deltas. Add domain favicon cleanup once T-14 lands. Define backup policy at deletion time and disclose that user-exported files are independent copies that the extension cannot remove.
4. Keep VP9/AVC and original WebPs until verified. Do not advertise disk-level secure erasure: logical/OPFS deletion cannot control external backups or filesystem retention.

## T-07b feasibility only (not executed in this change)

v0.1 remains manual-first: Earlier organizes saved snapshots and imported visits; onboarding Start does not begin passive recording. No new permission is requested here. [Chrome documents](https://developer.chrome.com/docs/extensions/reference/api/tabs#method-captureVisibleTab) activeTab or <all_urls> for capture; [Firefox added activeTab capture in 126](https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/126). Narrow HTTP(S) patterns are an experiment, not a production assumption. API success on a restricted surface is not permission to capture it in Earlier.

- In separate disposable Chromium and Firefox profiles, run actual packaged toolbar Save on a controlled local page, and then on a local page embedding a cross-origin fixture. Use distinct builds for activeTab, narrow optional host grants, and all-URLs optional grants; record prompts, browser versions, grant state and separate browser-API outcome from policy outcome. No public browsing or external service data.
- Compare explicit permission revocation and Chromium's site-access UI change while paused at a deterministic pre-commit checkpoint. Re-read permission and navigation/focus generations before strict metadata publication. Require no OPFS/IDB/search record after denial, and no retry on policy denial. Prove that navigation invalidates activeTab where the browser contract says it does.
- Test restricted schemes, native PDF and browser stores as negative **policy** cases. Never retain test screenshots from real browsing. Verify real Firefox permission prompts separately from synthetic fixtures.
- Capture tests must show actual persisted image bytes, metadata and permitted origin-only search entries using an isolated fixture. Live browser permission changes, native history consent and cross-browser toolbar success are not proven by storage injection or by the compaction gate.
