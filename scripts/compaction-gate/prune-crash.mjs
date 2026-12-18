import assert from 'node:assert/strict';

export async function runPruneCrash(browser,url) {
  const page=await browser.newPage();
  try {
    await page.goto(url);
    const matrix=await page.evaluate(async()=>{
      const {VaultClient,openVault,DIRECTORY,framesOnDay,readFrame,readRequest,searchMonth}=await import('/storage/index.ts');
      const vault=new VaultClient();
      const db=await openVault();
      const folder=await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY,{create:true});
      const day='2001-02-03';
      const when=Date.parse(day);
      const canvas=new OffscreenCanvas(16,16);
      const painter=canvas.getContext('2d');
      if (!painter) throw new Error('No 2D canvas context for prune fixture');
      painter.fillStyle='#45714b';
      painter.fillRect(0,0,16,16);
      const marker=await canvas.convertToBlob({type:'image/webp'});
      const expected=new Uint8Array(await marker.arrayBuffer()).toString();
      const put=async(id,pinned,order=0)=>{
        await vault.request({kind:'segment',segment:{id,day,start:when+order,status:'ready',pinned}});
        const result=await vault.request({kind:'put',frame:{id,day,segment:id,ts:when+order,domain:'fixture.example',
          url:'https://fixture.example/',title:pinned?'Pinned':'Vanishable '+id},buffer:await marker.arrayBuffer()});
        return result.file;
      };
      const pinnedFile=await put('keep',true);
      const states=[];
      const rows=()=>framesOnDay(db,day);
      const visible=()=>searchMonth(db,day.slice(0,7),'Vanishable');
      const raw=async id=>{
        const file=await readFrame(db,folder,id);
        return file&&new Uint8Array(await file.arrayBuffer()).toString()===expected;
      };
      const assertPinned=async()=>{
        const segment=await readRequest(db.transaction('segments').objectStore('segments').get('keep'));
        if(!segment?.pinned||!await raw('keep'))throw new Error('Pruning crash damaged pinned screenshot');
      };
      const exists=async name=>{
        try{await folder.getFileHandle(name);return true;}
        catch(error){if(error.name==='NotFoundError')return false;throw error;}
      };
      const interrupt=async point=>{
        const worker=new Worker('/storage/vault-worker.ts?crash='+point,{type:'module'});
        try {
          await new Promise((resolve,reject)=>{
            const timer=setTimeout(()=>reject(new Error('Prune crash checkpoint timed out: '+point)),12_000);
            const finish=error=>{clearTimeout(timer);if(error)reject(error);else resolve();};
            worker.onmessage=({data})=>finish(data?.crashPoint===point?undefined:
              new Error('Unexpected prune checkpoint message: '+(data?.error??data?.crashPoint)));
            worker.onerror=e=>finish(new Error('Prune worker failed: '+e.message));
            worker.postMessage({id:1,input:{kind:'maintenance',retentionDays:7}});
          });
        } finally {worker.terminate();}
      };
      try {
        for(const point of ['prune-before-commit','prune-after-commit']){
          const file=await put('eligible',false);
          if (!await raw('eligible') || !(await visible()).length)
            throw new Error('Negative control did not seed readable and searchable prune data');
          await interrupt(point);
          // Serialize behind the killed worker without repairing the evidence.
          await navigator.locks.request(DIRECTORY,{signal:AbortSignal.timeout(12_000)},()=>{});
          const deleted=point==='prune-after-commit';
          const all=await rows();
          const segment=await readRequest(db.transaction('segments').objectStore('segments').get('eligible'));
          if(all.some(row=>row.id==='eligible')===deleted||Boolean(segment)===deleted||
            Boolean((await visible()).length)===deleted||Boolean(await raw('eligible'))===deleted||
            !await exists(file))throw new Error('Prune crash changed the wrong side of its commit boundary: '+point);
          await assertPinned();
          // After commit only, reap the orphan physical payload, without restoring metadata.
          const repaired=await vault.request({kind:'repair'});
          if(repaired.pruned!==(deleted?1:0)||repaired.missing.length||!await exists(pinnedFile)||
            await exists(file)===deleted)throw new Error('Unexpected orphan recovery after '+point);
          const retry=await vault.request({kind:'maintenance',retentionDays:7});
          if(retry.segmentsPruned!==(deleted?0:1)||(await rows()).length!==1||
            (await visible()).length||await exists(file))throw new Error('Prune retry is not idempotent: '+point);
          await assertPinned();
          states.push({point,committedBeforeRestart:deleted,orphansRecovered:repaired.pruned,retrySegments:retry.segmentsPruned,pinnedIntact:true});
        }
        const fresh = Array.from({length:5},(_,i)=>'batch-'+i);
        const files=[];
        for(const [i,id] of fresh.entries()) files.push(await put(id,false,i));
        if ((await visible()).length!==5) throw new Error('Missing pre-crash search evidence');
        await interrupt('prune-after-two');
        await navigator.locks.request(DIRECTORY,{signal:AbortSignal.timeout(12_000)},()=>{});
        const present = new Set((await rows()).map(row=>row.id));
        const searched = new Set((await visible()).map(hit=>hit.id));
        for (const [i,id] of fresh.entries()) {
          const keep = i>=2;
          if (present.has(id)!==keep || searched.has(id)!==keep ||
            await exists(files[i])!==keep || Boolean(await raw(id))!==keep)
            throw new Error('Prune-after-two broke payload, search or rows for '+id);
        }
        await assertPinned();
        const afterTwoRepair=await vault.request({kind:'repair'});
        if (afterTwoRepair.pruned || afterTwoRepair.missing.length) throw new Error('Unexpected orphan after two completed purges');
        const afterTwoRetry=await vault.request({kind:'maintenance',retentionDays:7});
        if (afterTwoRetry.segmentsPruned!==3 || (await rows()).length!==1 || (await visible()).length)
          throw new Error('Repeat prune did not remove exactly three surviving candidates');
        await assertPinned();
        states.push({point:'prune-after-two',committedBeforeRestart:2,orphansRecovered:0,retrySegments:3,pinnedIntact:true});
        return states;
      } finally {db.close();vault.close();}
    });
    assert.deepEqual(matrix,[
      {point:'prune-before-commit',committedBeforeRestart:false,orphansRecovered:0,retrySegments:1,pinnedIntact:true},
      {point:'prune-after-commit',committedBeforeRestart:true,orphansRecovered:1,retrySegments:0,pinnedIntact:true},
      {point:'prune-after-two',committedBeforeRestart:2,orphansRecovered:0,retrySegments:3,pinnedIntact:true},
    ]);
    console.log(JSON.stringify({pruneCrash:matrix}));
    return matrix;
  } finally {await page.close();}
}
