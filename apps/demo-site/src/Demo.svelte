<script lang="ts">
  import { onDestroy } from 'svelte';
  import { reels } from './scenes';
  import BrandMark from '../../../packages/ui/src/BrandMark.svelte';
  import '../../../packages/ui/src/tokens.css';
  import './site.css';
  let reel = $state(0);
  let frame = $state(0);
  let query = $state('');
  let pinned = $state(new Set<string>());
  const shown = $derived(reels[reel] ?? reels[0]);
  const visible = $derived(reels.filter(r => [r.name,...r.notes].some(s => s.toLowerCase().includes(query.trim().toLowerCase()))));
  const sample = $derived(shown.frames[frame] ?? shown.frames[0]);
  let scrubRequest: number | undefined;
  let announcement = $state('');
  function canPreview(ribbon: HTMLElement) {
    return !window.matchMedia('(prefers-reduced-motion: reduce)').matches &&
      !ribbon.querySelector(':focus-visible');
  }
  function cancelScrub() {
    if (scrubRequest !== undefined) cancelAnimationFrame(scrubRequest);
    scrubRequest = undefined;
  }
  onDestroy(cancelScrub);
  const accent = 'var(--demo-signal)';
  function setMoment(nextReel: number, nextFrame: number) {
    cancelScrub();
    reel = nextReel;
    frame = nextFrame;
    const selected = reels[nextReel];
    announcement = `${selected.name}, frame ${nextFrame + 1} of ${selected.frames.length}. ${selected.notes[nextFrame]}`;
  }
  function select(i: number) { setMoment(i, 0); }
  function move(delta: number) { setMoment(reel, Math.max(0,Math.min(frame+delta,shown.frames.length-1))); }
  function scrubbing(event: PointerEvent) {
    if (event.pointerType !== 'mouse' || event.buttons) return;
    const ribbon = event.currentTarget as HTMLElement;
    cancelScrub();
    if (!canPreview(ribbon)) return;
    const bounds = ribbon.getBoundingClientRect();
    if (!Number.isFinite(bounds.width) || bounds.width <= 0 || !Number.isFinite(event.clientX - bounds.left)) return;
    const count = reels.length * 3;
    const pos = Math.min(count-1, Math.max(0, Math.floor((event.clientX-bounds.left)*count/bounds.width)));
    scrubRequest = requestAnimationFrame(() => {
      scrubRequest = undefined;
      if (!canPreview(ribbon)) return;
      reel = Math.floor(pos/3);
      frame = pos%3;
    });
  }
  function pin() {
    const next = new Set(pinned);
    if (next.has(shown.id)) next.delete(shown.id); else next.add(shown.id);
    pinned = next;
  }
</script>

<main>
  <header>
    <p class="eyebrow"><span class="mark"><BrandMark /></span><span>Earlier · interactive demo</span></p>
    <h1>Find the moment you saved.</h1>
    <p>Revisit the work that matters without recording every tab. This demo uses four fictional timelines. Nothing is captured or stored.</p>
    <nav class="doc-nav" aria-label="Pages">
      <a href="./index.html" aria-current="page">Demo</a>
      <a href="./privacy.html">Privacy Policy</a>
      <a href="./verify.html">Verify Locally</a>
    </nav>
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
        <svg viewBox="0 0 640 258" role="img" aria-label={sample[0] + ': ' + sample[1]}>
          <rect width="640" height="258" rx="12" fill="var(--darkroom-bg)"/>
          <path d="M0 40H640" stroke="var(--demo-stage-border)"/>
          <g fill={accent}><circle cx="24" cy="21" r="3"/><circle cx="36" cy="21" r="3"/><circle cx="48" cy="21" r="3"/></g>
          <rect x="218" y="11" width="205" height="20" rx="10" fill="var(--demo-stage-panel)"/>
          <text x="320" y="25" text-anchor="middle" fill="var(--demo-stage-muted)" font-family="monospace" font-size="11">{shown.name.toLowerCase()} / synthetic capture</text>
          <text x="26" y="84" fill={accent} font-family="monospace" font-size="15">{sample[1]}</text>
          <text x="26" y="120" fill="var(--darkroom-fg)" font-family="Georgia, serif" font-size="28">{sample[0]}</text>
          {#if reel === 0}
            <rect x="24" y="143" width="401" height="86" rx="8" fill="var(--demo-stage-panel)"/>
            <rect x="440" y="143" width="172" height="86" rx="8" fill="var(--demo-stage-panel)"/>
            <rect x="40" y={155+frame*20} width={145+frame*58} height="12" rx="2" fill={accent}/>
            <path d="M461 166h96m-96 16h126m-126 16h73" stroke="var(--demo-stage-muted)" stroke-width="5"/>
          {:else if reel === 1}
            <rect x="24" y="143" width="592" height="86" rx="8" fill="var(--bg)"/>
            <rect x="43" y="159" width={276-frame*39} height="49" rx="3" fill="var(--demo-rust)"/>
            <path d="M349 165h170m-170 16h216m-216 16h145" stroke="var(--demo-paper-ink)" stroke-width="4"/>
          {:else if reel === 2}
            <rect x="24" y="143" width="592" height="86" rx="8" fill="var(--bg)"/>
            <ellipse cx={119+frame*19} cy="186" rx="56" ry="31" fill={accent}/>
            <path d="M220 164h241m-241 19h283m-283 19h166" stroke="var(--demo-paper-ink)" stroke-width="5"/>
            <circle cx={473+frame*40} cy="201" r="7" fill="var(--demo-rust)"/>
          {:else}
            <rect x="24" y="143" width="592" height="86" rx="8" fill="var(--demo-stage-panel)"/>
            <path d="M50 192h149l55-29h98l79 31h145" fill="none" stroke={accent} stroke-width="4"/>
            <circle cx={193+frame*114} cy={frame === 1 ? 163 : 192} r="11" fill="var(--bg)" stroke={accent} stroke-width="3"/>
          {/if}
        </svg>
        <p class="caption">{sample[2]} <span aria-hidden="true">·</span> {sample[3]}</p>
      </div>
      <div class="ribbon" role="group" aria-label="Sample day timeline" onpointermove={scrubbing} onfocusin={cancelScrub} onpointerleave={cancelScrub}>
        {#each reels as part, i (part.id)}
          <div class="segment" aria-label={part.name}>
            {#each part.notes as note, j}
              <button title={note} aria-label={part.name + ', frame ' + (j+1)} aria-current={reel === i && frame === j ? 'step' : undefined}
                onclick={() => setMoment(i,j)}></button>
            {/each}
          </div>
        {/each}
      </div>
      <p class="scrub-help"><span class="preview-help">Hover across the day to preview. </span>Select a step to jump.</p>
      <div class="controls">
        <button onclick={() => move(-1)} disabled={frame === 0}>Previous</button>
        <label>Frame {frame+1} of {shown.frames.length}
          <input type="range" min="0" max={shown.frames.length-1} step="1" value={frame} oninput={(event) => setMoment(reel, event.currentTarget.valueAsNumber)} />
        </label>
        <button onclick={() => move(1)} disabled={frame === shown.frames.length-1}>Next</button>
      </div>
      <p>{shown.notes[frame]}</p>
      <p class="sr-only" role="status">{announcement}</p>
    </section>
  </div>
  <footer><a href="./verify.html">Verify Earlier locally</a> · <a href="https://github.com/smresponsibilities/Earlier">Source and local build instructions</a></footer>
</main>
<style>
  :global(body){
    margin:0;
    background:var(--bg);
    color:var(--ink);
    font:16px/1.5 system-ui,sans-serif;
  }
  main{
    --demo-card:var(--surface);
    --demo-outline:var(--border-strong);
    --demo-paper-ink:var(--ink-muted);
    --demo-signal:#f4ad45;
    --demo-rust:var(--ink);
    --demo-stage-panel:#3b3633;
    --demo-stage-border:#76695e;
    --demo-stage-muted:#dfcbb2;
    max-width:68rem;
    margin:auto;
    padding:clamp(1rem,4vw,4rem);
  }

  header{max-width:45rem;margin-bottom:clamp(1.25rem,4vw,2.5rem)}
  .eyebrow{display:flex;align-items:center;gap:.6rem;letter-spacing:.1em;text-transform:uppercase;font-size:.8rem;font-weight:700}
  .mark{display:inline-flex;align-items:center;justify-content:center;width:2rem;height:2rem}
  .mark :global(svg){width:100%;height:100%}
  h1{font:700 clamp(2.5rem,7vw,5rem)/.95 Georgia,serif;margin:.25em 0}
  header > p:last-of-type{color:var(--demo-paper-ink);max-width:36rem}
  .layout{display:grid;grid-template-columns:minmax(0,15rem) minmax(0,1fr);gap:1rem}
  aside,section{
    min-width:0;
    background:var(--demo-card);
    border:1px solid var(--demo-outline);
    border-radius:.75rem;
    padding:clamp(.75rem,2.5vw,1.25rem);
  }
  button,input{font:inherit;color:inherit}
  input[type=search]{
    margin:.35rem 0;width:100%;box-sizing:border-box;
    padding:.35rem .55rem;border:1px solid var(--demo-outline);
    border-radius:.35rem;background:var(--demo-card);
  }
  input[type=range]{width:100%;min-width:0;accent-color:var(--demo-rust)}
  ul{padding:0;list-style:none;display:grid;gap:.35rem}
  aside button{width:100%;text-align:left}
  button{padding:.45em .7em;border:1px solid var(--demo-outline);background:var(--demo-card);border-radius:.35rem}
  button:not(:disabled){cursor:pointer}
  button[aria-pressed=true]{background:var(--ink);border-color:var(--ink);color:var(--demo-card)}
  button:disabled{opacity:.52}
  button:focus-visible,input:focus-visible,a:focus-visible{outline:3px solid var(--demo-rust);outline-offset:2px}
  .sample svg{display:block;width:100%;height:auto}
  .caption{margin:.55rem 0 0;color:var(--demo-paper-ink);font-size:.9rem}
  .ribbon{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));margin-top:1rem}
  .segment{display:grid;grid-template-columns:repeat(3,minmax(0,1fr))}
  .segment button{position:relative;min-height:2rem;padding:0;border:0;background:transparent}
  .segment button::before{content:'';position:absolute;inset:.65rem 2px;border-radius:3px;background:var(--demo-stage-muted)}
  .segment:nth-child(even) button::before{background:var(--demo-outline)}
  .segment button[aria-current]::before{background:var(--demo-signal);box-shadow:0 0 0 2px var(--ink)}
  .sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  @media(prefers-reduced-motion:reduce){.preview-help{display:none}}
  .scrub-help{margin:0;font-size:.8rem;color:var(--demo-paper-ink)}
  .heading,.controls{display:flex;align-items:center;justify-content:space-between;gap:.5rem;flex-wrap:wrap}
  .heading h2{margin:0}
  .heading{margin-bottom:.75rem}
  .controls{margin-top:1rem}
  .controls label{display:grid;min-width:0}
  footer{margin-top:1.5rem}
  a{color:var(--demo-rust)}
  @media(max-width:44rem){.layout{grid-template-columns:minmax(0,1fr)}}
</style>
