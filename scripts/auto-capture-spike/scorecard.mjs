import assert from 'node:assert/strict';
import {readdir,readFile,mkdir,writeFile,appendFile} from 'node:fs/promises';
import {join} from 'node:path';
const [root,dest,sha]=process.argv.slice(2);
assert(root&&dest&&/^[0-9a-f]{40}$/.test(sha));
const collect=async dir=>(await Promise.all((await readdir(dir,{withFileTypes:true}).catch(()=>[])).map(async item=>{
  const f=join(dir,item.name);
  return item.isDirectory()?collect(f):item.name.endsWith('.json')?[JSON.parse(await readFile(f,'utf8'))]:[];
}))).flat();
const all=(await collect(root)).sort((a,b)=>[a.engine,a.platform,a.variant??''].join('/').localeCompare([b.engine,b.platform,b.variant??''].join('/')));
const receipts=all.filter(r=>r.schema===1&&r.sha===sha);
const issues=[];
if(receipts.length!==all.length)issues.push('Mixed or unstamped receipts excluded');
const targets=[['chromium','linux'],['chromium','win32'],['edge','win32'],['firefox','linux'],['firefox','win32']];
const lines=['# Earlier synthetic auto-capture A/B scorecard','',
  'Exact head: '+sha,'',
  '| Browser | Lane | State | Protected frames seen pre-check / attempted (other tab) | Protected frames seen pre-check / attempted (same tab) | Final OPFS canary files | Total durable rows | Main worker gzip | Sampled JS heap peak delta (worker / renderer / offscreen) | Acquisition p50 / p95 ms |',
  '| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | --- |'];
let comparable=0;
const display=v=>v??'NOT MEASURED';
function summarize(r,k) {
  if(!r||!Array.isArray(r.race))return 'NOT MEASURED';
  const n=r.race.filter(x=>x.kind===k);
  return n.length?n.filter(x=>x.magenta===true).length+'/'+n.length+' ('+n.filter(x=>typeof x.magenta==='boolean').length+' sampled)':'NOT MEASURED';
}
for(const [engine,platform] of targets) {
  for(const [alias,variant] of [['A','option-a-all-urls'],['B','option-b-tab-capture']]) {
    const matches=receipts.filter(x=>x.engine===engine&&x.platform===platform&&(x.variant===variant||(engine==='firefox'&&alias==='B'&&!x.variant)));
    if(matches.length>1)issues.push('Duplicate lane receipts: '+engine+' '+platform+' '+alias);
    const r=matches[0],d=r?.diagnostics??{};
    let state=engine==='firefox'&&alias==='B'?display(r?.variantB):r?.status??'MISSING';
    if(state==='MEASURED') {
      const shape=Array.isArray(r.race)&&r.race.length===15&&r.race.filter(x=>x.kind==='tab-switch').length===5&&
        r.race.filter(x=>x.kind==='same-tab-navigation').length===10&&d.magentaPositiveCalibration?.raw===true&&
        d.finalVault?.magentaPersistedToDisk===0&&d.finalVault.rows===2&&d.finalVault.files===2&&
        d.finalVault.groups===1&&d.finalVault.originOnly===true;
      if(shape&&matches.length===1) comparable++;
      else {
        state='MEASUREMENT REJECTED';
        issues.push('Failed calibration, race, or durable proof: '+engine+' '+platform+' '+alias);
      }
    }
    const p=d.performance;
    lines.push('| '+[engine+' / '+platform,alias,state,summarize(r,'tab-switch'),summarize(r,'same-tab-navigation'),
      display(d.finalVault?.magentaPersistedToDisk),display(d.finalVault?.rows),display(d.backgroundGzipBytes),
      p?[display(p.workerHeapSamplePeakDelta),display(p.rendererHeapSamplePeakDelta),display(p.offscreenHeapSamplePeakDelta)].join(' / '):'NOT MEASURED',p?p.p50AcquisitionMs+' / '+p.p95AcquisitionMs+' ('+p.latencySampleCount+' samples)':'NOT MEASURED'].join(' | ')+' |');
  }
}
lines.push('','- This is CI-only test material, not a product auto-capture permission or release recommendation.',
  '- The race pauses after the real pre-check and resumes after fixture navigation/tab activation. It is a deterministic stale-snapshot stress test, not a field rate estimate.',
  '- A missing or ended sample is not a captured clean frame. It remains in the attempted denominator and is broken out above.',
  '- Final durable OPFS/IDB sweep is not proof about transient OPFS staging, all-RAM stream contents, or behavior outside this synthetic fixture.',
  '- Heap data is sampled JS heap for matched CDP targets, not OS process RSS or continuous peak. Latency is observed sample acquisition excluding consent; the tiny sample count is printed. Resource numbers do not prove production performance.',
  '- Firefox Variant A requires real GeckoDriver/BiDi matrix receipt; Firefox Variant B probe measures availability only. Network scope is the CDP fixture and non-forwarding loopback proxy only when the corresponding positive controls were observed.',
  '- Exact raw receipts include manifest, grant state, optional permission or reason, attribution scope, and failure stage. Hosted unpacked load is not evidence of Web Store attribution.',
  '- Consent/OPFS/dHash are real when MEASURED; race scheduling is test-controlled and no production autonomous scheduler is validated.');
for(const r of receipts.filter(x=>x.variant==='option-a-loopback-diagnostic'))lines.push('- Separate pregranted loopback-only diagnostic ('+r.engine+'/'+r.platform+'): '+(r.diagnostics?.loopbackOnly?.actual?.reason??r.failure??'unmeasured')+'. Never scored as real Variant A consent/capture.');
for(const issue of issues){lines.push('- '+issue);console.error(issue);}
for(const r of receipts.filter(x=>x.failure))lines.push('- '+[r.engine,r.platform,r.variant??'',r.phase??'',r.failure].join(' '));
await mkdir(dest,{recursive:true});
const md=lines.join('\n')+'\n';
await writeFile(join(dest,'auto-capture-ab-scorecard.md'),md);
await writeFile(join(dest,'auto-capture-ab-scorecard.json'),JSON.stringify({schema:1,sha,comparableCaptureLanes:comparable,plannedCaptureLanes:8,issues,receipts},null,2)+'\n');
if(process.env.GITHUB_STEP_SUMMARY)await appendFile(process.env.GITHUB_STEP_SUMMARY,md);
if(issues.length||comparable!==8||receipts.filter(x=>x.engine==='firefox'&&x.status==='CAPABILITY PROBE ONLY').length!==2) process.exitCode=1;
