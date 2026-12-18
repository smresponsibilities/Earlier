<script lang="ts">
  import { reels } from './scenes';
  let reel = $state(0);
  let frame = $state(0);
  let query = $state('');
  let pinned = $state(new Set<string>());
  const shown = $derived(reels[reel] ?? reels[0]);
  const visible = $derived(reels.filter(r => [r.name,...r.notes].some(s => s.toLowerCase().includes(query.trim().toLowerCase()))));
  const sample = $derived(shown.frames[frame] ?? shown.frames[0]);
  function select(i: number) { reel = Math.max(0,i); frame = 0; }
  function move(delta: number) { frame = Math.max(0,Math.min(frame+delta,shown.frames.length-1)); }
  function pin() {
    const next = new Set(pinned);
    if (next.has(shown.id)) next.delete(shown.id); else next.add(shown.id);
    pinned = next;
  }
</script>

<main>
  <header>
    <p class="eyebrow">Earlier · interactive demo</p>
    <h1>Find the moment you saved.</h1>
    <p>Revisit the work that matters without recording every tab. This demo uses four fictional timelines. Nothing is captured or stored.</p>
  </header>
  <div class="layout">
    <aside aria-label="Sample reels">
      <label>Find a reel <input type="search" bind:value={query} placeholder="Try “layout”" /></label>
      <ul>
        {#each visible as r (r.id)}
          <li><button aria-pressed={shown.id === r.id} onclick={() => select(reels.indexOf(r))}>{r.name}{pinned.has(r.id) ? ' · Pinned' : ''}</button></li>
        {:else}
          <li>No matching sample reels.</li>
        {/each}
      </ul>
    </aside>
    <section aria-labelledby="reel-title">
      <div class="heading">
        <h2 id="reel-title">{shown.name}</h2>
        <button aria-pressed={pinned.has(shown.id)} onclick={pin}>{pinned.has(shown.id) ? 'Unpin sample' : 'Pin sample'}</button>
      </div>
      <div class="sample">
        <small>{sample[1]}</small>
        <h3>{sample[0]}</h3>
        <p>{sample[2]}</p>
        <p>{sample[3]}</p>
      </div>
      <div class="controls">
        <button onclick={() => move(-1)} disabled={frame === 0}>Previous</button>
        <label>Frame {frame+1} of {shown.frames.length}
          <input type="range" min="0" max={shown.frames.length-1} step="1" bind:value={frame} />
        </label>
        <button onclick={() => move(1)} disabled={frame === shown.frames.length-1}>Next</button>
      </div>
      <p aria-live="polite">{shown.notes[frame]}</p>
    </section>
  </div>
  <footer><a href="https://github.com/smresponsibilities/Earlier">Source and local build instructions</a></footer>
</main>
<style>
  :global(body){margin:0;background:#f5f1e8;color:#192621;font:16px/1.5 system-ui,sans-serif}
  main{max-width:64rem;margin:auto;padding:clamp(1rem,4vw,4rem)}
  header{max-width:42rem;margin-bottom:2rem}
  .eyebrow,small{letter-spacing:.1em;text-transform:uppercase;font-size:.8rem}
  h1{font:700 clamp(2.5rem,7vw,5rem)/.95 Georgia,serif;margin:.25em 0}
  .layout{display:grid;grid-template-columns:15rem 1fr;gap:1rem}
  aside,section{background:#fffdf8;border:1px solid #b7c1ac;border-radius:1rem;padding:1rem}
  button,input{font:inherit;color:inherit}
  input[type=search]{margin:.35rem 0;width:100%;box-sizing:border-box}
  ul{padding:0;list-style:none;display:grid;gap:.35rem}
  button{padding:.45em .7em;border:1px solid #8b9e8a;background:#fffdf8;border-radius:.4rem}
  button[aria-pressed=true]{background:#234839;color:white}
  button:disabled{opacity:.48}
  button:focus-visible,input:focus-visible,a:focus-visible{outline:3px solid #8f420f;outline-offset:2px}
  .sample{padding:1.5rem;background:#dbe4ce;border-radius:.75rem;min-height:10rem}
  .sample h3{font:2rem Georgia,serif}
  .heading,.controls{display:flex;align-items:center;justify-content:space-between;gap:.5rem;flex-wrap:wrap}
  .controls{margin-top:1rem}
  .controls label{display:grid}
  footer{margin-top:1.5rem}
  a{color:#234839}
  @media(max-width:44rem){.layout{grid-template-columns:1fr}}
</style>
