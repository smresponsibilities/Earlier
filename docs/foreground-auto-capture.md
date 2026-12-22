# Earlier: bounded Chromium capture draft

This is an unpublished draft, not a claim of native acceptance or store
availability. Chrome/Edge declare optional `tabCapture`; installing Earlier
does not grant it or start recording. Firefox stays manual-only.

## Two-tier permission model (T-31)

- **Tier 1 (default, everything a fresh install holds).** Manual Save via
  `activeTab`, plus the opt-in per-tab bounded session via optional
  `tabCapture` on Chromium. No host permissions exist at install:
  `optional_host_permissions: ['http://*/*', 'https://*/*']` is declared in the
  manifest but only granted by an explicit runtime request.
- **Tier 2 (opt-in continuous auto-capture).** Enabled only from the
  Auto-Capture Consent & Guardrails panel in Welcome → Privacy step, on a
  trusted click that calls `browser.permissions.request` for the optional host
  origins. Preferences (cadence 5/10/30 s, allowlist-only mode, allowlist
  rules) persist in `earlier-auto-capture-v1` in `chrome.storage.local`,
  separate from the `earlier-privacy-v1` quick settings. `alarms` and `idle`
  are optional permissions consumed by the Tier 2 scheduler (T-32).
- **Fail-closed revocation.** The background listens to
  `browser.permissions.onRemoved`; any removal that touches the Tier 2 grant
  (host origins, `alarms` or `idle`) disables capture immediately, clears all
  extension alarms and resets the toolbar badge. Startup re-checks the stored
  grants the same way, so a state written outside a holding browser cannot
  keep capture alive.
- **One-click pause.** The panel can pause Tier 2 for 15 minutes, one hour, or
  until local midnight, or resume it; pause state is the same `pauseUntil`
  field the popup writes, so both surfaces agree.
- **Wipe.** The panel's delete control purges every stored capture (including
  pinned ones) and its searchable text through the vault's `forget` path;
  imported history visits and settings stay.

## Tier 2 scheduler (T-32)

- The background coordinator funnels every trigger — the cadence alarm
  (`periodInMinutes` floors at Chromium's 30-second minimum; activation,
  900 ms-settled navigation and focus events cover the finer 5/10 s
  cadences), `browser.idle` state changes, and pause changes — into one
  `sample()` that runs the shared `CaptureCoordinator`: fail-closed
  `PolicyEngine` context before `captureVisibleTab`, re-verified tab/window/
  URL/focus identity after acquire and prepare, and a final authorization
  check immediately before the durable write.
- Frames deduplicate per window+URL through the same `browser.storage.session`
  dHash ledger the manual pipeline uses (Hamming distance ≤ 4 skips), encode
  through the shared `ImageProcessor` path, and persist through a vault
  client hosted in the Chromium offscreen document (`tier2-put` relay) or the
  Firefox event page, so the MV3 service worker never touches OPFS.
- Each tab/URL transition starts a new segment and records `openerTabId` plus
  the finalized `dwellMs` in a session-scoped ledger
  (`earlier-tier2-transitions`); `PolicyEngine.decide` accepts a
  `scheduled` context as presence evidence instead of a gesture, with every
  other rule (focus, incognito, stores, sensitive routes, blocklist,
  allowlist, pause) unchanged and fail-closed.
- The badge reflects `REC`, `PAUSED` (idle/locked or paused) or clears when
  Tier 2 is off; policy and consent changes reschedule or tear down the alarm
  immediately.

## Opt-in page context and jump back (T-33)

- "Index visible page text & scroll position" is a separate popup setting,
  default off and independent of screenshot saving. When it is off, no script
  is ever injected and stored frames carry no `visibleText`, `headings` or
  `scrollRatio`.
- When it is on, an under-4 KiB self-contained helper is injected with
  `browser.scripting.executeScript` after the `PolicyEngine` accepted the
  capture (activeTab covers Manual Save; Tier 2 host grants cover scheduled
  sampling, with a minimum 4-second per-tab injection cooldown). It extracts
  the page title, up to 12 `H1–H3` headings, at most 1200 characters of
  visible viewport text (form fields, contenteditable regions, password or
  card inputs, `nav`/`footer`/`script`/`style` and their descendants are
  excluded), the normalized scroll ratio, and a safe heading anchor when one
  exists. The anchor drives no fragment navigation until a separate
  `#:~:text=` opt-in ships.
- The vault stores the sanitized `headings`, `visibleText` and `scrollRatio`
  on the frame row and indexes the text in `search_shards`, so an in-viewport
  phrase finds the exact frame with a snippet.
- "Jump back to moment" in Overview opens the stored safe origin and restores
  the captured scroll ratio with a one-shot `scripting.executeScript`
  (±5% on scrollable pages); restoring scroll requires site access, so on a
  Tier 1 install the button simply opens the page. Tracking parameters
  (`utm_*`, `fbclid`, `gclid`, …) are stripped by `stripTrackingQuery`
  wherever a canonical URL is materialized; stored URLs remain origin-only.

## Boundaries

- Manual Save remains a separate, deliberate action. A recording session
  requires a fresh explicit Start. First choose Allow tab capture and, if the
  native prompt closes the popup, reopen Earlier. Granting permission alone
  never records. Chromium shows the permission prompt when access
  has not already been granted. A browser remembering the permission does
  not remember consent to start recording. Restart requires a new explicit
  start; no automatic start, replay or resume. Stop is always available
  from the recording UI; the Chromium stop command has no default binding.
  The in-memory session expires after ten minutes and makes no more than 30
  sampling attempts, at least five seconds apart. Near-duplicate frames may
  reduce the saved count; no audio is requested.
- The acquisition target is the selected **tab**, not its original
  **document**. The Chromium tab stream can survive navigation in that tab.
  The draft intends to stop on navigation or identity ambiguity, tab/window
  or visibility loss, policy changes, permission revocation, expiry or
  offscreen loss. Acquisition may briefly overlap a navigation; guards must
  discard ambiguous frames before durable commit. This is not a guarantee
  that an intermediate browser frame was never acquired.
- The draft reuses the local offscreen document and guarded vault write.
  No standing site access, content extraction, or upload. Only the origin
  and screenshot metadata are persisted; full URLs are checked in memory. Keep the strict
  packaged CSP and record no new outbound effects.
- `captureVisibleTab` accepts a window and is unsuitable for binding timed
  recording to a chosen tab. An `activeTab`-lifetime fixture that observes
  URL metadata grants is evidence only for that browser/build and those
  observation intervals; it is not an acquisition-identity test.

## Release evidence still required

A successful package or sideload means installed, not that a native stream
was observed. Record browser version, OS, permissions and each observed
result separately. Use fresh synthetic profiles: zero frames before consent;
a real selected-tab stream after a trusted Start; wrong-tab rejection; Stop
and optional shortcut; navigation on the same and a different origin;
window/tab visibility loss; revocation; reload/restart with no resume; no
attributable HTTP(S) traffic. Signed Windows Chrome and signed Windows Edge are separate hosted lanes.
Neither can substitute for the other. These hosted receipts do not establish
physical-device behavior or store acceptance.

References: [Chrome tabCapture](https://developer.chrome.com/docs/extensions/reference/api/tabCapture)
[Chrome offscreen](https://developer.chrome.com/docs/extensions/reference/api/offscreen),
and [Chrome activeTab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab).

### Startup attestation and recovery (draft)

Chromium does not always attach a `MessageSender.documentId` to a native
action popup. The packaged popup must prove its own window is a browser action
view and provide the unique browser-reported popup document ID. The worker
independently verifies that ID on the current native popup and rejects messages
without the exact same-extension, tabless popup sender. If Chromium supplies a
sender document ID, it must also match. Other extension tabs are not popups.

A dormant optional grant is not a recording. A one-bit local crash marker is
set before touching media and cleared after successful teardown/revocation. If
it survives a worker or browser restart, the fresh worker revokes the grant;
it never restores a recording or target. The media watchdog still tears down
the stream independently of startup recovery.

Chromium separately requires a browser-minted per-tab stream grant. If
Earlier already held an activeTab grant when optional tabCapture was
approved, reopening the popup on the same tab may not upgrade that grant.
Earlier does not retarget or navigate automatically: open the page in a new
tab, invoke the toolbar again, and explicitly choose Start. A browser
refusal before any stream leaves consent dormant so the user can retry or
revoke it. The signed test exercises the pre-consent tab refusal and the
fresh-tab path separately.
