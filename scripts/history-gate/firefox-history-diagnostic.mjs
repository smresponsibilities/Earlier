import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { frameSnapshot } from './history-fixture-state.mjs';

// Diagnostic mode never responds. Acceptance scenarios use a focused OS key
// only after the helper binds the genuine browser-owned consent controls.
export async function diagnoseFirefoxHistory({setup,evalIn,poll,child,executable,profile,testedSha,receiptDirectory,
  command, navigate, origin, fixtureSite, mode='observe'}) {
  assert(['observe','deny','grant','revoke'].includes(mode));
  if(mode!=='observe') assert(process.env.GITHUB_ACTIONS==='true'&&process.env.RUNNER_ENVIRONMENT==='github-hosted',
    'Firefox permission decisions require a disposable GitHub-hosted runner');
  const decision=mode==='observe'?'observe':mode==='deny'?'deny':'grant';
  const note={testedSha,engine:'signed-mozilla-firefox',scenario:mode==='observe'?'history-native-prompt-diagnostic':'history-native-'+mode,
    verdict:'DIAGNOSTIC_INCOMPLETE',nativeDecision:false,hostedWindows:true,physicalWindows:false};
  const fixtureTail='/welcome.html';
  const permission=()=>evalIn(setup,'browser.permissions.contains({permissions:["history"]})');
  try {
    assert.equal(await evalIn(setup,'location.protocol==="moz-extension:"&&location.pathname==='+JSON.stringify(fixtureTail)),true);
    assert.equal(await evalIn(setup,'browser.i18n.getMessage("extName")==="Earlier" && browser.i18n.getUILanguage().toLowerCase().startsWith("en")'),true,'UIA diagnostic expects Firefox English labels for Earlier');
    note.permissionBefore=await permission();
    assert.equal(note.permissionBefore,false,'Unexpected standing History permission');
    // Firefox BiDi disallows activation/input in this privileged extension tab.
    // Translate the attested renderer hit point into a signed-window-bound
    // OS mouse gesture. The receipt asserts a single trusted activation.
    if(mode!=='observe') {
      assert.equal((await readState(setup,evalIn)).record,null,'Onboarding state already exists');
      assert.equal((await readState(setup,evalIn)).frames,0,'Fresh profile has screenshots');
    }
    const point=JSON.parse(await poll(()=>evalIn(setup,functionSource()),'Could not attest the exact Firefox History request button'));
    assert(Number.isSafeInteger(point.x)&&Number.isSafeInteger(point.y)&&Number.isFinite(point.dpr));
    const framework=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0');
    const pwsh=join(framework,'powershell.exe');
    const out=spawnSync(pwsh,['-STA','-NoProfile','-NonInteractive','-File',
      fileURLToPath(new URL('./windows-firefox-history-uia.ps1',import.meta.url)),
      '-BrowserPid',String(child.pid),'-BrowserExecutable',executable,'-ProfileDirectory',profile,
      '-TestClientX',String(point.x),'-TestClientY',String(point.y),'-TestDpr',String(point.dpr),'-Decision',decision],
      {stdio:['ignore','pipe','pipe'],encoding:'utf8',windowsHide:true,timeout:20000,env:{...process.env,PSModulePath:join(framework,'Modules')}});
    if (out.error || out.status!==0) {
      note.nativeHelperFailure=(out.stderr??'').match(/firefox-history:(?:noninteractive|invalid-signature|ambiguous-signed-profile|exact-request-not-focused)/)?.[0]??'firefox-history:uia-unavailable';
      throw new Error('Firefox UIA helper did not return prompt evidence');
    }
    const evidence=JSON.parse(out.stdout.trim());
    const counts=JSON.parse(await poll(()=>evalIn(setup,'self.earlierHistoryFixture?.trusted ? JSON.stringify(self.earlierHistoryFixture) : ""'),'No trusted Firefox History request click'));
    note.trustedRequestClicks=counts.trusted;note.activeRequestClicks=counts.active;
    assert.equal(counts.trusted,1);assert.equal(counts.active,1);
    for(const key of ['browserForeground','browserProfileBound','directLauncherOwner','titleSeen','historyWarningSeen',
      'allowButtonSeen','denyButtonSeen','ownedPanelSeen','titleInAggregatedText','historyInAggregatedText','exactBoundPanel','scanCapped','ocrAttempted','ocrRead','ocrTitle','ocrWarning','ocrAllow','ocrDeny','splitTitlePanel']) note[key]=evidence[key]===true;
    if(Number.isInteger(evidence.compositeCandidates)&&evidence.compositeCandidates>=0&&evidence.compositeCandidates<=768)note.compositeCandidates=evidence.compositeCandidates;
    if(mode==='observe'){
      assert.equal(evidence.nativeDecision,false);
      note.permissionAfterObservation=await permission();
      assert.equal(note.permissionAfterObservation,false,'Read-only diagnostic changed permission');
      note.verdict=note.browserForeground&&note.browserProfileBound&&note.exactBoundPanel?
        'PROMPT_OBSERVED_NO_DECISION':'PROMPT_NOT_ATTESTED';
    } else {
      assert.equal(note.exactBoundPanel,true,'No unique signed Firefox permission prompt');
      assert.equal(evidence.nativeDecision,true,'No native decision sent');
      note.nativeDecision=true;
      await verifyDecision({setup,evalIn,poll,command,navigate,origin,fixtureSite,mode,note,permission});
      note.verdict='PASS';
    }
  } finally {
    await writeFile(join(receiptDirectory,(mode==='observe'?'history-firefox-prompt-diagnostic':'history-firefox-'+mode)+'.json'),JSON.stringify(note,null,2)+'\n',{flag:'wx'});
    console.log(JSON.stringify(note));
  }
  assert.equal(note.verdict,mode==='observe'?'PROMPT_OBSERVED_NO_DECISION':'PASS','Signed Firefox did not attest the exact native History prompt');
}

async function evaluate(context,evalIn,fn,...args) {
  const expression='(async()=>JSON.stringify(await ('+fn.toString()+')('+args.map(value=>JSON.stringify(value)).join(',')+')))()';
  return JSON.parse(await evalIn(context,expression));
}

async function readState(context,evalIn){
  return evaluate(context,evalIn,async()=>{
    const names=(await indexedDB.databases()).map(row=>row.name);
    const read=request=>new Promise((resolve,reject)=>{
      request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
    });
    async function load(name,store,op){
      if(!names.includes(name))return null;
      const db=await read(indexedDB.open(name));
      try{return await read(op(db.transaction(store).objectStore(store)))??null;}
      finally{db.close();}
    }
    return {
      record:await load('earlier-onboarding','settings',s=>s.get('earlier-privacy-v1')),
      settings:(await browser.storage.local.get('earlier-privacy-v1'))['earlier-privacy-v1']??null,
      frames:await load('earlier-vault-v1','frames',s=>s.count())??0,
    };
  });
}

async function verifyDecision({setup,evalIn,poll,command,navigate,origin,fixtureSite,mode,note,permission}) {
  assert.match(fixtureSite,/^http:\/\/127[.]0[.]0[.]1:[0-9]+$/);
  const grant=mode!=='deny';
  const click=caption=>evaluate(setup,evalIn,label=>{
    const buttons=[...document.querySelectorAll('main button')].filter(button=>
      !button.disabled&&button.getClientRects().length&&button.textContent.trim()===label);
    if(buttons.length!==1)return false;
    buttons[0].click();return true;
  },caption);
  const expected=grant?'Preview ready. Nothing has been saved.':'History access was declined. You can continue without it.';
  await poll(async()=>await evaluate(setup,evalIn,()=>document.querySelector('main [role=status]')?.textContent.trim()??null)===expected,'Firefox native decision did not reach Welcome');
  note.permissionAfterDecision=await permission();
  assert.equal(note.permissionAfterDecision,grant);
  assert.equal(await evaluate(setup,evalIn,()=>!!document.querySelector('[aria-label="Seven-day preview"]')),grant);
  const preview=await readState(setup,evalIn);
  assert.equal(preview.record,null);assert.equal(preview.frames,0);
  note.previewNoPersistence=true;
  for(const label of [grant?'Use this import':'Skip import','Next','Start Visual Timeline']) {
    await poll(()=>click(label),'Could not finish Firefox fixture onboarding');
  }
  const timeline=()=>evaluate(setup,evalIn,()=>document.querySelector('h1')?.textContent==='Your timeline');
  await poll(timeline,'Firefox Timeline did not load');
  const saved=await readState(setup,evalIn);
  assert.equal(saved.record.captureEnabled,false);
  assert.equal(saved.settings.captureEnabled,false);
  assert.equal(saved.frames,0);
  assert(!Object.hasOwn(saved.settings,'history'));
  const rows=saved.record.history;
  assert.equal(rows.length,grant?1:0);
  note.storedRows=rows.length;
  note.zeroFramesBeforeOptionalSeed=true;
  note.captureDisabled=true;
  if(!grant)return;
  assert.deepEqual(Object.keys(rows[0]).sort(),['origin','ts']);
  assert.equal(rows[0].origin,fixtureSite);
  assert(Number.isFinite(rows[0].ts)&&rows[0].ts>=Date.now()-7*86400000&&rows[0].ts<=Date.now());
  note.minimized=true;
  let original;
  if(mode==='revoke'){
    const overview=(await command('browsingContext.create',{type:'tab'})).context;
    try {
      await navigate(overview,origin+'/rewind.html');
      await poll(()=>evaluate(overview,evalIn,async()=>(await indexedDB.databases()).some(x=>x.name==='earlier-vault-v1')),'Firefox fixture vault did not initialize');
      original=await evaluate(overview,evalIn,frameSnapshot,true);
      assert.deepEqual(original.dimensions,[32,32]);
    } finally { await command('browsingContext.close',{context:overview}).catch(()=>{}); }
    assert.equal(await evalIn(setup,'browser.permissions.remove({permissions:["history"]})'),true);
    await poll(async()=>await permission()===false,'Firefox History permission still present after explicit revocation');
    note.revocationTransport='extension-api';
    note.permissionAfterRevoke=false;
  } else {
    assert(await click('Delete imported history'));
  }
  await poll(async()=>(await readState(setup,evalIn)).record?.history.length===0,'Firefox History purge did not become durable');
  await command('browsingContext.reload',{context:setup,wait:'complete'});
  await poll(timeline,'Firefox Timeline did not reload');
  const after=await readState(setup,evalIn);
  assert.equal(after.record.history.length,0);
  assert.equal(after.record.captureEnabled,false);
  assert.equal(after.settings.captureEnabled,false);
  if(mode==='revoke'){
    assert.equal(await permission(),false);
    assert.equal(after.frames,1);
    assert.deepEqual(await evaluate(setup,evalIn,frameSnapshot,false),original);
    note.revocationPurge=true;
    note.seededScreenshotPreserved=true;
  } else {
    assert.equal(after.frames,0);
    note.deleted=true;
  }
}

function functionSource(){
  return '('+(() => {
    if(document.visibilityState!=='visible'||!document.hasFocus())return '';
    const matches=[...document.querySelectorAll('main button')].filter(b=>b.textContent.trim()==='Allow history and preview'&&!b.disabled&&b.getClientRects().length);
    if(matches.length!==1)return '';
    const b=matches[0];
    b.scrollIntoView({block:'nearest',inline:'nearest'});
    b.focus({preventScroll:true});
    if(document.activeElement!==b || !document.hasFocus())return '';
    self.earlierHistoryFixture={trusted:0,active:0};
    b.addEventListener('click',event=>{
      if(event.isTrusted)self.earlierHistoryFixture.trusted++;
      if(event.isTrusted&&navigator.userActivation.isActive)self.earlierHistoryFixture.active++;
    },{once:true});
    const r=b.getBoundingClientRect(),x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);
    if(!b.contains(document.elementFromPoint(x,y)))return '';
    const dpr=devicePixelRatio;
    return JSON.stringify({x:Math.round((mozInnerScreenX+x)*dpr),y:Math.round((mozInnerScreenY+y)*dpr),dpr});
  }).toString()+')()';
}
