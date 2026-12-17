# Earlier extension workspace

Development foundation for a local visual timeline, currently built under the temporary name Daystrip Dev. No capture, content scripts, external network calls, host access, or history requests are implemented in T‑01. Optional declarations (history, and tab groups on Chromium) do not grant access. No build requests offscreen or any mandatory permission. The relevant capability tickets own the later permission requests and Chromium offscreen bridge.

See [the ticket roadmap](docs/roadmap.md).

## Build and review

Use Node 24 and the pnpm version pinned in `package.json`.

```sh
pnpm install --frozen-lockfile
pnpm check:all
```

This runs lint, type checks, unit tests, Chrome/Edge/Firefox MV3 and demo builds, a manifest/permission and background-size assertion, and the Firefox ZIP build. From the Firefox source ZIP, use the same frozen install followed by `pnpm build:firefox` (WXT excludes tests from that archive). Build output is in `apps/extension/.output` and `apps/demo-site/dist`.

To load the build manually, use the matching browser: the Chrome/Edge extensions page's Load unpacked action, or Firefox `about:debugging` → This Firefox → Load Temporary Add-on. The popup should show **Capture off**. Gate 1 runs on Linux and Windows; browser behavior and media are later gates.

The temporary UI name/description live in `packages/core/src/brand.ts`; the manifest equivalents live in `apps/extension/public/_locales/en/messages.json`. The unit test keeps them in sync. The Firefox extension ID is intentionally stable across name changes.

## Offline capture policy primitives (T‑02)

`pnpm test:core` exercises only synthetic inputs; `pnpm inspect:dhash` writes
`tests/artifacts/dhash-sheet.png` (identical, changed cursor, 40% scroll).
The dHash is a visual heuristic, not a privacy decision. The policy denies
unknown, inactive, unfocused and private contexts, known restricted sites and
preset sensitive paths. Presets are examples, not a guarantee that permitted
screens lack sensitive information. Exact and wildcard rules operate on
hostnames; `*.example.org` does not include its apex, and block rules win.
After screenshot acquisition, a future adapter must supply a fresh trusted
context and current policy to `verifyAfterCapture` before writing anything;
rejection means discard the buffer. T‑02 adds no acquisition, storage, or
browser integration.
