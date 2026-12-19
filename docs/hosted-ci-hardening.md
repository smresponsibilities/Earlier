# Hosted CI verification

The native Chromium capture, Windows Save As and Chrome History fixtures run
on changes to their paths and every push to main. Browser/package gates check
out the tested candidate, not the temporary pull-request merge commit. They
use only disposable profiles and synthetic sites. No release or publishing
workflow is started by this change.

Dependency installers cache the pnpm 11.25.0 **content store** by OS,
architecture and exact lockfile digest. They still run the frozen install on
every job. Pure-core and browser-storage/compaction gates that do not install
the pnpm workspace do not restore an unused cache. No node_modules or browser
profile is cached.

* Chromium Gate 4 stops the installed MV3 worker between two bridge calls
  using [CDP ServiceWorker.stopWorker](https://chromedevtools.github.io/devtools-protocol/tot/ServiceWorker/#method-stopWorker).
  It requires the exact worker's stopped and restarted events, a duplicate
  after restart, and byte-for-byte preservation of seeded IDB and OPFS data.
  It does not attempt to simulate a crash during an OPFS transaction.
* Firefox Gate 4 extends the packaged BiDi flow with a fresh install, skipped
  History permission, persistent exclusion and retention, and deletion in
  Overview. The network observation is scoped to BiDi-attributed extension
  contexts and available initiator data; one ordinary loopback visit proves
  observation is active. It is not a native Firefox History prompt test or a
  claim that BiDi can attribute every Firefox background request.
* Windows native Chrome exercises three separate decisions: deny, grant, and
  grant followed by real WebExtensions History permission removal. The
  revocation scenario verifies durable imported-history removal without
  changing a seeded OPFS screenshot. Revocation uses the supported extension
  API, not interactive Windows browser-settings UI.
* Windows Save As still checks the authentic broker, foreground hold, zero
  early write and JSON re-import. The dormant Edge UIA action route is no
  longer present; the attested Edge Downloads Hub handoff remains active.
* Gate 7 suppresses only ECONNRESET at transport teardown. The direct
  extension-page and MV3 worker failing controls and request attribution are
  unchanged.

Hosted runner results are not physical desktop or GPU acceptance.
