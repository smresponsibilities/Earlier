<script lang="ts">
  import BrandMark from '../../../../packages/ui/src/BrandMark.svelte';
</script>
<main class="earlier-popup" aria-labelledby="popup-heading">
  <header class="popup-header">
    <span class="popup-mark"><BrandMark size={32} /></span>
    <div>
      <p class="popup-eyebrow">LOCAL CONTACT SHEET</p>
      <h1 id="popup-heading">Earlier</h1>
    </div>
    <a class="popup-overview" href="../rewind.html" target="_blank" rel="noopener" aria-label="Open Earlier overview">Overview <span aria-hidden="true">↗</span></a>
  </header>
  <div class="popup-context">
    <p id="popup-domain" class="popup-domain">Checking the active tab…</p>
    <p id="popup-status" class="popup-status" role="status">Checking capture settings…</p>
  </div>
  <div id="popup-manual-capture"></div>
  <section id="popup-foreground-session" class="foreground-session" aria-label="Optional tab session" hidden></section>
  <div id="popup-controls" class="popup-controls" aria-label="Capture controls"></div>
  <details class="popup-details" id="popup-recovery-drawer">
    <summary>Recovery shelf &amp; imports</summary>
    <div id="popup-recovery" class="popup-recovery"></div>
  </details>
</main>

<style>
  .foreground-session { border: 1px solid var(--border); background: var(--surface-subtle); color: var(--ink); border-radius: .65rem; padding: .7rem; margin-block: .75rem; }
  .foreground-session[hidden] { display: none; }
  .foreground-session :global(h2) { font-size: .92rem; margin: 0 0 .3rem; }
  .foreground-session :global(p) { font-size: .83rem; margin: .3rem 0; }
  .foreground-session :global(button) { margin-top: .3rem; }
  .foreground-session :global(button[hidden]) { display: none; }
  .foreground-session :global(.foreground-session-announcement) { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
</style>
