# Earlier T-25 · release readiness (prep)

T-25 asks for the owner's physical Windows run plus reproducible store
packages and release artifacts, with an exact-SHA manual receipt and separate
authorization before any tag, Pages, or store change. This change prepares the
package and evidence machinery; it runs nothing against a store, publishes
nothing, and creates no tag.

## What is in place

- `pnpm zip:chrome`, `pnpm zip:edge`, `pnpm zip:firefox` produce one
  distribution zip per store target; the Firefox pass also produces the AMO
  reviewer sources zip.
- `pnpm release:packages` (scripts/release/build-store-packages.mjs) exports
  the exact `HEAD` commit with `git archive` into a clean temporary tree,
  installs from the frozen lockfile, builds and hashes all three packages, and
  writes `release-packages.md`, `release-packages.json` and
  `packages.sha256`. With `--compare` it repeats the whole pass from a second
  independent export and fails unless every build tree and manifest hash is
  identical. Package zip bytes are also compared: the container timestamps may
  differ between exports, so the reproducibility verdict is the build tree and
  manifest hashes, matching how the AMO source rebuild is judged.
- The Launch evidence workflow now builds all three package zips on every run
  and, on `v*` tags only, runs the dual-export compare and hashes the whole
  evidence bundle into `SHA256SUMS`. Gate 8 keeps producing the CycloneDX SBOM
  and license/audit evidence. No workflow publishes, uploads to a store, or
  creates a release object; pushing a tag remains a manual owner action.

## Local Windows preparation run

Recorded on the preparation machine (hosted-equivalent, **not** the physical
acceptance pass) at the exact candidate SHA below, using the dual-export
compare:

| Field | Value |
| --- | --- |
| Candidate SHA | `1d9e5e6b10df0c511037fa72cd26b0bf4b832aaa` (main head at preparation) |
| Machine | win32 x64, Node v26.7.0, pnpm 11.25.0, frozen lockfile install in both exports |
| Date | 2026-12-22 |
| Dual-export verdict | Two independent `git archive` exports built identical build trees, manifests and package zips for chrome, edge and firefox; the package zips are byte-identical because the zip writer uses fixed container timestamps |
| Chromium package observation | The Chrome and Edge packages are byte-identical to each other (verified by extracting and hashing both zips); one package hash covers both Chromium store uploads while each store keeps its own declaration |

| Artifact | SHA-256 |
| --- | --- |
| `earlierextension-0.1.0-chrome.zip` | `2755ec14b6491b09735d02ba30f7a864e86e0e73d456b9564cd6bad9a7f97318` |
| `earlierextension-0.1.0-edge.zip` | `2755ec14b6491b09735d02ba30f7a864e86e0e73d456b9564cd6bad9a7f97318` |
| `earlierextension-0.1.0-firefox.zip` | `fb40873be1d68ba963c08cb052474971c249e70f822f97cdd1c290e2721e5867` |
| `earlierextension-0.1.0-sources.zip` | `f915f18ea4519448ea8dfb894c22e41ae14893b5d788e2a497509526cda7ae89` |

Rerun `pnpm release:packages -- --compare --out <dir>` to regenerate the
receipt; artifacts stay in the git-ignored `tests/artifacts/` tree. The hashes
above belong to that exact SHA only; rebuild at any other commit and expect
different values.

## What remains before release

1. **Owner's physical Windows run.** From the candidate checkout run
   `powershell -NoProfile -File .\scripts\smoke\run-windows-smoke.ps1 -ExpectedSha <full-candidate-SHA>`
   and complete the checklist in `docs/v0.1-smoke-receipt.md`, including the
   local-midnight row on a real Windows midnight boundary. The hosted
   preparation receipts prove packaging and fixtures, not physical behavior.
2. **Separate authorization.** Tagging, Pages changes, and store uploads stay
   manual owner actions. The tag-time workflow only builds and hashes
   artifacts; it never publishes.
3. **Store-specific assent.** Complete the Chrome Web Store, Edge Partner
   Center and AMO declarations for the exact candidate, and recheck the
   reserved `tabGroups` permission question noted in
   `docs/store-listing-v0.1.md` before submission.
4. **Tag-time evidence.** On a `v*` tag, Launch evidence adds the dual-export
   package receipt and Gate 8 adds the validated CycloneDX 1.6 SBOM; record
   their exact run links in the final receipt before any upload.

