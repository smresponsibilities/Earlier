export async function frameSnapshot(seed) {
  const name='earlier-vault-v1',id='0f7d2314-7167-4c24-82b9-28d171fcfbd2',file='frame-'+id;
  const read=request=>new Promise((resolve,reject)=>{
    request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
  });
  if(!(await indexedDB.databases()).some(x=>x.name===name))throw Error('Fixture vault not initialized');
  const db=await read(indexedDB.open(name));
  try{
    const directory=await (await navigator.storage.getDirectory()).getDirectoryHandle(name,{create:seed});
    if(seed){
      const canvas=new OffscreenCanvas(32,32),ctx=canvas.getContext('2d');
      ctx.fillStyle='#187f65';ctx.fillRect(0,0,32,32);
      ctx.fillStyle='#f3e4d0';ctx.fillRect(2,2,12,12);
      const encoded=await canvas.convertToBlob({type:'image/webp'});
      if(encoded.type!=='image/webp'||encoded.size<25||encoded.size>8192)throw Error('Synthetic WebP unavailable');
      const writer=await (await directory.getFileHandle(file,{create:true})).createWritable();
      await writer.write(encoded);await writer.close();
      const ts=Date.now(),d=new Date(ts);
      const day=[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
      await new Promise((resolve,reject)=>{
        const tx=db.transaction(['frames','segments'],'readwrite',{durability:'strict'});
        tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
        tx.objectStore('segments').add({id,day,start:ts,status:'ready',pinned:false,pinKey:0});
        tx.objectStore('frames').add({id,ts,day,segment:id,url:'https://captured.test/',domain:'captured.test',
          file,bytes:encoded.size,reelOffsetMs:null,stripIndex:null,dpr:1,zoomFactor:1,source:'browser'});
      });
    }
    const tx=db.transaction(['frames','segments']);
    const [frame,segment,count]=await Promise.all([read(tx.objectStore('frames').get(id)),
      read(tx.objectStore('segments').get(id)),read(tx.objectStore('frames').count())]);
    const stored=await (await directory.getFileHandle(file)).getFile();
    const bytes=Array.from(new Uint8Array(await stored.arrayBuffer()));
    if(bytes.length<25||bytes.length>8192||frame?.bytes!==bytes.length||frame?.segment!==segment?.id||count!==1)throw Error('Synthetic vault frame invariant failed');
    const decoded=await createImageBitmap(stored);
    const dimensions=[decoded.width,decoded.height];
    decoded.close();
    return {frame,segment,bytes,dimensions};
  }finally{db.close();}
}
