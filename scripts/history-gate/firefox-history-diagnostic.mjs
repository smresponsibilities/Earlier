import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Written by either exact prompt observation or a bounded, explicitly missing result.
// Never dismiss or accept through UIA, BiDi, JavaScript, or keyboard input.
export async function diagnoseFirefoxHistory({setup,evalIn,poll,command,child,executable,profile,testedSha,receiptDirectory}) {
  const note={testedSha,engine:'signed-mozilla-firefox',scenario:'history-native-prompt-diagnostic',
    verdict:'DIAGNOSTIC_INCOMPLETE',nativeDecision:false,hostedWindows:true,physicalWindows:false};
  const fixtureTail='/welcome.html';
  const permission=()=>evalIn(setup,'browser.permissions.contains({permissions:["history"]})');
  try {
    assert.equal(await evalIn(setup,'location.protocol==="moz-extension:"&&location.pathname==='+JSON.stringify(fixtureTail)),true);
    assert.equal(await evalIn(setup,'browser.i18n.getMessage("extName")==="Earlier" && browser.i18n.getUILanguage().toLowerCase().startsWith("en")'),true,'UIA diagnostic expects Firefox English labels for Earlier');
    note.permissionBefore=await permission();
    assert.equal(note.permissionBefore,false,'Unexpected standing History permission');
    await command('browsingContext.activate',{context:setup});
    const point=JSON.parse(await poll(()=>evalIn(setup,functionSource()),'Could not attest Firefox History request button'));
    await command('input.performActions',{context:setup,actions:[{type:'pointer',id:'earlier-history-fixture',
      parameters:{pointerType:'mouse'},actions:[
        {type:'pointerMove',x:point.x,y:point.y,duration:0,origin:'viewport'},
        {type:'pointerDown',button:0},{type:'pointerUp',button:0}
      ]}]});
    const counts=JSON.parse(await poll(()=>evalIn(setup,'self.earlierHistoryFixture?.trusted ? JSON.stringify(self.earlierHistoryFixture) : ""'),'No trusted Firefox History request click'));
    note.trustedRequestClicks=counts.trusted;note.activeRequestClicks=counts.active;
    assert.equal(counts.trusted,1);assert.equal(counts.active,1);
    const framework=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0');
    const pwsh=join(framework,'powershell.exe');
    const out=spawnSync(pwsh,['-STA','-NoProfile','-NonInteractive','-File',
      fileURLToPath(new URL('./windows-firefox-history-uia.ps1',import.meta.url)),
      '-BrowserPid',String(child.pid),'-BrowserExecutable',executable,'-ProfileDirectory',profile],
      {stdio:['ignore','pipe','pipe'],encoding:'utf8',windowsHide:true,timeout:20000,env:{...process.env,PSModulePath:join(framework,'Modules')}});
    if (out.error || out.status!==0) {
      note.nativeHelperFailure=(out.stderr??'').match(/firefox-history:(?:noninteractive|invalid-signature|ambiguous-signed-profile)/)?.[0]??'firefox-history:uia-unavailable';
      throw new Error('Firefox UIA helper did not return prompt evidence');
    }
    const evidence=JSON.parse(out.stdout.trim());
    for(const key of ['browserForeground','browserProfileBound','directLauncherOwner','titleSeen','historyWarningSeen',
      'allowButtonSeen','denyButtonSeen','exactBoundPanel','scanCapped']) note[key]=evidence[key]===true;
    assert.equal(evidence.nativeDecision,false);
    note.permissionAfterObservation=await permission();
    assert.equal(note.permissionAfterObservation,false,'Read-only diagnostic changed permission');
    note.verdict=note.browserForeground&&note.browserProfileBound&&note.exactBoundPanel?
      'PROMPT_OBSERVED_NO_DECISION':'PROMPT_NOT_ATTESTED';
  } finally {
    await writeFile(join(receiptDirectory,'history-firefox-prompt-diagnostic.json'),JSON.stringify(note,null,2)+'\n',{flag:'wx'});
    console.log(JSON.stringify(note));
  }
  assert.equal(note.verdict,'PROMPT_OBSERVED_NO_DECISION','Signed Firefox diagnostic could not bind the exact native prompt');
}

function functionSource(){
  return '('+(() => {
    if(document.visibilityState!=='visible'||!document.hasFocus())return '';
    const matches=[...document.querySelectorAll('main button')].filter(b=>b.textContent.trim()==='Allow history and preview'&&!b.disabled&&b.getClientRects().length);
    if(matches.length!==1)return '';
    const b=matches[0];
    b.scrollIntoView({block:'nearest',inline:'nearest'});
    const r=b.getBoundingClientRect(),x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);
    if(!b.contains(document.elementFromPoint(x,y)))return '';
    self.earlierHistoryFixture={trusted:0,active:0};
    b.addEventListener('click',event=>{
      if(event.isTrusted)self.earlierHistoryFixture.trusted++;
      if(event.isTrusted&&navigator.userActivation.isActive)self.earlierHistoryFixture.active++;
    },{once:true});
    return JSON.stringify({x,y});
  }).toString()+')()';
}
