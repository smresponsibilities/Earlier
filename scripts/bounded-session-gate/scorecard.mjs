import assert from 'node:assert/strict';
import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
const [input,output,sha]=process.argv.slice(2);
assert(input&&output&&/^[0-9a-f]{40}$/.test(sha));
async function collect(path){
  return (await Promise.all((await readdir(path,{withFileTypes:true}).catch(()=>[])).map(item=>{
    const file=join(path,item.name);
    return item.isDirectory()?collect(file):item.name.endsWith('.json')?readFile(file,'utf8').then(x=>[JSON.parse(x)]).catch(()=>[null]):[];
  }))).flat();
}
const receipts=await collect(input), failures=[], warnings=[];
const lines=['# Earlier bounded tab session, signed hosted Windows','',
  'Exact candidate: '+sha,'','| Browser | Native scenario | Evidence |','| --- | --- | --- |'];
for(const browser of ['chrome','edge']) for(const scenario of ['deny','allow']){
  const rows=receipts.filter(x=>x?.sha===sha&&x.schema===1&&x.browser===browser&&x.scenario===scenario);
  const x=rows[0];
  const common=rows.length===1&&x.status==='MEASURED'&&x.shortcutOnlyFixtureDiff&&x.zeroBeforeOwnerAction&&x.nonSyntheticNetworkBlocked&&
    /^[0-9a-f]{64}$/.test(x.packagePayloadSha256)&&x.nativeConsent?.nativeWarningAndTwoActions&&
    x.nativeConsent?.exactPromptActionFocused&&x.nativeConsent?.nativeDecisionKey&&
    x.nativeConsentControl?.bindingEvidence?.click?.trusted===1&&x.nativeConsentControl?.bindingEvidence?.click?.active===1&&
    x.network?.extensionHttpAttempts===0&&
    x.network?.attributeSyntheticExtensionRequest&&x.network?.proxyInterceptedNonFixture;
  const check=common&&(scenario==='deny'?
    x.denied?.rows===0&&x.denied?.permissionAbsent&&x.denied?.trackLive===false&&
    x.manualAfterDeny?.trustedNativePopup&&x.manualAfterDeny?.previewVisible&&x.manualAfterDeny?.rows===1&&
    x.manualAfterDeny?.originOnly&&x.manualAfterDeny?.permissionAbsent&&x.manualAfterDeny?.trackLive===false:
    x.cachedTabGrant?.outcome==='browser-rejected-pre-consent-tab-grant'&&x.cachedTabGrant?.permissionRetained&&
    x.cachedTabGrant?.zeroTracks&&x.cachedTabGrant?.rowsUnchanged&&
    ['browser-closed-popup-with-live-track','original-popup-visible'].includes(x.freshStartPopup)&&x.permissionBeforeFreshStart?.present&&x.permissionBeforeFreshStart?.zeroTracks&&x.permissionBeforeFreshStart?.rowsUnchanged&&
    x.positive?.rows>=2&&x.positive?.originOnly&&x.positive?.overviewPlayed&&x.positive?.blurStopped&&
    x.races?.length===15&&new Set(x.races.map(r=>r.kind)).size===5&&
    x.races.every(r=>r.stopAttested&&r.sampledBefore===r.sampledAfter&&r.protectedDurableRows===0)&&
    x.explicitStop?.nativeToolbarControl&&x.explicitStop?.permissionGone&&x.explicitStop?.trackLive===false&&x.explicitStop?.noAutoResume&&
    ['remembered-from-native-consent','native-prompt'].includes(x.permissionAlone?.grantPath)&&x.permissionAlone?.granted&&
    x.permissionAlone?.trackLive===false&&x.permissionAlone?.rowsUnchanged&&x.permissionAlone?.revoked&&x.workerKill?.stoppedByCdp&&
    x.workerKill?.watchdogTrackEnded&&x.workerKill?.noAutoResume&&x.network.offscreenObserved);
  if(!check)failures.push(browser+' '+scenario+' did not produce required acceptance');
  const evidence=check?'PASS':x?.phase?('BLOCKED: '+x.phase+' / '+(x.code??'missing-required-proof')):'MISSING';
  lines.push('| '+browser+' | '+scenario+' | '+evidence.replaceAll('|','/')+' |');
  if(scenario==='allow')warnings.push([browser,x?.installWarningComparison??{status:'NOT MEASURED',nativeInstallWarningUi:'NOT MEASURED'}]);
}
if(receipts.length!==4)failures.push('Expected exactly four receipt files');
lines.push('','## Install warning evidence','',
  'Native browser install-warning UI: NOT MEASURED. API responses are predictions for the exact candidate and a counterfactual mandatory declaration, not store warnings or consent UI.');
for(const [browser,evidence] of warnings)lines.push('- '+browser+': '+JSON.stringify(evidence));
lines.push('','Native signed browser profiles and nonce-bound loopback fixture only. Native/browser process memory and raw media buffers are NOT MEASURED. Network counts cover CDP-attributed extension targets within observation scope, including a synthetic positive control. No physical hardware or store sign-off.','');
await mkdir(output,{recursive:true});
await writeFile(join(output,'bounded-session-scorecard.md'),lines.join('\n'));
await writeFile(join(output,'bounded-session-scorecard.json'),JSON.stringify({schema:1,sha,receipts,failures},null,2)+'\n');
if(process.env.GITHUB_STEP_SUMMARY)await appendFile(process.env.GITHUB_STEP_SUMMARY,lines.join('\n'));
if(failures.length){console.error(failures.join('\n'));process.exitCode=1;}

