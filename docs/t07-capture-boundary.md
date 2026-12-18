# T-07 capture boundary

The capture coordinator is deliberately not connected to a live background listener, content script, or browser capture permission. The extension still does not capture anything. The unit suite uses synthetic bytes and injected ports; it does not claim real Chromium/Firefox capture support.

The trust boundary is the future adapter: build an explicit one-shot gesture context from the browser, default capture off, invalidate on any navigation/focus/consent generation change (including leave-and-return), and supply a monotonic clock. Do not accept node/page-provided claims of foreground, trust, or consent. Resolve the focused window and active tab independently. Keep a single process-wide coordinator and persist a safe rate-limit marker if service worker restarts could create overlapping capture calls. The authorized gesture must grant only the active tab, not broad host access.

The acquisition port returns an owned byte buffer which is cleared after the attempt. The prepare port must not retain it; the commit port must discard rejected staging and call the supplied authorization check after slow staging, immediately before synchronously opening/enqueuing the durable transaction. The injected commit implementation is trusted; Unit tests do not exercise real OPFS and IndexedDB for this path.

T-08 or a separately approved integration must supply the visible informed opt-in, real active-tab/browser wiring, browser-level permission review, staged rollback and real fixture-only browser E2E. Passive hooks, page text, jump anchors, URL retention, live captures, and release work are intentionally out of scope. The bounded result diagnostics include no URLs, text, or thrown error payloads.

## Browser storage evidence

Gate 3 exercises the capture coordinator in an isolated temporary Chromium browser with an in-memory, generated canvas JPEG, WebP encoding, OPFS staging, and the real strict vault IndexedDB commit. It verifies a decodable committed frame, plus a same-URL navigation generation change during staging that deletes the staged file and leaves no committed row. It does not call browser screenshot APIs, target any user tab, or exercise Firefox. The shipped worker's current `put` API stages and commits in a single RPC; wiring it directly would leave no post-staging reauthorization boundary. Before release, introduce a bounded worker stage/commit/abort protocol and prove permission activation through a real browser-recognized gesture in isolated test profiles. Do not add broad host access as a fallback.
