import { DIRECTORY, openVault } from './vault.ts';
import { captureReelSnapshot, inspectReel, publishReel } from './compaction-vault.ts';
import { reclaimAfterPublish } from './reel-redact.ts';
import type { ReelCandidate } from './compaction-vault.ts';
export type ReelRequest =
  | {kind:'snapshot';segmentId:string}
  | {kind:'publish';candidate:ReelCandidate;reclaim?:boolean}
  | {kind:'inspect';segmentId:string};
const scope=self as unknown as DedicatedWorkerGlobalScope;
const waiting=new Map<number,AbortController>();
let queue:Promise<void>=Promise.resolve();
scope.onmessage=({data}:MessageEvent<{id:number;request:ReelRequest}|{cancel:number}>)=>{
  if('cancel' in data){waiting.get(data.cancel)?.abort();return}
  if(waiting.has(data.id)||waiting.size>=2){scope.postMessage({id:data.id,error:'Compaction vault busy'});return;}
  const controller=new AbortController();
  waiting.set(data.id,controller);
  queue=queue.then(async()=>{
    try{
      if(!navigator.locks)throw new Error('Exclusive storage writer lock unavailable');
      const result=await navigator.locks.request(DIRECTORY,{signal:controller.signal},async()=>{
        const db=await openVault();
        try{
          if(data.request.kind==='snapshot')return await captureReelSnapshot(db,data.request.segmentId);
          const directory=await (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY,{create:true});
          if(data.request.kind==='inspect')return await inspectReel(db,directory,data.request.segmentId);
          if(data.request.kind==='publish'){
            const row=await publishReel(db,directory,data.request.candidate,controller.signal);
            // Raw reclamation (T-35) runs only when the caller explicitly opted in.
            return data.request.reclaim===true ? await reclaimAfterPublish(db,directory,row) : row;
          }
          throw new Error('Unrecognized compaction vault operation');
        } finally { db.close(); }
      });
      scope.postMessage({id:data.id,result});
    }catch(error){scope.postMessage({id:data.id,error:error instanceof Error?error.message:'Compaction vault failed'});}
    finally{waiting.delete(data.id);}
  });
};
