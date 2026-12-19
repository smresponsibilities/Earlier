import assert from 'node:assert/strict';

// Exercise the real popup button -> VaultClient -> bundled Worker -> IDB/OPFS
// boundary. Seeding bypasses neither the click nor the deletion code.
export async function checkPopupForget(page) {
  const drawer=page.locator('#popup-recovery-drawer');
  if (!await drawer.evaluate(node=>node.open)) await drawer.locator('summary').click();
  const marker=await page.evaluate(async()=>{
    const db=await new Promise((resolve,reject)=>{
      const request=indexedDB.open('earlier-vault-v1',1);
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error);
    });
    try {
      const id='popup-forget-fixture:'+crypto.randomUUID();
      const file='frame-'+crypto.randomUUID();
      const ts=Date.now();
      const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('earlier-vault-v1');
      const canvas=new OffscreenCanvas(32,32);
      canvas.getContext('2d').fillRect(0,0,32,32);
      const blob=await canvas.convertToBlob({type:'image/webp'});
      const stream=await (await dir.getFileHandle(file,{create:true})).createWritable();
      await stream.write(blob);
      await stream.close();
      await new Promise((resolve,reject)=>{
        const tx=db.transaction('frames','readwrite');
        tx.oncomplete=()=>resolve(null);
        tx.onabort=()=>reject(tx.error);
        tx.objectStore('frames').put({id,ts,day:new Date(ts).toISOString().slice(0,10),
          segment:id,domain:'popup-forget-fixture.test',url:'https://popup-forget-fixture.test/',
          file,bytes:blob.size});
      });
      return {id,file};
    } finally { db.close(); }
  });
  const state=()=>page.evaluate(async ({id,file})=>{
    const db=await new Promise((resolve,reject)=>{
      const request=indexedDB.open('earlier-vault-v1',1);
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error);
    });
    try {
      const row=await new Promise((resolve,reject)=>{
        const request=db.transaction('frames').objectStore('frames').get(id);
        request.onsuccess=()=>resolve(request.result);
        request.onerror=()=>reject(request.error);
      });
      const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('earlier-vault-v1');
      const binary=await dir.getFileHandle(file).then(()=>true,error=>{
        if(error.name==='NotFoundError') return false;
        throw error;
      });
      return {row:Boolean(row),binary};
    } finally { db.close(); }
  },marker);
  await page.getByRole('button',{name:'Preview screenshot forget'}).click();
  await page.getByRole('button',{name:'Cancel preview'}).click();
  assert.deepEqual(await state(),{row:true,binary:true});
  await page.getByRole('button',{name:'Preview screenshot forget'}).click();
  await page.getByRole('button',{name:'Confirm previewed action'}).click();
  await page.getByText(/^\d+ screenshots removed from Earlier\.$/).waitFor();
  assert.deepEqual(await state(),{row:false,binary:false});
  console.log('Chromium packaged popup: confirmed Forget 15m used the bundled vault worker and erased the test frame from IDB and OPFS.');
}
