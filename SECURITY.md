# Security policy

Earlier is in development and does not yet have a supported public release. Please report security issues against the current branch or exact commit. Do not put browsing history, screenshots, credentials, personal data, or real account URLs in a public issue.

## Report privately

Use [GitHub Security Advisories](https://github.com/smresponsibilities/Earlier/security/advisories) and select **Report a vulnerability** if available. If the button is unavailable, use the [maintainer’s public contact page](https://shivammahajan.com/) to ask for a private channel without sharing vulnerability details yet.

Include the commit or build, browser version and OS, the affected feature, expected versus actual behavior, and a minimal synthetic fixture if useful. For privacy problems, say whether you observed an extension-attributable network request or an unexpected local write. Please coordinate public disclosure after a fix or mitigation is available.

## Verify local handling

The current scaffold does not capture pages, import history, or integrate with an external service. For a local check, build the exact revision, load it in a clean browser profile, open DevTools for the extension page and its background worker, and inspect the Network panels while using the documented UI. Browser and page traffic are not extension traffic. Future capture-related releases will need automated outbound-request checks across extension contexts; this document does not claim that evidence exists today.
