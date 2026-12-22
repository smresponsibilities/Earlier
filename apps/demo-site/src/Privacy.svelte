<script lang="ts">
  import BrandMark from '../../../packages/ui/src/BrandMark.svelte';
  import '../../../packages/ui/src/tokens.css';
  import './site.css';
</script>

<main class="doc">
  <p class="eyebrow"><span class="mark"><BrandMark /></span> EARLIER</p>
  <h1>Privacy Policy</h1>
  <nav class="doc-nav" aria-label="Pages">
    <a href="./index.html">Demo</a>
    <a href="./privacy.html" aria-current="page">Privacy Policy</a>
    <a href="./verify.html">Verify Locally</a>
  </nav>
  <p>This page describes the Earlier browser extension candidate. Earlier keeps your saved screenshots, timeline metadata and preferences on your own device. There is no account, no server and no sync. Check the shipped build yourself with the <a href="./verify.html">Verify Locally</a> guide before trusting any claim here.</p>

  <h2>What is stored, and where</h2>
  <ul>
    <li>Screenshots you explicitly save, plus their segment, label, pin, timestamp and site origin, are stored in this browser profile's local storage (IndexedDB metadata and Origin Private File System media). Nothing leaves the device.</li>
    <li>Preferences (pause state, excluded sites, optional feature choices) are stored locally as well.</li>
    <li>Earlier records no screenshots by itself. Saving always starts from your explicit toolbar action or, on Chromium, from a bounded tab-capture session that you start and can always stop.</li>
  </ul>

  <h2>What Earlier never does</h2>
  <ul>
    <li>No analytics, telemetry, crash reporting, favicons from the network, remote code, CDN assets or cloud sync.</li>
    <li>Every packaged build declares a strict content security policy: <code>script-src 'self'; object-src 'self'; worker-src 'self'; connect-src 'none'</code>. Extension pages and workers cannot make network requests at all.</li>
    <li>The extension declares no host permissions. Screenshots use <code>activeTab</code>; optional features ask through their own runtime prompts.</li>
  </ul>

  <h2>Manual Save</h2>
  <p>Saving uses the <code>activeTab</code> permission: one screenshot of the visible tab is taken when you choose Save, after eligibility checks (a normal focused window, an eligible web page, policy rules and rate limits). Identical repeat saves of an unchanged view are skipped. Persisted records keep the site origin, not the exact page address. Policy presets refuse sensitive locations such as banking, checkout, password and login pages, and you can add your own excluded sites.</p>

  <h2>Optional bounded tab capture (Chromium only)</h2>
  <p>Chrome and Edge can optionally grant <code>tabCapture</code>. Granting the permission never records anything: each recording session needs a fresh, explicit Start from you, stops on navigation or visibility loss, permission revocation, expiry or when you choose Stop, and never resumes after a browser restart. Firefox remains manual-only.</p>

  <h2>Optional browser-history import</h2>
  <p>Importing visits from your browser history is separate from screenshot saving. It happens only after a native History permission grant and your explicit choice, imports at most a bounded number of visits, and keeps origins and timestamps, not page paths. Imported visits are shown as text entries and are never rendered as screenshots. Revoking the permission removes imported visits; screenshots you saved remain.</p>

  <h2>Exports</h2>
  <ul>
    <li>The metadata backup (JSON) contains site exclusions, screenshot labels and pins. It may contain private label text or excluded site names, but no screenshots and no browsing history. Labels and pins restore only when the matching captures already exist locally.</li>
    <li>The WebM reel export contains the screenshot pixels of the exported segment. Downloads leave extension storage — treat exported files as private copies.</li>
  </ul>

  <h2>Deletion</h2>
  <p>You can delete a single screenshot, delete segments, prune by age and size, forget the last 15 minutes, or wipe a site's captures entirely. Deletion removes the pixels and their metadata from the local vault. Uninstalling the extension leaves nothing on any server because there is no server.</p>

  <h2>What local really means</h2>
  <p>Local processing is not anonymity, and screenshots can contain private information on otherwise ordinary pages. Earlier's checks reduce accidental capture of sensitive locations, but what you save, export and keep is your responsibility.</p>

  <h2>Changes and questions</h2>
  <p>This candidate has no transmission declared in its data-collection permissions. The source is published at <a href="https://github.com/smresponsibilities/Earlier">github.com/smresponsibilities/Earlier</a>; security reporting is described in the repository's SECURITY file. If this page and the shipped build ever disagree, verify the build first and treat the packaged manifest as the truth.</p>

  <footer>Earlier is a local-first project. This site itself makes zero external requests.</footer>
</main>