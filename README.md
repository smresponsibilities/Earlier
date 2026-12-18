# Earlier extension workspace

Earlier is a local-first visual timeline for screenshots you explicitly save. In an eligible tab, open the toolbar popup and select Save. Review captures in Overview, where you can search, edit, pin, or delete them. A local metadata backup restores exact-site exclusions plus labels and pins for matching captures; it does not include screenshots or history. An explicit WebM download creates a separate file on disk and does not delete saved screenshots. Optional browser history import requires a separate permission grant; browsing history entries are not screenshots. Passive capture, cloud sync, and background deletion of raw screenshots after video compaction are not enabled. This is a development build, not a published store release.

## What works now

- **v0.1 candidate:** explicit toolbar screenshots, local Overview/search, edit/pin/delete, scoped History import, metadata JSON backup, and optional WebM export. Local exports are explicit user actions and are not cloud backups.
- **v0.2 roadmap:** passive/background capture, cloud sync, and replacing saved screenshots with compacted video are not enabled. See the [ticket roadmap](docs/roadmap.md) for remaining scope and gates.

The MV3 background handles capture requests. Chromium uses an offscreen image context; Firefox uses its event-page processing path. Screenshot payloads, metadata, and index data are persisted locally through the storage layer. The standalone demo is a different entry point with fictional reels and no real capture.

## Measured, not promised

- A single 500-frame repair fixture took 43.2 ms on hosted Ubuntu and 124 ms on hosted Windows; the reported heap slopes were 89.5 and 359 bytes/frame respectively. These are scoped measurements, not cold-start, endurance, physical-device, or percentile guarantees. See [Privacy and soak run](https://github.com/smresponsibilities/Earlier/actions/runs/50382224232) and [Launch evidence run](https://github.com/smresponsibilities/Earlier/actions/runs/50382224356).
- The [packaged Chromium network test](docs/t11-network-evidence.md) uses attributed page/worker canaries and reported zero extension-attributable external HTTP(S) requests in the exercised flows only. Firefox’s extracted source ZIP rebuilt deterministically in the recorded hosted evidence. Neither result replaces physical acceptance or store review.

## Build and review

Use Node 24 and the pnpm version pinned in `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm check:all
```

This runs lint, type checks, unit tests, Chrome/Edge/Firefox MV3 and demo builds, a manifest/permission and background-size assertion, and the Firefox ZIP build. From the Firefox source ZIP, use the same frozen install followed by `pnpm build:firefox` (WXT excludes tests from that archive). Build output is in `apps/extension/.output` and `apps/demo-site/dist`.

To load the build manually, use the matching browser: the Chrome/Edge extensions page's Load unpacked action, or Firefox `about:debugging` → This Firefox → Load Temporary Add-on. Complete onboarding to configure screenshot retention and choose whether to grant history access. Hosted checks exercise builds and browser fixtures; physical toolbar and native history permission acceptance are separate.

The UI name/description live in `packages/core/src/brand.ts`; the manifest equivalents live in `apps/extension/public/_locales/en/messages.json`. The unit test keeps them in sync. The Firefox candidate manifest uses `earlier@shivammahajan.com`. See [store listing drafts](docs/store-listing-v0.1.md) for packaging and reviewer steps.

## Release status and policies

[Public source](https://github.com/smresponsibilities/Earlier) · [License](LICENSE) · [Security](SECURITY.md) · [Trademarks](TRADEMARKS.md). No storefront publication or GitHub Pages deployment is claimed here. Physical Windows acceptance, owner store approval, signed Firefox delivery, and an externally verified Pages URL remain separate from packaging.

## Offline capture policy primitives (T‑02)

`pnpm test:core` exercises only synthetic inputs; `pnpm inspect:dhash` writes
`tests/artifacts/dhash-sheet.png` (identical, changed cursor, 40% scroll).
The dHash is a visual heuristic, not a privacy decision. The policy denies
unknown, inactive, unfocused and private contexts, known restricted sites and
preset sensitive paths. Presets are examples, not a guarantee that permitted
screens lack sensitive information. Exact and wildcard rules operate on
hostnames; `*.example.org` does not include its apex, and block rules win.
On manual Save the capture coordinator must supply fresh trusted context and current policy to `verifyAfterCapture` before storage; a rejection discards the buffer.
