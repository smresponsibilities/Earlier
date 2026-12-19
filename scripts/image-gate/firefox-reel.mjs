import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

function fixture(action) {
  // Use the same exclusive vault lock as startup maintenance. Completing
  // Welcome now enables that maintenance, which must not race a seeded
  // generation between OPFS creation and its matching committed IDB row.
  return navigator.locks.request('earlier-vault-v1', async () => {
    const request = r => new Promise((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    const db=await request(indexedDB.open('earlier-vault-v1'));
    const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('earlier-vault-v1',{create:true});
    try {
      if(action==='drop') { await dir.removeEntry('frame-00000000-0000-4000-8000-000000000001'); return true; }
      if(action==='read') {
        const keys=await request(db.transaction('frames').objectStore('frames').getAllKeys());
        const files={};
        for await (const [key,handle] of dir.entries()) {
          const bytes=await (await handle.getFile()).arrayBuffer();
          files[key]=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)));
        }
        return {keys,files};
      }
      const noon=new Date(); noon.setHours(12,0,0,0); noon.setDate(noon.getDate()-1);
      const ts=+noon, day=[noon.getFullYear(),String(noon.getMonth()+1).padStart(2,'0'),String(noon.getDate()).padStart(2,'0')].join('-'), width=320, height=192;
      const canvas=new OffscreenCanvas(width,height);
      const draw=canvas.getContext('2d');
      const frames=[];
      for(let i=0;i<3;i++) {
        const gradient=draw.createLinearGradient(0,0,318,190);
        gradient.addColorStop(0,'#f0e8d8'); gradient.addColorStop(1,'#655340');
        draw.fillStyle=gradient; draw.fillRect(0,0,width,height);
        draw.fillStyle='#263a21';
        for(let j=0;j<11;j++) draw.fillRect(12+j*12,24+i*12,6,82-j);
        const image=await canvas.convertToBlob({type:'image/webp',quality:0.9});
        if(image.type!=='image/webp') throw new Error('Fixture browser failed to produce WebP');
        const id='ff-reel-'+i, file='frame-00000000-0000-4000-8000-00000000000'+i;
        const w=await (await dir.getFileHandle(file,{create:true})).createWritable();
        await w.write(image); await w.close();
        frames.push({id,file,day,ts:ts+i*1000,bytes:image.size,segment:'ff-reel',domain:'fixture.test',url:'https://fixture.test/',source:'browser'});
      }
      await new Promise((resolve,reject)=>{
        const tx=db.transaction(['frames','segments'],'readwrite');
        tx.oncomplete=resolve; tx.onabort=()=>reject(tx.error);
        tx.objectStore('segments').put({id:'ff-reel',day,start:ts,status:'ready',pinned:true,pinKey:1});
        for(const frame of frames) tx.objectStore('frames').put(frame);
      });
      if(typeof VideoEncoder==='undefined'||typeof VideoDecoder==='undefined') return {supported:false,reason:'WebCodecs unavailable'};
      const codec='vp09.00.40.08';
      const decoder=await VideoDecoder.isConfigSupported({codec,codedWidth:width,codedHeight:height});
      const encoders=await Promise.all(['no-preference','prefer-software'].map(hardwareAcceleration=>
        VideoEncoder.isConfigSupported({codec,width,height,bitrate:Math.max(80000,Math.round(width*height*1.45)),framerate:4,latencyMode:'realtime',hardwareAcceleration})));
      return {supported:Boolean(decoder.supported&&encoders.some(e=>e.supported)),reason:'VP9 capability query'};
    } finally {db.close();}
  });
}

export async function verifyFirefoxReel({command, context, rewind, downloads, whenConfirm}) {
  const evaluate = async expression => {
    const result=await command('script.evaluate',{target:{context},awaitPromise:true,
      expression:'(async()=>JSON.stringify(await ('+expression+')))()'});
    assert.equal(result.type,'success',JSON.stringify(result));
    return JSON.parse(result.result.value);
  };
  const poll = async (read, pass, message) => {
    const until=Date.now()+15_000;
    do { const value=await read(); if(pass(value)) return value; await delay(120); } while(Date.now()<until);
    throw new Error(message);
  };
  let overviewOpened=false;
  const nav=async()=>{
    if(overviewOpened)await command('browsingContext.reload',{context,wait:'complete'});
    else{
      await command('browsingContext.navigate',{context,url:rewind,wait:'complete'});
      overviewOpened=true;
    }
  };
  const model=action=>evaluate('('+fixture+')('+JSON.stringify(action)+')');
  const click=async selector=>{
    const coords=await poll(()=>evaluate(`(()=>{const e=[...document.querySelectorAll('button')].find(${selector}); if(!e||e.disabled)return null;e.scrollIntoView({block:'center'});const b=e.getBoundingClientRect();return {x:Math.floor(b.x+b.width/2),y:Math.floor(b.y+b.height/2)}})()`),Boolean,'Missing control');
    await command('input.performActions',{context,actions:[{type:'pointer',id:'reel-mouse',parameters:{pointerType:'mouse'},actions:[{type:'pointerMove',...coords,duration:0},{type:'pointerDown',button:0},{type:'pointerUp',button:0}]}]});
  };
  const status=()=>evaluate("document.querySelector('[role=status]')?.textContent ?? ''");
  const exportReel=()=>click("e=>e.textContent.trim()==='Export segment reel (.webm)'");
  const succeeded='WebM handed to the browser to save.';
  const refused='Could not export this segment as verified WebM. Saved screenshots were not changed.';
  await nav();
  await poll(()=>evaluate("document.body.textContent.includes('No saved moments yet.')"),Boolean,'Overview did not open');
  const capability=await model('seed');
  const before=await model('read');
  assert.equal(before.keys.length,3);
  assert.equal(Object.keys(before.files).length,3);
  await nav();
  assert.deepEqual(await model('read'),before,'Firefox synthetic reel fixtures changed across the Overview reload');
  // Exercise the same public Day control a user can use after setup. Firefox
  // gave one populated Day option but zero cards during its initial render;
  // verify that option really represents the seeded civil date and re-request
  // the view through the control, not by mutating internal component state.
  const dayFacts=await poll(()=>evaluate(`(async()=>{
    const picker=document.querySelector('select[aria-label="Day"]');
    if(!picker||!picker.options.length)return null;
    const read=req=>new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
    const db=await read(indexedDB.open('earlier-vault-v1'));
    try{
      const items=await read(db.transaction('frames').objectStore('frames').getAll());
      if(items.length!==3)return {rows:items.length};
      const first=items[0],d=new Date(first.ts);
      const expected=[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
      const [year,month,day]=expected.split('-').map(Number);
      const lower=+new Date(year,month-1,day),upper=+new Date(year,month-1,day+1);
      const index=db.transaction('frames').objectStore('frames').index('by_day_ts');
      const ranged=await read(index.getAll(IDBKeyRange.bound([expected,lower],[expected,upper],false,true)));
      return {rows:items.length,rangeRows:ranged.length,storedKeysMatch:items.every(x=>typeof x.day==='string'&&x.day===expected),fixtureOriginOnly:items.every(x=>x.url==='https://fixture.test/'),
        selectedMatches:picker.value===expected, optionMatches:[...picker.options].filter(o=>o.value===expected).length,
        emptySearch:document.querySelector('input[type=search]')?.value==='',
        pinnedFilter:document.querySelector('.toolbar input[type=checkbox]')?.checked??null,
        beforeCards:document.querySelectorAll('button.card').length,
        fixtureDay:expected};
    }finally{db.close();}
  })()`),Boolean,'Firefox Overview Day control did not load');
  const {fixtureDay,...diagnostic}=dayFacts;
  console.log(JSON.stringify({firefoxOverviewDay:diagnostic}));
  assert.equal(dayFacts.rows,3);
  assert.equal(dayFacts.storedKeysMatch,true,'Firefox fixture must use the exact string civil-day key the application reads');
  assert.equal(dayFacts.rangeRows,3,'Firefox by-day index cannot read all committed fixture rows');
  assert.equal(dayFacts.fixtureOriginOnly,true);
  assert.equal(dayFacts.optionMatches,1,'Firefox Overview does not offer the exact seeded civil day');
  assert.equal(dayFacts.emptySearch,true,'Firefox Overview did not start with empty search');
  assert.equal(dayFacts.pinnedFilter,false,'Firefox Overview started filtered');
  const selectFixtureDay=()=>poll(()=>evaluate(`(()=>{
    const picker=document.querySelector('select[aria-label="Day"]');
    if(!picker||!Array.from(picker.options).some(o=>o.value===${JSON.stringify(fixtureDay)}))return false;
    picker.value=${JSON.stringify(fixtureDay)};
    picker.dispatchEvent(new Event('change',{bubbles:true}));
    return true;
  })()`),Boolean,'Firefox Overview Day picker action unavailable');
  await selectFixtureDay();
  try{await click("e=>e.classList.contains('card')");}
  catch(error){
    const facts=await evaluate(`({
      dayOptions:document.querySelectorAll('select[aria-label="Day"] option').length,
      cards:document.querySelectorAll('button.card').length,
      ribbonButtons:document.querySelectorAll('[aria-label="Day ribbon"] button').length,
      storageOpening:document.body.textContent.includes('Opening local storage'),
      noSavedMoments:document.body.textContent.includes('No saved moments yet.'),
      noMatches:document.body.textContent.includes('No matching segments.'),
      visible:document.visibilityState==='visible',
    })`);
    console.error(JSON.stringify({firefoxOverviewDiagnostic:facts}));
    throw error;
  }
  await exportReel();
  const result=await poll(status,s=>s===succeeded||s===refused,'No terminal result from Firefox reel export');
  if(capability.supported) assert.equal(result,succeeded,'Firefox advertised exact VP9 WebCodecs but the packaged export failed');
  let bytes=0;
  if(result===succeeded) {
    const name='earlier-segment.webm';
    await poll(()=>readdir(downloads),files=>files.includes(name)&&!files.some(f=>f.endsWith('.part')),'No finished WebM download');
    const webm=await readFile(join(downloads,name)); bytes=webm.length;
    assert(webm.length>100&&webm.subarray(0,4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3])),'Downloaded file is not WebM');
    assert.deepEqual(await evaluate(`new Promise((resolve,reject)=>{
      const v=document.createElement('video'),raw=Uint8Array.from(atob('${webm.toString('base64')}'),c=>c.charCodeAt(0));
      const u=URL.createObjectURL(new Blob([raw],{type:'video/webm'}));
      const done=(f)=>{clearTimeout(t);URL.revokeObjectURL(u);f();};
      const t=setTimeout(()=>done(()=>reject(new Error('WebM decode timed out'))),7000);
      v.onloadeddata=()=>done(()=>resolve([v.videoWidth,v.videoHeight]));
      v.onerror=()=>done(()=>reject(new Error('Firefox could not decode exported WebM')));
      v.src=u; v.load();
    })`),[320,192]);
  } else {
    assert.equal(capability.supported,false);
    assert.deepEqual(await readdir(downloads),[]);
  }
  assert.deepEqual(await model('read'),before,'Packaged reel export mutated captures');
  await model('drop');
  const missing=await model('read');
  const existingDownloads=(await readdir(downloads)).sort();
  // Reload and reacquire the button to distinguish the new failure from any prior status.
  await nav();
  await selectFixtureDay();
  await click("e=>e.classList.contains('card')");
  await exportReel();
  await poll(status,s=>s===refused,'Missing input did not fail closed');
  assert.deepEqual((await readdir(downloads)).sort(),existingDownloads,'Missing input produced a download');
  assert.deepEqual(await model('read'),missing,'Failure unexpectedly changed remaining captures');
  if(whenConfirm){
    const beforeDelete=await model('read');
    const pendingPrompt=whenConfirm();
    // Do not await a blocking renderer call before consuming the native
    // confirmation. This is a disposable browser dialog, not permission UI.
    await evaluate(`(()=>{
      const button=[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='Delete selected screenshot'&&!e.disabled);
      if(!button)return false;
      setTimeout(()=>button.click(),0);
      return true;
    })()`).then(ok=>assert(ok,'Firefox selected screenshot delete control unavailable'));
    await pendingPrompt;
    await command('browsingContext.handleUserPrompt',{context,accept:true});
    await poll(status,s=>s.startsWith('Saved screenshot deleted.'),'Firefox screenshot deletion did not finish');
    await nav();
    const afterDelete=await model('read');
    assert.deepEqual(afterDelete.keys,beforeDelete.keys.filter(id=>id!=='ff-reel-0'));
    const expected=structuredClone(beforeDelete.files);
    delete expected['frame-00000000-0000-4000-8000-000000000000'];
    assert.deepEqual(afterDelete.files,expected,'Firefox screenshot deletion did not persist or changed an unrelated file');
  }
  console.log(JSON.stringify({firefoxWebM:bytes?'exported-and-decoded':'capability-unavailable-failed-closed',bytes,capability,missingInputFailedClosed:true,physicalAcceptance:false}));
}
