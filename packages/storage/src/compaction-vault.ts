import { readRequest } from './vault.ts';
import type { Frame } from './vault.ts';
export interface ReelSnapshot { segmentId: string; version: 1; sources: {id:string; file:string}[] }
export interface ReelCandidate {
  snapshot: ReelSnapshot;
  codec: 'vp9'|'avc';
  reel: ArrayBuffer;
  strip: ArrayBuffer;
  deltas: number[];
  offsets: number[];
  spriteFrames: number[];
}
const validId=/^[a-z0-9-]{1,120}$/i;
const key=(id:string)=>'compaction:'+id;
const UUID=/^(?:reel|strip)-[a-f0-9-]{36}$/;
function ordering(a:Frame,b:Frame) {return a.ts-b.ts || (a.id < b.id ? -1 : a.id === b.id ? 0 : 1);}
function ordered(rows:Frame[]) {return rows.sort(ordering).map(({id,file})=>({id,file}));}
export async function captureReelSnapshot(db:IDBDatabase,segmentId:string):Promise<ReelSnapshot>{
  if(!validId.test(segmentId))throw new Error('Invalid compaction segment ID');
  const tx=db.transaction(['frames','segments']);
  const [segment,rows]=await Promise.all([
    readRequest(tx.objectStore('segments').get(segmentId)),
    readRequest(tx.objectStore('frames').index('by_segment').getAll(segmentId)) as Promise<Frame[]>
  ]);
  if(!segment)throw new Error('Unknown compaction segment');
  return {segmentId,version:1,sources:ordered(rows)};
}
async function sha(bytes:ArrayBuffer) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
}
function checkSignal(signal:AbortSignal) {if(signal.aborted)throw new DOMException('Compaction cancelled','AbortError');}
export async function publishReel(db:IDBDatabase,vault:FileSystemDirectoryHandle,candidate:ReelCandidate,signal:AbortSignal,excluding?:ReadonlySet<string>){
  const {snapshot,codec,reel,strip,deltas,offsets,spriteFrames}=candidate;
  if(snapshot.version!==1 || !validId.test(snapshot.segmentId) || !Array.isArray(snapshot.sources) ||
    snapshot.sources.length<12||snapshot.sources.length>120 || !Array.isArray(deltas)||deltas.length!==3 ||
    deltas.some(n=>!Number.isInteger(n)||n<0||n>6)||!Array.isArray(offsets)||offsets.length!==snapshot.sources.length ||
    offsets.some((n,i)=>n!==i*250)||!Array.isArray(spriteFrames)||spriteFrames.length<12||spriteFrames.length>20||
    spriteFrames.some((n,i)=>!Number.isInteger(n)||n<0||n>=snapshot.sources.length||(i>0&&n<=spriteFrames[i-1]!))||
    !['vp9','avc'].includes(codec)||!(reel instanceof ArrayBuffer)||!(strip instanceof ArrayBuffer)||
    !reel.byteLength||reel.byteLength>32*1024*1024||!strip.byteLength||strip.byteLength>80*1024)throw new Error('Invalid compaction proof');
  const videoMagic=new Uint8Array(reel,0,Math.min(reel.byteLength,8));
  const stripMagic=new Uint8Array(strip,0,Math.min(strip.byteLength,12));
  const ascii=(data:Uint8Array,start:number,end:number)=>String.fromCharCode(...data.slice(start,end));
  if(ascii(stripMagic,0,4)!=='RIFF'||ascii(stripMagic,8,12)!=='WEBP'||
    (codec==='vp9' ? ![0x1a,0x45,0xdf,0xa3].every((x,i)=>videoMagic[i]===x) : ascii(videoMagic,4,8)!=='ftyp')) throw new Error('Compaction container signature mismatch');
  checkSignal(signal);
  const directory=await vault.getDirectoryHandle('compactions',{create:true});
  const staged:string[]=[];
  let possiblyCommitted=false;
  const write=async (prefix:'reel'|'strip',bytes:ArrayBuffer)=>{
    checkSignal(signal);
    const id=prefix+'-'+crypto.randomUUID(); staged.push(id);
    const file=await directory.getFileHandle(id,{create:true});
    // Sync access handles exist in workers; keep the module usable from any lib.
    const writer=await (file as FileSystemFileHandle & {createSyncAccessHandle(): {write(bytes: ArrayBuffer, options?: {at?: number}): number; flush(): void; close(): void}}).createSyncAccessHandle();
    try {if(writer.write(bytes,{at:0})!==bytes.byteLength)throw new Error('Short immutable media write');writer.flush();}
    finally{writer.close();}
    const hash=await sha(bytes);
    const check=await (await file.getFile()).arrayBuffer();
    if(check.byteLength!==bytes.byteLength||await sha(check)!==hash)throw new Error('Immutable media readback failed');
    return {id,bytes:bytes.byteLength,sha256:hash};
  };
  try{
    const [video,sprite]=[await write('reel',reel),await write('strip',strip)];
    const row={id:key(snapshot.segmentId),snapshot,codec,video,sprite,offsets,spriteFrames,deltas};
    checkSignal(signal);
    possiblyCommitted=true;
    const committed=await new Promise<boolean>((resolve,reject)=>{
      const tx=db.transaction(['frames','segments','settings'],'readwrite',{durability:'strict'});
      const abort=()=>{try{tx.abort();}catch{/* already committed */}};
      signal.addEventListener('abort',abort,{once:true});
      tx.onabort=()=>{signal.removeEventListener('abort',abort);reject(signal.aborted?new DOMException('Compaction cancelled','AbortError'):tx.error ?? new Error('Compaction aborted'));};
      let wrote=false;
      tx.oncomplete=()=>{signal.removeEventListener('abort',abort);resolve(wrote);};
      const segment=tx.objectStore('segments').get(snapshot.segmentId);
      const raw=tx.objectStore('frames').index('by_segment').getAll(snapshot.segmentId);
      raw.onsuccess=()=>{
        if(signal.aborted){abort();return;}
        if(!segment.result)return;
        const now=ordered((raw.result as Frame[]).filter(frame=>!excluding?.has(frame.id)));
        if(now.length!==snapshot.sources.length||!now.every((source,i)=>source.id===snapshot.sources[i]?.id&&source.file===snapshot.sources[i]?.file))return;
        tx.objectStore('settings').put(row);
        wrote=true;
      };
    });
    if(!committed){possiblyCommitted=false;throw new Error('Raw frame generation mapping changed');}
    return row;
  }catch(error){
    if(!possiblyCommitted)for(const id of staged)if(UUID.test(id))await directory.removeEntry(id).catch(()=>{});
    throw error;
  }
}
export async function inspectReel(db:IDBDatabase,vault:FileSystemDirectoryHandle,segmentId:string){
  const row=await readRequest(db.transaction('settings').objectStore('settings').get(key(segmentId)));
  if(!row)return undefined;
  const current=await captureReelSnapshot(db,segmentId).catch(()=>undefined);
  if(!current||current.sources.length!==row.snapshot.sources.length||!current.sources.every((source,i)=>source.id===row.snapshot.sources[i]?.id&&source.file===row.snapshot.sources[i]?.file))return undefined;
  try {
    const dir=await vault.getDirectoryHandle('compactions');
    for(const generation of [row.video,row.sprite]){
      if(!UUID.test(generation.id))return undefined;
      const actual=await (await (await dir.getFileHandle(generation.id)).getFile()).arrayBuffer();
      if(actual.byteLength!==generation.bytes||await sha(actual)!==generation.sha256)return undefined;
    }
    return row;
  } catch {return undefined;}
}

export function invalidateCompactions(tx:IDBTransaction,segments:Iterable<string>):void {
  for(const id of segments)tx.objectStore('settings').delete(key(id));
}
export async function currentCompactionFiles(db:IDBDatabase,segments:Iterable<string>):Promise<string[]> {
  const keys=[...new Set(segments)].map(key);
  if(!keys.length)return [];
  const store=db.transaction('settings').objectStore('settings');
  const rows=await Promise.all(keys.map(id=>readRequest(store.get(id))));
  return rows.flatMap(row=>[row?.video?.id,row?.sprite?.id]).filter((id):id is string=>typeof id==='string'&&UUID.test(id));
}
export async function unlinkCompactionFiles(vault:FileSystemDirectoryHandle,files:readonly string[]):Promise<void> {
  if(!files.length)return;
  let dir:FileSystemDirectoryHandle;
  try{dir=await vault.getDirectoryHandle('compactions');}catch{return;}
  for(const file of files)if(UUID.test(file)){
    try { await dir.removeEntry(file); } catch { /* Unreferenced media can be reconciled later. */ }
  }
}
export async function reconcileCompactionFiles(db:IDBDatabase,vault:FileSystemDirectoryHandle):Promise<number> {
  let dir:FileSystemDirectoryHandle;
  try{dir=await vault.getDirectoryHandle('compactions');}catch{return 0;}
  // Only called under the same origin-wide publication lock.
  const store=db.transaction('settings').objectStore('settings');
  const rows=await readRequest(store.getAll(IDBKeyRange.bound('compaction:','compaction:\uffff')));
  const referenced=new Set(rows.flatMap(row=>[row.video?.id,row.sprite?.id]));
  let pruned=0;
  const enumerable=dir as FileSystemDirectoryHandle & {keys():AsyncIterable<string>};
  for await (const id of enumerable.keys())if(UUID.test(id)&&!referenced.has(id)){await dir.removeEntry(id);pruned++;}
  return pruned;
}
