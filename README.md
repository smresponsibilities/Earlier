# Earlier extension workspace

Earlier is a local-first visual timeline for screenshots you explicitly save. In an eligible tab, open the toolbar popup and select Save. Review captures in Overview, where you can search, edit, pin, or delete them. A local metadata backup restores exact-site exclusions plus labels and pins for matching captures; it does not include screenshots or history. An explicit WebM download creates a separate file on disk and does not delete saved screenshots. Optional browser history import requires a separate permission grant; browsing history entries are not screenshots. Passive capture, cloud sync, and background deletion of raw screenshots after video compaction are not enabled. This is a development build, not a published store release.

See [the ticket roadmap](docs/roadmap.md).

## Build and review

Use Node 24 and the pnpm version pinned in `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm check:all
```

This runs lint, type checks, unit tests, Chrome/Edge/Firefox MV3 and demo builds, a manifest/permission and background-size assertion, and the Firefox ZIP build. From the Firefox source ZIP, use the same frozen install followed by `pnpm build:firefox` (WXT excludes tests from that archive). Build output is in `apps/extension/.output` and `apps/demo-site/dist`.

To load the build manually, use the matching browser: the Chrome/Edge extensions page's Load unpacked action, or Firefox `about:debugging` → This Firefox → Load Temporary Add-on. Complete onboarding to configure screenshot retention and choose whether to grant history access. Hosted checks exercise builds and browser fixtures; physical toolbar and native history permission acceptance are separate.

The temporary UI name/description live in `packages/core/src/brand.ts`; the manifest equivalents live in `apps/extension/public/_locales/en/messages.json`. The unit test keeps them in sync. The Firefox extension ID is still a development ID. Choose and record the permanent AMO ID before the first store upload.

## Offline capture policy primitives (T‑02)

`pnpm test:core` exercises only synthetic inputs; `pnpm inspect:dhash` writes
`tests/artifacts/dhash-sheet.png` (identical, changed cursor, 40% scroll).
The dHash is a visual heuristic, not a privacy decision. The policy denies
unknown, inactive, unfocused and private contexts, known restricted sites and
preset sensitive paths. Presets are examples, not a guarantee that permitted
screens lack sensitive information. Exact and wildcard rules operate on
hostnames; `*.example.org` does not include its apex, and block rules win.
On manual Save the capture coordinator must supply fresh trusted context and current policy to `verifyAfterCapture` before storage; a rejection discards the buffer.
