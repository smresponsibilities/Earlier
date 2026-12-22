import { resolveActiveTab } from './active-tab';
import { browser } from 'wxt/browser';
import { IMPORT_LIMIT, parseImport, safeSite, siteMonogram } from './import';
import { makeVaultClient } from "../../media/vault-client";
import { DIRECTORY, openVault, readFrame, type Frame } from '../../../../packages/storage/src/index.ts';

const KEY = 'earlier-site-recovery-v1';
type Shelf = { sites: string[]; pinned: true };
type Scope = {kind:'forgetRecent'; after:number; before:number} | {kind:'wipeDomain'; domain:string};
export function mountRecovery(target: HTMLElement) {
  const section = document.createElement('section');
  section.setAttribute('aria-label', 'Local recovery and deletion');
  const heading = document.createElement('h2');
  heading.textContent = 'Saved sites and screenshots';
  const note = document.createElement('p');
  note.textContent = 'Recovery saves site origins only. It never closes tabs. Screenshot deletion does not erase imported visits or saved sites.';
  const status = document.createElement('p'); status.setAttribute('role','status');
  const preview = document.createElement('p');
  const shelf = document.createElement('ul');
  const strip = document.createElement('section'); strip.hidden=true;
  const stripLabel = document.createElement('label'); stripLabel.textContent='Saved screenshot ';
  const stripSlider = document.createElement('input'); stripSlider.type='range'; stripSlider.min='0'; stripSlider.step='1';
  stripLabel.append(stripSlider);
  const stripStatus=document.createElement('p'); stripStatus.setAttribute('role','status');
  const canvas=document.createElement('canvas'); canvas.width=192; canvas.height=108;
  canvas.setAttribute('aria-label','Locally saved screenshot');
  strip.append(stripLabel,stripStatus,canvas);
  let stripRows:Frame[]=[], stripOrigin='', drawId=0;
  async function paint() {
    const id=++drawId, row=stripRows[Number(stripSlider.value)], ctx=canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0,0,canvas.width,canvas.height);
    if(!row) return;
    if(await active()!==stripOrigin) throw new Error('Active site changed; preview again.');
    const db=await openVault();
    try {
      const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY);
      const file=await readFrame(db,dir,row.id);
      if(!file) { if(id===drawId) stripStatus.textContent='Screenshot is no longer available.'; return; }
      const bitmap=await createImageBitmap(file);
      try {
        if(id!==drawId || await active()!==stripOrigin || id!==drawId) return;
        const scale=Math.min(canvas.width/bitmap.width,canvas.height/bitmap.height);
        const w=bitmap.width*scale,h=bitmap.height*scale;
        ctx.drawImage(bitmap,(canvas.width-w)/2,(canvas.height-h)/2,w,h);
        stripStatus.textContent='Showing '+(Number(stripSlider.value)+1)+' of '+stripRows.length+' recent saves.';
      } finally { bitmap.close(); }
    } finally { db.close(); }
  }
  stripSlider.addEventListener('input',()=>{void paint().catch(()=>{stripStatus.textContent='Screenshot preview unavailable.';});});
  function hideStrip() { ++drawId; strip.hidden=true; stripRows=[]; canvas.getContext('2d')?.clearRect(0,0,canvas.width,canvas.height); }
  const navigation = (_:number, change:{status?:string;url?:string})=>{ if(change.url!==undefined || change.status==='loading') hideStrip(); };
  browser.tabs.onUpdated.addListener(navigation);
  browser.tabs.onActivated.addListener(hideStrip);
  browser.windows.onFocusChanged.addListener(hideStrip);
  window.addEventListener('pagehide',()=>{
    hideStrip();
    browser.tabs.onUpdated.removeListener(navigation);
    browser.tabs.onActivated.removeListener(hideStrip);
    browser.windows.onFocusChanged.removeListener(hideStrip);
  },{once:true});
  const controls = document.createElement('div');
  const picker = document.createElement('input'); picker.type = 'file'; picker.accept = '.txt,.csv,.json';
  picker.setAttribute('aria-label','Choose site export');
  const format = document.createElement('select'); format.setAttribute('aria-label','Export format');
  for (const [value,label] of [['onetab','OneTab text'],['session-json','Session Buddy JSON'],['session-csv','Session Buddy CSV'],['toby','Toby JSON']]) {
    const option = document.createElement('option'); option.value = value!; option.textContent = label!; format.append(option);
  }
  let pending: { sites: string[] } | {kind:'clearShelf'} | Scope | undefined, generation = 0, busy = false;
  async function active(): Promise<string> {
    const tab = await resolveActiveTab();
    const site = safeSite(tab?.url);
    if (!site) throw new Error('Open a normal web tab and click the extension toolbar button first');
    return site;
  }
  async function read(): Promise<Shelf> {
    const raw = (await browser.storage.local.get(KEY))[KEY] as Shelf | undefined;
    return { sites: Array.isArray(raw?.sites) ? raw.sites.map(safeSite).filter((x): x is string => x !== undefined).slice(0,100) : [], pinned:true };
  }
  async function render() {
    shelf.replaceChildren();
    const saved = await read();
    for (const site of saved.sites) {
      const li = document.createElement('li');
      const link = document.createElement('a'); link.href=site; link.textContent=site; link.target='_blank'; link.rel='noopener noreferrer';
      const mark = document.createElement('span');
      mark.className = 'site-monogram';
      mark.setAttribute('aria-hidden', 'true');
      mark.textContent = siteMonogram(site);
      li.append(mark, link); shelf.append(li);
    }
    if (!saved.sites.length) shelf.textContent='No pinned recovery sites.';
  }
  const safeErrors = new Set(['Open a normal web tab and click the extension toolbar button first',
    'Active site changed; nothing removed.','Active site changed; preview again.',
    'Choose a file of at most 256 KiB.','No supported sites found.',
    'Recovery shelf is full (100 sites). Clear it before importing more.']);
  function button(label:string, run:()=>Promise<void>) {
    const b = document.createElement('button'); b.type='button'; b.textContent=label;
    b.addEventListener('click',event=>{
      if (!event.isTrusted || busy || b.disabled) return;
      busy=true;
      void run().catch(error=>{ status.textContent = error instanceof Error && safeErrors.has(error.message) ? error.message : 'Could not complete local action.'; }).finally(()=>{busy=false;});
    });
    controls.append(b,' '); return b;
  }
  const cancel = () => { ++generation; pending=undefined; preview.textContent=''; confirm.disabled=true; };
  const propose = (value: typeof pending, text: string) => { pending=value; preview.textContent=text; confirm.disabled=false; };
  const confirm = button('Confirm previewed action', async () => {
    const value = pending;
    if (!value) return;
    cancel();
    if ('sites' in value) {
      if (!navigator.locks) throw new Error('Exclusive local settings lock unavailable');
      await navigator.locks.request(KEY, async()=>{
        const prior = await read();
        const next: Shelf = {sites:[...new Set([...prior.sites,...value.sites])], pinned:true};
        if (next.sites.length>100) throw new Error('Recovery shelf is full (100 sites). Clear it before importing more.');
        await browser.storage.local.set({[KEY]:next});
        if (JSON.stringify((await read()).sites)!==JSON.stringify(next.sites)) throw new Error('Recovery readback did not match');
      });
      await render();
      status.textContent='Pinned recovery sites were saved and verified. No tabs were closed.';
    } else if (value.kind==='clearShelf') {
      if (!navigator.locks) throw new Error('Exclusive local settings lock unavailable');
      await navigator.locks.request(KEY, async()=>{
        await browser.storage.local.remove(KEY);
        if ((await read()).sites.length) throw new Error('Recovery shelf clear did not verify');
      });
      await render();
      status.textContent='Pinned recovery sites cleared.';
    } else {
      if (value.kind==='wipeDomain' && new URL(await active()).hostname!==value.domain) throw new Error('Active site changed; nothing removed.');
      hideStrip();
      const vault = makeVaultClient();
      try {
        const count = await vault.request(value);
        status.textContent=String(count)+' screenshots removed from Earlier.';
      } finally { vault.close(); }
    }
  });
  confirm.disabled=true;
  button('Cancel preview',async()=>cancel());
  button('Preview recovery shelf clear', async()=>{
    cancel(); propose({kind:'clearShelf'},'Clear all pinned recovery sites? Screenshots are not affected.');
  });
  button('Show active site screenshots',async()=>{
    hideStrip();
    const origin=await active(), db=await openVault();
    try {
      // Bounded newest-first lookup without reading every frame or opening another writer.
      const rows=await new Promise<Frame[]>((resolve,reject)=>{
        const index=db.transaction('frames').objectStore('frames').index('by_day_ts');
        const request=index.openCursor(null,'prev');
        const selected:Frame[]=[];
        let scanned=0;
        request.onerror=()=>reject(request.error);
        request.onsuccess=()=>{
          const cursor=request.result;
          if(!cursor || selected.length>=8 || scanned++>=500) {resolve(selected);return;}
          const row=cursor.value as Frame;
          if(safeSite(row.url)===origin) selected.push(row);
          cursor.continue();
        };
      });
      if(await active()!==origin) throw new Error('Active site changed; preview again.');
      stripRows=rows; stripOrigin=origin;
      stripSlider.max=String(Math.max(0,rows.length-1)); stripSlider.value='0'; stripSlider.disabled=rows.length<2;
      stripStatus.textContent=rows.length?'Opening local screenshot…':'No saves for this site among the latest 500.';
      strip.hidden=false;
      if(rows.length) await paint();
    } finally { db.close(); }
  });
  button('Preview active site backup', async()=>{
    cancel();const site = await active();
    propose({sites:[site]},'Pin '+site+' to local recovery? No tabs will close.');
  });
  button('Preview screenshot forget',async()=>{
    cancel(); const before=Date.now();
    propose({kind:'forgetRecent', after:before-900_000, before},'Remove screenshots saved in the last 15 minutes? This cannot be undone.');
  }).dataset.quickForget = '';
  button('Preview active domain wipe',async()=>{
    cancel(); const domain=new URL(await active()).hostname;
    propose({kind:'wipeDomain',domain},'Remove all saved screenshots for '+domain+'? This cannot be undone.');
  });
  button('Preview selected export',async()=>{
    cancel(); const current=generation, file=picker.files?.[0];
    if (!file || file.size>IMPORT_LIMIT) throw new Error('Choose a file of at most 256 KiB.');
    const chosen = format.value as Parameters<typeof parseImport>[1];
    const result=parseImport(await file.text(),chosen);
    if(current!==generation) return;
    if (!result.sites.length) throw new Error('No supported sites found.');
    propose({sites:result.sites},'Pin '+result.sites.length+' site origins? '+result.ignored+' malformed, repeated or excess entries skipped. No tabs will open.');
  });
  picker.addEventListener('change',cancel);
  format.addEventListener('change',cancel);
  section.append(heading,note,picker,format,controls,preview,status,strip,shelf);
  target.append(section);
  void render().catch(()=>{status.textContent='Could not read local recovery sites.';});
}
