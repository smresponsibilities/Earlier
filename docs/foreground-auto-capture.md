# Earlier: auto-capture feasibility and release gate

Status: design only. This branch does not start automatic screenshots, add host
permissions, store a new capture opt-in, or change the first-run default.

## Product decision

Manual capture must be accepted first. Keep zero standing host permissions, no
background capture across tabs, no input monitoring, and no transfer of pixels.
The first meaningful automation after manual reliability is a bounded session
for one explicitly selected web tab. This is not always-on history.

## Browser constraint

Chromium's activeTab grant follows a browser-recognized invocation and is
temporary, not permanent site access. Leaving the granted origin or closing the
tab revokes it. captureVisibleTab targets the visible tab in a window, not a
specific tab ID; a permissive timer would therefore risk capturing the wrong tab.
A Chrome action popup closes on loss of focus, so a timer housed solely in the
popup is not a usable session while the user works on the page.

References:
- https://developer.chrome.com/docs/extensions/develop/concepts/activeTab
- https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/tabs/captureVisibleTab

## Prototype gate, not a launch commitment

1. Design a browser-owned, user-visible start/stop control with per-session
   consent, one tab/window, a short expiry and an immediately visible state.
   Prove the control and temporary grant work on stock Chrome and Edge before
   shipping. Keep Firefox manual-only unless the same behavior is proved there.
2. Before every native snapshot and again before local commit, verify the pinned
   tab, window focus, current full URL, consent generation, exclusions, pause,
   and sensitive-page policy. Stop on tab changes, navigation/identity ambiguity,
   permission loss, lock/suspend, context loss, or policy changes. No replay or
   auto-resume; explicit start again after any stop.
3. Reuse the local guarded write, rate limit and retention controls. No cloud or
   full-URL persistence. Reject empty/unavailable captures and avoid repeated
   identical frames. A persistent cue is required, with clear "Stop now" and a
   default-off first-run state.
4. Native acceptance: show exactly zero automatic rows on install, confirm a
   bounded opt-in captures only its fixture, and verify no rows after Stop,
   tab/window switch, focus/permission loss or login navigation. Run incognito,
   policy, no-network, and real Windows review; include screen recordings from
   clean test profiles only.

If no browser-grounded prototype can meet these constraints without adding
standing access or making the state invisible, keep manual capture and do not
ship a timer. Expanding permissions is outside this review.
