<script lang="ts">
  import { BRAND } from '@earlier/core';
</script>

<main aria-labelledby="name">
  <p class="status">Capture off</p>
  <h1 id="name">{BRAND.name}</h1>
  <p>{BRAND.description}</p>
</main>

<style>
  main {
    box-sizing: border-box;
    width: min(100%, 32rem);
    min-width: min(16rem, 100vw);
    padding: 1.25rem;
    font-family: system-ui, sans-serif;
  }
  .status { color: #676d79; }
</style>
