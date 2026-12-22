<script lang="ts">
  import BrandMark from '../../../packages/ui/src/BrandMark.svelte';
  import '../../../packages/ui/src/tokens.css';
  import './site.css';
</script>

<main class="doc">
  <p class="eyebrow"><span class="mark"><BrandMark /></span> EARLIER</p>
  <h1>Verify Earlier locally</h1>
  <nav class="doc-nav" aria-label="Pages">
    <a href="./index.html">Demo</a>
    <a href="./privacy.html">Privacy Policy</a>
    <a href="./verify.html" aria-current="page">Verify Locally</a>
  </nav>
  <p>Every privacy claim on this site is checkable on your machine from the published source. You need Node 24 or 26, the pnpm version pinned in the repository's root <code>package.json</code>, and git.</p>

  <h2>1. Get the source and install frozen</h2>
  <pre><code>git clone https://github.com/smresponsibilities/Earlier.git
cd Earlier
pnpm install --frozen-lockfile</code></pre>
  <p>The frozen lockfile means dependencies are exactly the reviewed set; nothing resolves to a newer version at install time.</p>

  <h2>2. Build the browser packages from source</h2>
  <pre><code>pnpm build:chrome
pnpm build:edge
pnpm build:firefox</code></pre>
  <p>Builds land in <code>apps/extension/.output/&lt;browser&gt;-mv3/</code>. The Firefox store submission also ships a reviewer source ZIP (<code>pnpm zip:firefox</code>); you can extract it, run <code>pnpm install --frozen-lockfile</code> and <code>pnpm build:firefox</code> inside it, and compare the rebuilt package contents with the shipped one.</p>

  <h2>3. Check the strict CSP in the built manifests</h2>
  <p>Open each built <code>manifest.json</code> and confirm the extension-pages policy is exactly <code>script-src 'self'; object-src 'self'; worker-src 'self'; connect-src 'none'</code>, that there are no host permissions, and that the only optional permissions are the ones you intend to test. <code>connect-src 'none'</code> means extension pages and workers have no network capability the browser will honor; the repository's build check (<code>pnpm check:manifest</code>) asserts this for every target automatically.</p>

  <h2>4. Observe network behavior with the packaged gate</h2>
  <pre><code>node scripts/network-gate/packaged.mjs</code></pre>
  <p>Run it after <code>pnpm build:chrome</code>. The gate loads the packaged extension in a disposable profile behind a local non-forwarding proxy, exercises extension pages and the MV3 worker against synthetic loopback fixtures only, and fails if any extension-attributable outbound HTTP(S) request is observed. Ordinary traffic from websites you browse is out of scope; the gate proves the extension itself adds none.</p>

  <h2>5. Reproducible store packages</h2>
  <pre><code>pnpm release:packages -- --compare</code></pre>
  <p>This exports the exact current commit twice into clean temporary trees, builds Chrome, Edge and Firefox store packages in both, and fails unless every build tree, manifest and package zip hash is identical. Checksums are written to <code>tests/artifacts/release/</code>. Store zips come from <code>pnpm zip:chrome</code>, <code>pnpm zip:edge</code> and <code>pnpm zip:firefox</code>.</p>

  <h2>6. Load and try it in a disposable profile</h2>
  <p>Load the unpacked build from <code>apps/extension/.output/chrome-mv3/</code> (or the Firefox equivalent) in a fresh profile, save a screenshot of a local test page, and confirm the entry appears in Overview. Grant History only with synthetic visits if you want to test import, then revoke it and confirm the imports disappear while screenshots remain.</p>

  <footer>This page is part of the demo site built by <code>pnpm build:demo</code> from the same source tree; it makes zero external requests.</footer>
</main>