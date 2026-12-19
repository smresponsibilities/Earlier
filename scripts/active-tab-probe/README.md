# Earlier activeTab lifetime probe (test only)

This probe is deliberately not imported by the extension, and it is not a
capture implementation. It creates a fresh browser profile, a tiny unpacked
extension whose sole permission is `activeTab`, and two synthetic loopback
pages in two tabs. It checks whether the browser exposes the tab URL field, without logging or
storing its value. It reads no user data. Once the browser-owned popup closes, it attempts one screenshot of the active synthetic fixture. Only a boolean is returned. The receipt stores no pixels or URLs.

- Fast fixture check: `node scripts/active-tab-probe/native-chromium.mjs --fixture-only`.
- Native Linux/X11 observation: install Chromium, Xvfb, xdotool, a window
  manager, and the repository's existing Playwright test tools. Run
  `xvfb-run -a sh -c 'openbox >/tmp/earlier-probe-openbox.log 2>&1 & exec node scripts/active-tab-probe/native-chromium.mjs --native'`.
  An optional `EARLIER_CHROMIUM_EXECUTABLE` selects an installed binary. Do not
  point the probe at a personal browser profile or drive the shortcut on a
  shared real desktop. There is no synthetic-action fallback.

The native action is invoked by the OS shortcut. The probe records before and
after invocation, after a short wait, with the granted tab backgrounded and
its same-origin neighbor foreground, on same- and cross-origin navigation,
after going back without a new action, and after closing a newly granted tab.
A receipt with `nativeExecuted:false` says nothing about permission lifetime.

[Chromium's activeTab documentation](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab)
describes the lifetime contract. Even a passing observation applies only to the
tested browser/build and duration; it does not show capture permission,
immutable targeting, behavior after suspend/restart, Edge/Firefox parity, or
that automatic capture is safe. `captureVisibleTab` uses a window, not a
tab ID; do not start a production capture session from this experiment.
