# T-05 local image bridge

The bridge has no capture trigger, browsing activity listener, host permission, externally connectable endpoint, passive history, or telemetry. Its synthetic runtime probe can be called only by an extension-origin context and returns image metadata, never encoded bytes. No vault frame is written by that probe. In Chrome and Edge a bundled offscreen document owns the image worker (exact manifest permission `offscreen`), and extension session dedup uses the `storage` permission across browsers. Firefox uses its event-page worker and an explicitly named event-page fallback only if construction fails; Firefox has no offscreen page or permission.

The private session cache stores at most 64 digest-to-hex-hash pairs. The digest includes the exact URL plus tab, opener and navigation IDs. It does not retain URL strings, JPEG payloads, or encoded frames. Identical scope compares against the last unique frame; a near-duplicate skips the second decode. Clearing browser extension session storage forgets the cache without touching the vault.

JPEG input is parsed from its local data URL under the existing connect-none policy, with byte and image-dimension caps. The hash comes from the 9-by-8 decode and T-02 luma algorithm; this does not claim browser internals bypass full JPEG decode. A non-duplicate is encoded as WebP at quality 0.72 with dimensions snapped to multiples of 16 and width capped at 1280. Browser-only Blob transforms may explicitly opt into JPEG 0.78 fallback. MIME is checked; PNG is never returned. No JPEG can enter the WebP-only T-04 vault.

An explicit internal staging function transfers the WebP ArrayBuffer directly to the storage client's put operation, after checking the MIME and buffer size and running a mandatory caller reauthorization callback. It is not wired into any capture or runtime message. The capture feature remains disabled.

- `node --test scripts/image-gate/test.mjs`: mock cleanup/count checks, session scoping and bound, offscreen startup coordination.
- `node scripts/image-gate/browser.mjs`: true browser codec and fixed cross-engine fixture.
- `node scripts/image-gate/chromium-extension.mjs`: local packaged Chromium round trip and restored dedup after offscreen replacement. This is not proof of service-worker suspension behavior, Edge runtime, or a packaged Firefox installation.
