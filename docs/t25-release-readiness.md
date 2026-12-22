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
| Candidate SHA | `a2f0898e9c976f7ba25473e52831846d5cbf9204` (main head after the T-26 branch consolidation) |
| Machine | win32 x64, Node v26.7.0, pnpm 11.25.0, frozen lockfile install in both exports |
| Date | 2026-12-22 |
| Dual-export verdict | Two independent `git archive` exports built identical build trees, manifests and package zips for chrome, edge and firefox; the package zips are byte-identical because the zip writer uses fixed container timestamps |
| Chromium package observation | The Chrome and Edge packages are byte-identical to each other (verified by extracting and hashing both zips); one package hash covers both Chromium store uploads while each store keeps its own declaration |

| Artifact | SHA-256 |
| --- | --- |
| `earlierextension-0.1.0-chrome.zip` | `cc94a88554f4d4584a6cd18708213db55ffd68cf86d9143002ddb6d6ea6e71dc` |
| `earlierextension-0.1.0-edge.zip` | `cc94a88554f4d4584a6cd18708213db55ffd68cf86d9143002ddb6d6ea6e71dc` |
| `earlierextension-0.1.0-firefox.zip` | `f2140b1cb0d97db6fb8d14fce741152cb170a7d1ae24e5138e04f403af421772` |
| `earlierextension-0.1.0-sources.zip` | `10555b87e7559d0a8950ed7fae91ef316fecc2a458a83c650650d37ff54cf53e` |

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
   Center and AMO declarations for the exact candidate. The unused reserved
   `tabGroups` permission was removed from the manifest at the T-26
   consolidation, so no unused-permission justification is needed.
4. **Tag-time evidence.** On a `v*` tag, Launch evidence adds the dual-export
   package receipt and Gate 8 adds the validated CycloneDX 1.6 SBOM; record
   their exact run links in the final receipt before any upload.

