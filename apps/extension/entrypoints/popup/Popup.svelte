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
  <div id="popup-controls" class="popup-controls" aria-label="Capture controls"></div>
  <details class="popup-details" id="popup-recovery-drawer">
    <summary>Recovery shelf &amp; imports</summary>
    <div id="popup-recovery" class="popup-recovery"></div>
  </details>
</main>
