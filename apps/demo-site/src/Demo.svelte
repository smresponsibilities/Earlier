<script lang="ts">
  import { onDestroy } from 'svelte';
  import { reels } from './scenes';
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
  const palette = ['#7dd0b1', '#dfaa6e', '#e8c451', '#93b5f4'];
  const accent = $derived(palette[reel] ?? palette[0]);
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
        <svg viewBox="0 0 640 258" role="img" aria-label={sample[0] + ': ' + sample[1]}>
          <rect width="640" height="258" rx="12" fill="#152822"/>
          <path d="M0 40H640" stroke="#527267"/>
          <g fill={accent}><circle cx="24" cy="21" r="3"/><circle cx="36" cy="21" r="3"/><circle cx="48" cy="21" r="3"/></g>
          <rect x="218" y="11" width="205" height="20" rx="10" fill="#233c35"/>
          <text x="320" y="25" text-anchor="middle" fill="#dbe7de" font-family="monospace" font-size="11">{shown.name.toLowerCase()} / synthetic capture</text>
          <text x="26" y="84" fill={accent} font-family="monospace" font-size="15">{sample[1]}</text>
          <text x="26" y="120" fill="#fff8e8" font-family="Georgia, serif" font-size="28">{sample[0]}</text>
          {#if reel === 0}
            <rect x="24" y="143" width="401" height="86" rx="8" fill="#243d35"/>
            <rect x="440" y="143" width="172" height="86" rx="8" fill="#243d35"/>
            <rect x="40" y={155+frame*20} width={145+frame*58} height="12" rx="2" fill={accent}/>
            <path d="M461 166h96m-96 16h126m-126 16h73" stroke="#90aea2" stroke-width="5"/>
          {:else if reel === 1}
            <rect x="24" y="143" width="592" height="86" rx="8" fill="#f6e5c9"/>
            <rect x="43" y="159" width={276-frame*39} height="49" rx="3" fill="#a65f3d"/>
            <path d="M349 165h170m-170 16h216m-216 16h145" stroke="#6b5248" stroke-width="4"/>
          {:else if reel === 2}
            <rect x="24" y="143" width="592" height="86" rx="8" fill="#efe6c9"/>
            <ellipse cx={119+frame*19} cy="186" rx="56" ry="31" fill={accent}/>
            <path d="M220 164h241m-241 19h283m-283 19h166" stroke="#70653b" stroke-width="5"/>
            <circle cx={473+frame*40} cy="201" r="7" fill="#72874b"/>
          {:else}
            <rect x="24" y="143" width="592" height="86" rx="8" fill="#263f4e"/>
            <path d="M50 192h149l55-29h98l79 31h145" fill="none" stroke={accent} stroke-width="4"/>
            <circle cx={193+frame*114} cy={frame === 1 ? 163 : 192} r="11" fill="#fff8e8" stroke={accent} stroke-width="3"/>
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
  <footer><a href="https://github.com/smresponsibilities/Earlier">Source and local build instructions</a></footer>
</main>
<style>
  :global(body){margin:0;background:#f5f1e8;color:#192621;font:16px/1.5 system-ui,sans-serif}
  main{max-width:64rem;margin:auto;padding:clamp(1rem,4vw,4rem)}
  header{max-width:42rem;margin-bottom:2rem}
  .eyebrow{letter-spacing:.1em;text-transform:uppercase;font-size:.8rem}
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
  .sample svg{display:block;width:100%;height:auto}
  .caption{margin:.55rem 0 0;color:#405b4f;font-size:.9rem}
  .ribbon{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));margin-top:1rem}
  .segment{display:grid;grid-template-columns:repeat(3,minmax(0,1fr))}
  .segment button{position:relative;min-height:2rem;padding:0;border:0;background:transparent}
  .segment button::before{content:'';position:absolute;inset:.65rem 2px;border-radius:3px;background:#d1dccc}
  .segment:nth-child(2) button::before{background:#ebcaac}
  .segment:nth-child(3) button::before{background:#e9d99f}
  .segment:nth-child(4) button::before{background:#c7d6f3}
  .segment button[aria-current]::before{background:#234839;box-shadow:0 0 0 2px #fffdf8,0 0 0 4px #234839}
  .sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  @media(prefers-reduced-motion:reduce){.preview-help{display:none}}
  .scrub-help{margin:0;font-size:.8rem;color:#405b4f}
  .heading,.controls{display:flex;align-items:center;justify-content:space-between;gap:.5rem;flex-wrap:wrap}
  .controls{margin-top:1rem}
  .controls label{display:grid}
  footer{margin-top:1.5rem}
  a{color:#234839}
  @media(max-width:44rem){.layout{grid-template-columns:1fr}}
</style>
