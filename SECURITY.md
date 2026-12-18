# Security policy

Earlier is in development and does not yet have a supported public release. Please report security issues against the current branch or exact commit. Do not put browsing history, screenshots, credentials, personal data, or real account URLs in a public issue.

## Report privately

Use [GitHub Security Advisories](https://github.com/smresponsibilities/Earlier/security/advisories) and select **Report a vulnerability** if available. If the button is unavailable, use the [maintainer’s public contact page](https://shivammahajan.com/) to ask for a private channel without sharing vulnerability details yet.

Include the commit or build, browser version and OS, the affected feature, expected versus actual behavior, and a minimal synthetic fixture if useful. For privacy problems, say whether you observed an extension-attributable network request or an unexpected local write. Please coordinate public disclosure after a fix or mitigation is available.

## Verify local handling

Earlier saves a screenshot only after an explicit **Save** from the toolbar popup, using `activeTab`. Passive capture is not enabled. Browser History is optional: consent is separate from capture, the user chooses whether to import, and imported history records are reduced to origins and timestamps. No history permission is needed to save screenshots.

Data stays in extension storage on the device. Explicit metadata JSON exports contain exact-site exclusions and labels/pins, not screenshots or history; they may still contain private labels or site names. Explicit WebM exports create separate local files and leave the saved screenshots intact. These files are outside the extension’s origin and retention controls after download; treat them as private and delete or share them separately.

The [packaged Chromium network fixture](docs/t11-network-evidence.md) observed zero extension-attributable external HTTP(S) requests in the exercised flows. Its page and worker canaries demonstrate that both attribution lanes detect deliberate fixture traffic. This is not a blanket guarantee about all browsers, protocols, actions or future versions. To repeat the scoped check, use a disposable profile and a synthetic fixture, not a profile containing real history.
