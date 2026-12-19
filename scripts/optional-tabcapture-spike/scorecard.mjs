import {readdir,readFile,mkdir,writeFile,appendFile} from 'node:fs/promises';
import {join} from 'node:path';
import assert from 'node:assert/strict';

const [root,dest,sha]=process.argv.slice(2);
assert(root&&dest&&/^[0-9a-f]{40}$/.test(sha));
async function collect(dir) {
  const entries=await readdir(dir,{withFileTypes:true}).catch(()=>[]);
  return (await Promise.all(entries.map(e=>{const p=join(dir,e.name);return e.isDirectory()?collect(p):e.name.endsWith('.json')?readFile(p,'utf8').then(JSON.parse).then(x=>[x]):[];}))).flat();
}
const all=await collect(root);
const receipts=all.filter(x=>x.schema===1&&x.sha===sha).sort((a,b)=>(a.engine+'-'+a.scenario).localeCompare(b.engine+'-'+b.scenario));
const issues=[];
if(receipts.length!==all.length)issues.push('Foreign or unstamped receipts excluded');
let measured=0;
const rows=['# Hosted signed Windows optional tab capture','', 'Exact checkout: '+sha,'',
  '| Browser | Scenario | Status | Branch evidence |','| --- | --- | --- | --- |'];
for(const engine of ['chrome','edge'])for(const scenario of ['deny','allow']){
  const lane=receipts.filter(r=>r.engine===engine&&r.scenario===scenario),r=lane[0],d=r?.diagnostics??{};
  let status=r?.status??'MISSING';
  if(lane.length!==1)issues.push('Expected exactly one receipt for '+engine+' '+scenario);
  let valid=r?.manifest?.permissions?.includes('tabCapture')===false&&
    r?.manifest?.optional_permissions?.includes('tabCapture')===true&&
    (r?.manifest?.host_permissions?.length??0)===0&&(r?.manifest?.optional_host_permissions?.length??0)===0&&
    d.browser?.signed===true&&d.freshInstall?.rows===0&&d.freshInstall?.grant===false&&
    d.network?.attributedRequestCount===0&&d.network?.positiveControl?.proxyIntercepted===true;
  if(scenario==='deny')valid=valid&&d.nativeDecision?.terminal==='denied'&&d.denied?.rows===0&&d.denied?.streamLive===false;
  else valid=valid&&d.nativeDecision?.terminal==='granted'&&d.optionalLive?.actualFrame?.rows===1&&d.optionalLive?.calibrated===true&&
    d.explicitStop?.removed===true&&d.explicitStop?.grantStillPresent===false&&d.explicitStop?.trackLive===false&&d.explicitStop?.rowsUnchanged===true&&
    d.restart?.regrantAloneDidNotStart===true&&d.restart?.nativeToolbarRequired===true&&d.finalVault?.rows===2&&
    d.finalVault?.magentaPersistedToDisk===0&&r.race?.length===15&&d.focusSafety?.streamEndedOnWindowBlur===true;
  if(status==='MEASURED'){
    if(valid&&lane.length===1)measured++;
    else{status='MEASUREMENT REJECTED';issues.push('Incomplete attestation: '+engine+' '+scenario);}
  }
  const bits=[d.browser?.version,r?.failure].filter(Boolean);
  if(status==='MEASURED')bits.push(scenario==='deny'?'Attested native Deny, no stream or durable rows':
    'Genuine optional stream + WebP; Stop readback revoked and tracks ended; explicit restart; '+r.raceFramesSampled+' race samples / 15 attempts');
  rows.push('| '+[engine,scenario,status,bits.join('; ')||'No exact-head receipt'].join(' | ')+' |');
}
rows.push('','No production activation or permission changes. Chrome maintains tab capture across page navigations; an ended stream before an instrumented sample is not proof no unobserved native buffer acquired protected pixels. The artifact does not certify transient OPFS staging, real-user UX, an OS-installed-store prompt, or native Firefox support. A production design would need worker-loss/expiry lease and an independent stronger route boundary.');
for(const issue of issues)rows.push('- '+issue);
await mkdir(dest,{recursive:true});
const md=rows.join('\n')+'\n';
await writeFile(join(dest,'optional-tabcapture-audit.md'),md);
await writeFile(join(dest,'optional-tabcapture-audit.json'),JSON.stringify({schema:1,sha,planned:4,measured,issues,receipts},null,2)+'\n');
if(process.env.GITHUB_STEP_SUMMARY)await appendFile(process.env.GITHUB_STEP_SUMMARY,md);
if(measured!==4||issues.length)process.exitCode=1;
