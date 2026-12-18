import type { Compaction, IdlePermit } from './compaction.ts';

type Verified = Extract<Compaction,{kind:'verified'}>;
export interface CompactionManifest {
  version: 1;
  segmentId: string;
  expectedRevision: string;
  codec: Verified['codec'];
  frameIds: readonly string[];
  offsets: readonly number[];
  spriteFrames: readonly number[];
  reel: { id: string; sha256: string; bytes: number };
  strip: { id: string; sha256: string; bytes: number };
}
export interface CompactionJournal {
  /** Exclusively-owned immutable writes; neither operation makes files live. */
  stage(blob: Blob): Promise<string>;
  read(id: string): Promise<Blob>;
  /** Atomic metadata compare-and-swap. A false result guarantees no commit. */
  compareAndSwap(manifest:CompactionManifest):Promise<boolean>;
  /** Removes only uncommitted staged files; caller never passes live IDs. */
  discard(id:string):Promise<void>;
}
async function sha(blob:Blob) {
  const bytes=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
export async function publishVerifiedCompaction(args:{
  journal:CompactionJournal; outcome:Verified; segmentId:string; revision:string;
  expectedFrameIds:readonly string[]; permit:IdlePermit;
}):Promise<CompactionManifest> {
  const {journal,outcome,segmentId,revision,expectedFrameIds,permit}=args;
  if(!segmentId || !revision || expectedFrameIds.length!==outcome.frameIds.length ||
    expectedFrameIds.some((id,i)=>outcome.frameIds[i]!==id || outcome.offsets[i]!==i*250) ||
    outcome.offsets.length!==expectedFrameIds.length || outcome.deltas.length!==3 || outcome.deltas.some(n=>!Number.isInteger(n)||n<0||n>6) ||
    !outcome.spriteFrames.length || outcome.spriteFrames.some((i,k)=>!Number.isInteger(i)||i<0||i>=expectedFrameIds.length||(k>0&&i<=outcome.spriteFrames[k-1]!)) ||
    outcome.sprite.type!=='image/webp' || outcome.media.type!==(outcome.codec==='vp9'?'video/webm':'video/mp4')) throw new Error('Compaction proof invalid');
  const idle=()=>{if(permit.signal.aborted||!permit.stillIdle()) throw new DOMException('Compaction paused','AbortError');};
  const staged:string[]=[];
  const checked=async(blob:Blob)=>{
    idle();
    const id=await journal.stage(blob);
    if(!id||staged.includes(id)) throw new Error('Invalid immutable generation identity');
    staged.push(id);
    const check=await journal.read(id);
    const sha256=await sha(blob);
    if(check.size!==blob.size||await sha(check)!==sha256) throw new Error('Staged media failed integrity readback');
    return {id,sha256,bytes:blob.size};
  };
  let possiblyCommitted=false;
  try {
    const reel=await checked(outcome.media);
    const strip=await checked(outcome.sprite);
    idle();
    const manifest:CompactionManifest={version:1,segmentId,expectedRevision:revision,codec:outcome.codec,
      frameIds:[...outcome.frameIds],offsets:[...outcome.offsets],spriteFrames:[...outcome.spriteFrames],reel,strip};
    // A crash during CAS can leave an ambiguous commit; don't delete either staged
    // generation. Recovery must resolve metadata before deleting any file.
    possiblyCommitted=true;
    if(!await journal.compareAndSwap(manifest)) {
      possiblyCommitted=false;
      throw new Error('Compaction revision changed');
    }
    return manifest;
  } catch(error) {
    if(!possiblyCommitted) for(const id of staged) await journal.discard(id).catch(()=>{});
    throw error;
  }
}
