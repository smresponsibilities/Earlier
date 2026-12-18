# T-11B: packaged Chromium network evidence

Run `node scripts/network-gate/packaged.mjs` after building the Chrome MV3 package and installing the Gate 4 Playwright Chromium runtime. Runs only in disposable synthetic profiles.

The production package is unchanged. The fixture observes packaged Welcome (skip history), Overview open/reload, Popup pause/resume, and the actual MV3 image bridge, including a second real image reply after the disposable browser and its worker are closed and the same profile is reopened. This is restart evidence, not an MV3 idle-suspension test. Playwright can reuse MV3 Worker handles across restarts, so handle identity is not an acceptance oracle: https://playwright.dev/docs/chrome-extensions. The same Chromium BrowserContext monitor counts HTTP(S) requests attributed to an extension frame (or extension ancestor) and to Earlier's MV3 worker, separately. A non-extension tab must reach a benign loopback page without adding to either attributed total.

A separate, throwaway copy permits only the loopback test host. Its extension page and worker each request an independent test route. Each route must be observed at the loopback server, each owner must be identified correctly, and each must make the corresponding production assertion fail. This guard fails if either monitoring lane misses its deliberate violation. No production CSP or permission is weakened.

Requests to other HTTP(S) destinations are denied by a non-forwarding loopback proxy and test-specific Chromium resolution settings. Output contains counts and the tested lanes, not URLs, browsing state, headers, or captured pixels.

Scope: Chromium HTTP(S) events in the exercised lifecycle only. This is not Firefox/Edge evidence, a measurement of passive first-install boot before monitor attachment, a prolonged MV3 idle/suspend test, or proof about WebSocket/WebRTC, browser background traffic, DNS, native messages, or unexercised code paths. The synthetic bridge is not a native toolbar-capture acceptance test.
