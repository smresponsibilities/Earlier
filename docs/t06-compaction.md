# T-06 compaction prototype

This module accepts at most 120 already-owned WebP frames along with an idle
permit. Nothing invokes it from capture or a browser alarm. No site access,
manifest permissions, browser history, or browsing-data fixtures are involved.

The media gate pins Mediabunny 1.66.8 as test tooling. The compaction module
is not wired into the extension package yet. Encoding uses WebCodecs with
16-pixel alignment, 4 fps, a two-second keyframe interval, and bounded
backpressure. Mediabunny muxes VP9 Profile 0 WebM or AVC MP4 (fast start) and
decodes first/middle/last samples for timestamp and dHash verification.
Encoder configuration and permission to start do not establish that the
hardware path ran; AV1 is deliberately not tried without a reliable hardware
signal. Retrying in software never permits unverified output. A WebP strip uses
16 sampled 320×200 tiles and is bounded to 80 KiB; failure leaves native frames.

The publication seam requires immutable staging, SHA-256 readback and an atomic
compare-and-swap over the segment revision plus frame mapping. A stale decision
discards only uncommitted media. Ambiguous commit outcomes preserve files for
reconciliation. An isolated compaction worker shares the T-04 Web Lock namespace, writes actual
OPFS files, validates ordered immutable source generations before an abortable
strict IndexedDB transaction, and reopens and rehashes the assets on inspection.
**Raw originals are never deleted by T-06.** T-04 metadata changes atomically remove affected reel pointers and then unlink
old outputs; repair sweeps orphaned compaction generations under the same lock.
Raw source reclamation and capture/UI integration remain deferred. A shared reel
would retain a forgotten frame's pixels, or lose neighbors if deleted before
redaction. Do not enable raw reclamation until per-frame reads and targeted
repacking/redaction can preserve those semantics.

Gate 3 runs the 60-frame local scrolling fixture in Chromium on Linux and
Windows, measures reduction and ten seek latencies, and uploads the sprite and
an original/decoded/5× amplified diff. The gate asserts at least 60% savings and a 50 ms seek goal on the named
fixture, not on every device or real capture. Unit tests cover publication failure and pause. The
software preference is not persisted across browser restarts in this slice.

- [Mediabunny media sources](https://mediabunny.dev/guide/media-sources)
- [Mediabunny media sinks](https://mediabunny.dev/guide/media-sinks)
- [WebCodecs VideoEncoder](https://w3c.github.io/webcodecs/#videoencoder-interface)
