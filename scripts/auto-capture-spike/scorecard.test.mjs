import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const sha='a'.repeat(40);
const command=new URL('./scorecard.mjs',import.meta.url);
const platformCases=[['chromium','linux'],['chromium','win32'],['edge','win32'],['firefox','linux'],['firefox','win32']];
const set=()=>{
  const cases=[];
  for(const [engine,platform] of platformCases) {
    if(engine==='firefox')cases.push({schema:1,sha,engine,platform,variantB:'NOT SUPPORTED',status:'CAPABILITY PROBE ONLY'});
    for(const variant of ['option-a-all-urls','option-b-tab-capture']) {
      if(engine==='firefox'&&variant==='option-b-tab-capture')continue;
      cases.push({schema:1,sha,engine,platform,variant,status:'MEASURED',
        race:Array.from({length:15},(_,i)=>({kind:i%3?'same-tab-navigation':'tab-switch',...(variant==='option-a-all-urls'?{magenta:true}:{reason:'stream-ended'})})),
        diagnostics:{magentaPositiveCalibration:{raw:true},finalVault:{magentaPersistedToDisk:0,rows:2,files:2,groups:1,originOnly:true}}});
    }
  }
  return cases;
};
async function run(receipts,assertReport=true){
  const folder=await mkdtemp(join(tmpdir(),'earlier-score-test-'));
  try {
    const raw=join(folder,'raw'), score=join(folder,'score');
    await mkdir(raw);
    await Promise.all(receipts.map((r,i)=>writeFile(join(raw,i+'.json'),JSON.stringify(r))));
    const env={...process.env};
    delete env.GITHUB_STEP_SUMMARY;
    const result=spawnSync(process.execPath,[fileURLToPath(command),raw,score,sha],{encoding:'utf8',env});
    if(!assertReport)return result;
    return {...result,report:JSON.parse(await readFile(join(score,'auto-capture-ab-scorecard.json'),'utf8')),
      markdown:await readFile(join(score,'auto-capture-ab-scorecard.md'),'utf8')};
  } finally {await rm(folder,{recursive:true,force:true});}
}
test('scored capture requires eight real lanes; ended streams are not clean samples',async()=>{
  const {status,report,markdown}=await run(set());
  assert.equal(status,0);
  assert.equal(report.comparableCaptureLanes,8);
  assert.match(markdown,/0\/5 \(0 sampled\)/);
  assert.match(markdown,/5\/5 \(5 sampled\)/);
});
test('a missing lane writes an incomplete scorecard and fails',async()=>{
  const rows=set().slice(0,-1);
  const {status,report,markdown}=await run(rows);
  assert.equal(status,1);
  assert.equal(report.comparableCaptureLanes,7);
  assert.match(markdown,/MISSING/);
});
test('mixed-sha receipts are rejected before interpretation',async()=>{
  const rows=set();
  rows[0].sha='b'.repeat(40);
  const {status,stderr}=await run(rows,false);
  assert.equal(status,1);
  assert.match(stderr,/Mixed or unstamped receipts/);
});
test('a canary on disk fails without discarding the raw evidence',async()=>{
  const rows=set();
  rows[0].diagnostics.finalVault.magentaPersistedToDisk=1;
  const {status,report,markdown}=await run(rows);
  assert.equal(status,1);
  assert.equal(report.comparableCaptureLanes,7);
  assert.match(markdown,/MEASUREMENT REJECTED/);
  assert.equal(report.receipts.find(x=>x.engine==='chromium'&&x.platform==='linux'&&x.variant==='option-a-all-urls').diagnostics.finalVault.magentaPersistedToDisk,1);
});
