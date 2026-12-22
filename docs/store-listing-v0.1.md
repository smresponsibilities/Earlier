# Earlier v0.1 store listing drafts

Status: text prepared, not uploaded, signed, approved, or listed. Recheck each form against the exact candidate and approved public privacy URL before submitting. Do not publish the Pages or store links until verified. Public source: https://github.com/smresponsibilities/Earlier.

## Public privacy and verification routes

The demo Pages deployment (`.github/workflows/demo-pages.yml`, manual dispatch from `main`, artifact `apps/demo-site/dist`) serves these routes from the same source tree:

- Privacy Policy: `https://smresponsibilities.github.io/Earlier/privacy.html`
- Verify Locally guide: `https://smresponsibilities.github.io/Earlier/verify.html`
- Interactive demo: `https://smresponsibilities.github.io/Earlier/`

Run the Demo Pages workflow and verify the live routes against the exact candidate before pasting them into any store form. The build is under the 1.2 MB asset budget and the launch gate (`scripts/launch-gate/demo-media.mjs`) asserts all three pages render with zero external requests.

## Shared store copy

**Name:** Earlier

**Short description:** Save screenshots on purpose and find them again in a local visual timeline.

**Description:** Open Earlier from the toolbar and choose Save on a supported tab. Use Overview to browse, search, label, pin, or delete saved screenshots. Optional browser-history import is separate from screenshot saving; it is off until you grant History access and choose to import. Imported visits contain origins and timestamps, not saved screenshots. You can export an exclusions/labels/pins metadata file or a separate WebM reel. Earlier does not passively record tabs or sync captured data to a server.

**Single purpose (Chrome and Edge):** Help you save and rediscover screenshots that you explicitly choose to keep, in a timeline stored on your device.

**Permissions and privacy review notes:**

| Permission | Why present |
| --- | --- |
| `activeTab` | Capture only the eligible active tab after an explicit toolbar Save. No persistent host permissions. |
| `storage` | Keep extension preferences and local session state. Screenshots and timeline metadata are stored locally. |
| `offscreen` (Chrome/Edge) | Process on-device image data outside the popup; not a network feature. |
| `history` (optional) | Import only after a separate native grant and explicit choice; keep origins and timestamps, not page paths. |

Disclose local handling of screenshots, preferences and optional imported history accurately. Do not equate local processing with no data handling. Explicit local JSON and WebM downloads leave extension storage and may contain private user content. No remote code is intended; verify the exact packaged manifest and contents. Verify the live public privacy URL against the candidate before pasting into any store.

## Reviewer steps and package

1. Use Node 24 or 26 and the package-manager version pinned in the root manifest. Run `pnpm install --frozen-lockfile` and the target browser build.
2. In a disposable profile, open a synthetic HTTP(S) fixture, click the extension toolbar button, and choose **Save**. Verify one entry appears in Overview and no passive second capture occurs. Try search, pin and delete. Grant History only if testing import; use synthetic visits, then revoke the permission. Check that matching metadata restores without importing screenshots or visit history. Export a WebM and check the original screenshots are still present.
3. **Chrome Web Store:** build with `pnpm zip:chrome`; upload that package zip and complete the [Chrome privacy fields](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy). Provide actual package screenshots and the approved privacy URL.
4. **Microsoft Edge Add-ons:** build with `pnpm zip:edge`; upload that package zip. Follow [Partner Center publishing guidance](https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/publish/publish-extension), including explicit purpose, permission justifications, and privacy declarations.
5. **Firefox AMO:** use `pnpm zip:firefox` for the Firefox binary and reviewer source ZIP, with manifest ID `earlier@shivammahajan.com`. In the extracted source ZIP, run `pnpm install --frozen-lockfile` followed by `pnpm build:firefox` and compare extracted package contents. Do not require excluded test files to build the review source. See [Mozilla submission guidance](https://extensionworkshop.com/documentation/publish/submitting-an-add-on/) and review the current Firefox data-declaration requirements before publication; the candidate has no transmission in its declared data-collection permissions.

Store screenshots must come from the candidate and synthetic data. No third-party likenesses, real account views, private screenshots, or earlier draft claims.
