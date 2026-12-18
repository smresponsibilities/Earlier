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
      const marker=await new OffscreenCanvas(16,16).convertToBlob({type:'image/webp'});
      const expected=new Uint8Array(await marker.arrayBuffer()).toString();
      const put=async(id,pinned)=>{
        await vault.request({kind:'segment',segment:{id,day,start:when,status:'ready',pinned}});
        const result=await vault.request({kind:'put',frame:{id,day,segment:id,ts:when,domain:'fixture.example',
          url:'https://fixture.example/',title:id==='eligible'?'Vanishable':'Pinned'},buffer:await marker.arrayBuffer()});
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
        return states;
      } finally {db.close();vault.close();}
    });
    assert.deepEqual(matrix,[
      {point:'prune-before-commit',committedBeforeRestart:false,orphansRecovered:0,retrySegments:1,pinnedIntact:true},
      {point:'prune-after-commit',committedBeforeRestart:true,orphansRecovered:1,retrySegments:0,pinnedIntact:true},
    ]);
    console.log(JSON.stringify({pruneCrash:matrix}));
    return matrix;
  } finally {await page.close();}
}
