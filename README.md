# Earlier

**A local visual timeline for finding a page you want to return to.**

Earlier is in development. The current scaffold builds for Chrome, Edge, and Firefox. It has no browsing capture, history import, host access, or external network integration. The demo scaffold can be built locally; there’s no public demo or store install yet.

[Development roadmap](docs/roadmap.md) · [Build locally](#build-and-review) · [Branding and attribution](TRADEMARKS.md) · [Security](SECURITY.md)

```text
Browser popup and demo → shared Svelte UI
                               ↓
                       pure TypeScript core
```

The capture, storage, and media pipeline is planned, not shipped. The roadmap tracks what still needs browser and privacy verification.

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

## License

Earlier’s original source code is licensed under the [GNU Affero General Public
License, version 3 only](LICENSE) (`AGPL-3.0-only`). Third-party material remains
under its own terms. The license does not grant permission to use the Earlier
name, logo, or other artwork as branding for a fork. See [branding and
attribution](TRADEMARKS.md).
