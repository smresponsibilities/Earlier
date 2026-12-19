import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { launchRawSignedChromium } from '../smoke/raw-signed-chromium.mjs';
import { attestHubAxButton, inspectAxSaveActions } from './edge-hub-ax.mjs';

const brand=process.argv[2]??'edge';
assert(['edge','chrome'].includes(brand),'Native backup gate accepts edge or chrome only');
assert.equal(process.platform,'win32','Signed Save As gate requires an isolated Windows runner');
const testedSha=process.env.EARLIER_EXPECTED_SHA;
const receipts=process.env.EARLIER_SAVE_AS_RECEIPT_DIRECTORY;
assert(/^[0-9a-f]{40}$/.test(testedSha??'') && receipts,'Exact candidate SHA and receipt directory required');
assert.equal(execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),testedSha);
const build=brand==='edge'?'edge-mv3':'chrome-mv3';
const internal=brand==='edge'?'edge':'chrome';
const dist=fileURLToPath(new URL('../../apps/extension/.output/'+build+'/',import.meta.url));
const profile=await mkdtemp(join(tmpdir(),'earlier-raw-save-as-'));
const downloads=join(profile,'synthetic-downloads');
const filename='earlier-metadata-v1.json';
const nativeFile=join(downloads,filename);
const id='12345678-1234-4123-a123-123456789abc';
const missing='12345678-1234-4123-a123-123456789abd';
const fixture={version:1,exclusions:['https://example.com'],labels:[{frameId:id,title:'Restored label'},{frameId:missing,title:'Absent label'}],pins:[id,missing]};
const expected={version:1,exclusions:['https://example.com','https://existing.test'],labels:[{frameId:id,title:'Restored label'}],pins:[id]};
const importInput='details.storage input[type=file]';
const encode=value=>JSON.stringify(value);
let browser,page,phase='profile',version;
let nativeArmStage='not-started',nativeHelperDiagnostic=null;
const noSettings=()=>({promptPref:null,settingsPageReached:false,settingsPrivateAvailable:false,allowlistedPrefs:{}});
let settings=noSettings();
let inputProof=null,exportEvidence=null,exportStatus='other';
let edgeHub={state:'not-attempted',targetType:null,route:null,navigation:null,windowVerified:false,liveWindowMappingUnsupported:false,ignoredKnownLiveBrowserUi:false,exactTargetCount:0,preExistingExact:false,oneFixtureRow:false,oneSaveAs:false,focused:false,enterSent:false};
let code='fixture-failed';

function invoke(page,fn,...args) {
  return page.evaluate('('+fn.toString()+')('+args.map(encode).join(',')+')',{awaitPromise:true});
}
async function until(test, message, budget=8000) {
  const end=Date.now()+budget;
  do {
    const value=await test();
    if(value)return value;
    await delay(100);
  } while(Date.now()<end);
  throw new Error(message);
}
async function writeReceipt(suffix,value) {
  await mkdir(receipts,{recursive:true});
  await writeFile(join(receipts,'signed-'+brand+'-save-as'+suffix+'.json'),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
}
const hasNativeFile=()=>stat(nativeFile).then(s=>s.isFile()).catch(()=>false);
function sanitizedInput(raw) {
  if(!raw || typeof raw!=='object')return null;
  const classes=new Set(['chromium-window','dialog','other']);
  const kinds=new Set(['edge-window','chrome-window','browser-window','chromium-window','dialog-save-as','dialog-other','other','none']);
  const safeCount=value=>Number.isInteger(value)&&value>=0?Math.min(value,20):0;
  const depths=new Set(['not-seen','near-root','nested','deep']);
  const buttonKinds=new Set(['save-as','save','open','keep','discard','cancel','show-in-folder','more-actions','more-options','ellipsis','other']);
  const roles=new Set(['button','split-button','menu-item','pane','group','text','list-item','other']);
  const secondary=raw.edgeSecondaryUia;
  const documentClasses=['none','edge-downloads-value','edge-downloads-legacy-value','unidentified','mixed'];
  const uiPath=p=>p&&typeof p==='object'?{
    ...Object.fromEntries(['rootReached','rootHwndMatches','differentPid','documentSeen','multipleDocuments','depthCapped'].map(k=>[k,p[k]===true])),
    documentClass:documentClasses.includes(p.documentClass)?p.documentClass:'unidentified',
    depth:['not-seen','through-10','through-32','over-32'].includes(p.depth)?p.depth:'not-seen',
  }:null;
  const windows=Array.isArray(secondary?.windows)?secondary.windows.filter(w=>w&&typeof w==='object').slice(0,8).map(w=>({
    ...Object.fromEntries(['rootAvailable','scanCapped','fixturePrefixSeen','fixturePrefixVisible','fixtureVisibleWithoutHwnd','saveAsPrefixVisible','saveAsVisibleEnabled','saveAsVisibleWithoutHwnd'].map(k=>[k,w[k]===true])),
    relevantDepth:depths.has(w.relevantDepth)?w.relevantDepth:'not-seen',
    fixtureNeighborhoodButtons:Array.isArray(w.fixtureNeighborhoodButtons)?[...new Set(w.fixtureNeighborhoodButtons.filter(k=>buttonKinds.has(k)))].slice(0,12):[],
    fixtureNeighborhoodRoles:Array.isArray(w.fixtureNeighborhoodRoles)?[...new Set(w.fixtureNeighborhoodRoles.filter(k=>roles.has(k)))].slice(0,8):[],
    fixtureNeighborhoodVisited:safeCount(w.fixtureNeighborhoodVisited),
    fixturePath:uiPath(w.fixturePath),
    fixtureSaveAsPath:uiPath(w.fixtureSaveAsPath),
    buttonKinds:Array.isArray(w.buttonKinds)?[...new Set(w.buttonKinds.filter(k=>buttonKinds.has(k)))].slice(0,8):[],
  })):[];
  return {
    edgeSecondaryUia:{probeAvailable:secondary?.probeAvailable===true,windowScanCapped:secondary?.windowScanCapped===true,windows},
    secondaryWindowCount:windows.length,
    secondaryWindowHasFilenamePrefix:windows.some(w=>w.fixturePrefixSeen),
    secondaryWindowButtonBuckets:[...new Set(windows.flatMap(w=>w.buttonKinds))],
    browserChromeDepthHit:windows.some(w=>w.relevantDepth!=='not-seen'),
    edgeHandoff:{
      ...Object.fromEntries(['fixtureMatched','saveAsMatched','ambiguous','invoked','verifiedSecondaryRoot','directScanComplete','moreMatched','moreInvoked','menuOpened','menuSaveAsMatched','neighborhoodFixtureMatched','neighborhoodSaveAsMatched','neighborhoodFocusVerified','neighborhoodScanCapped','liveDocumentPruned'].map(k=>[k,raw.edgeHandoff?.[k]===true])),
      liveDocumentClass:documentClasses.includes(raw.edgeHandoff?.liveDocumentClass)?raw.edgeHandoff.liveDocumentClass:'none',
      route:['direct','fixture-menu','fixture-neighborhood'].includes(raw.edgeHandoff?.route)?raw.edgeHandoff.route:'none',
    },
    nativeSaveAs:raw.nativeSaveAs===true,
    dialogOwnership:['same-process','verified-broker'].includes(raw.dialogOwnership)?raw.dialogOwnership:null,
    dialogPidRole:['browser-root','browser-utility'].includes(raw.dialogPidRole)?raw.dialogPidRole:null,
    dialogSubType:['none','util-win'].includes(raw.dialogSubType)?raw.dialogSubType:null,
    brokerValidated:raw.brokerValidated===true,
    brokerAttestationAttempted:raw.brokerAttestationAttempted===true,
    brokerProof:Object.fromEntries(['candidateShape','exactRootOwner','fixtureFilename','attempted','sameSession','sameExecutablePath','expectedPublisherSignature','expectedServiceRole','exactTimestampedLineage'].map(k=>[k,raw.brokerProof?.[k]===true])),
    verifiedBrokerDialogCount:safeCount(raw.verifiedBrokerDialogCount),
    secondaryDialogSeen:raw.secondaryDialogSeen===true,
    secondaryFlyoutSeen:raw.secondaryFlyoutSeen===true,
    heldMs:Number.isFinite(raw.heldMs)&&raw.heldMs>=0?Math.min(raw.heldMs,60000):null,
    browserFlyout:raw.browserFlyout===true,flyoutFilename:raw.flyoutFilename===true,flyoutSaveAs:raw.flyoutSaveAs===true,
    signedForeground:raw.signedForeground===true,ownedNativeDialogSeen:raw.ownedNativeDialogSeen===true,
    sameProcessDialogCount:safeCount(raw.sameProcessDialogCount),anySessionDialogCount:safeCount(raw.anySessionDialogCount),
    sameProcessWindowClasses:Array.isArray(raw.sameProcessWindowClasses)?raw.sameProcessWindowClasses.filter(x=>classes.has(x)).slice(0,8):[],
    foregroundKind:kinds.has(raw.foregroundKind)?raw.foregroundKind:'other',
    guiFocus:typeof raw.guiFocus==='boolean'?raw.guiFocus:null,
    nativeDialogs:Array.isArray(raw.nativeDialogs)?raw.nativeDialogs.filter(x=>x&&typeof x==='object').slice(0,8).map(x=>({
      titleClass:x.titleClass==='save-as'?'save-as':'other',
      ownerChainReachesExpectedBrowser:x.ownerChainReachesExpectedBrowser===true,
      processClass:['expected-browser','other-browser','explorer','other','verified-broker'].includes(x.processClass)?x.processClass:'other',
      brokerValidated:x.brokerValidated===true,
      dialogPidRole:['browser-root','browser-utility'].includes(x.dialogPidRole)?x.dialogPidRole:null,
      dialogSubType:['none','util-win'].includes(x.dialogSubType)?x.dialogSubType:null,
    })):[],
  };
}
const readInputCode=raw=>new Set(['auto-saved','dialog-not-observed','native-window-unavailable','native-input-failed','native-helper-error','invalid-native-arm-signal','export-gui-focus-not-verified','export-scancode-not-sent','foreground-owner-mismatch','foreground-changed-before-export','native-dialog-already-present','native-dialog-changed-during-hold','native-dialog-changed-before-confirm','auto-saved-during-hold','auto-saved-before-confirm','flyout-scancode-not-sent','dialog-scancode-not-sent','broker-attestation-failed','secondary-native-dialog-not-observed','edge-save-as-focus-not-verified','edge-save-as-foreground-not-owned','edge-exact-more-focus-not-verified','edge-exact-more-scancode-not-sent']).has(raw?.code)
  ?raw.code:'native-input-failed';

async function observeSettings() {
  let p;
  try {
    p=await browser.newPage();
    await p.navigate(internal+'://settings/downloads');
    return await invoke(p,async ()=>{
      const read=globalThis.chrome?.settingsPrivate?.getPref;
      const promptPref=typeof read==='function'?await Promise.race([
        new Promise(resolve=>chrome.settingsPrivate.getPref('download.prompt_for_download',p=>resolve(typeof p?.value==='boolean'?p.value:null))),
        new Promise(resolve=>setTimeout(()=>resolve(null),500)),
      ]):null;
      const getAll=globalThis.chrome?.settingsPrivate?.getAllPrefs;
      const settingsPageReached=/^(edge|chrome):\/\/settings\/downloads(?:[/?#]|$)/.test(location.href);
      const observed={};
      if(settingsPageReached&&typeof getAll==='function'){
        const prefs=await Promise.race([
          new Promise(resolve=>chrome.settingsPrivate.getAllPrefs(resolve)),
          new Promise(resolve=>setTimeout(()=>resolve([]),550)),
        ]);
        const allowedBooleans=new Set([
          'download.prompt_for_download','download.directory_upgrade','download.open_pdf_in_system_reader',
          'download_bubble.partial_view_enabled','download_bubble.enabled','download.show_downloads_menu',
          'download.ask_what_to_do_with_each_download','msEdgeDownloads.ask_what_to_do_with_each_download',
        ]);
        const allowedEnums={'download.prompt_status':[0,1,2],'download_bubble.detail_mode':[0,1,2]};
        if(Array.isArray(prefs))for(const item of prefs.slice(0,1500)){
          if(allowedBooleans.has(item?.key)&&typeof item.value==='boolean') observed[item.key]=item.value;
          const values=Object.hasOwn(allowedEnums,item?.key)?allowedEnums[item.key]:null;
          if(values?.includes(item.value))observed[item.key]=item.value;
        }
      }
      return {promptPref,settingsPageReached,settingsPrivateAvailable:typeof getAll==='function',allowlistedPrefs:observed};
    });
  }catch{return noSettings();}
  finally{await p?.close().catch(()=>{});}
}
const hubUrls=new Set(['edge://downloads/hub','edge://downloads/hub/','edge://downloads-hub','edge://downloads-hub/']);
const hubTypes=new Set(['browser_ui','other','webview','page']);
// Edge may label the exact tab we created browser_ui after navigation.
// ID and live tab-strip window mapping, not the target label alone, attest it.
const createdHubType=type=>type==='page'||type==='browser_ui';
async function visibleHubTargets() {
  const out=await browser.send('Target.getTargets',{filter:[{type:'browser',exclude:true},{}]});
  return (out.targetInfos??[]).filter(t=>hubUrls.has(t.url)&&hubTypes.has(t.type)&&typeof t.targetId==='string');
}
function locateHubControl(filename,arm) {
  const r={state:'internal-document-not-verified',oneFixtureRow:false,oneSaveAs:false,focused:false,domMatching:0,domHidden:0,domDisabled:0,domWrapper:0,domEligible:0};
  globalThis.earlierVerifiedEdgeHubRow=null;
  if(window!==window.top||!['edge://downloads/hub','edge://downloads/hub/','edge://downloads-hub','edge://downloads-hub/'].includes(location.href))return r;
  r.state='target-not-visible';
  if(document.visibilityState!=='visible')return r;
  const whole=new RegExp('(?:^|[^\\p{L}\\p{N}_.-])'+filename.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g,'\\$&')+'(?:$|[^\\p{L}\\p{N}_.-])','iu');
  const visible=el=>el.getClientRects().length>0&&el.checkVisibility({visibilityProperty:true,opacityProperty:true});
  const parent=el=>el.assignedSlot??el.parentElement??el.getRootNode()?.host??null;
  const row=el=>['li','tr','downloads-item','edge-downloads-item','download-item','downloads-history-item'].includes(el.localName)||
    ['row','listitem'].includes(el.getAttribute('role'))||/^edge-.*download.*item$/.test(el.localName);
  const walk=(start,limit,visit)=>{
    const roots=[start],visited=new Set();let count=0;
    while(roots.length){
      const root=roots.shift(),w=document.createTreeWalker(root,NodeFilter.SHOW_ELEMENT);
      for(let e=root.nodeType===Node.ELEMENT_NODE?root:w.nextNode();e;e=w.nextNode()){
        if(visited.has(e))continue;
        visited.add(e);
        if(++count>limit)return false;
        if(e.shadowRoot){if(roots.length>=32)return false;roots.push(e.shadowRoot);}
        if(e.localName==='slot'){
          const distributed=e.assignedElements?.({flatten:true})??[];
          if(roots.length+distributed.length>32)return false;
          roots.push(...distributed);
        }
        visit(e);
      }
    }
    return true;
  };
  const rows=new Set();
  if(!walk(document,1800,e=>{
    if(!visible(e))return;
    const text=[e.getAttribute('aria-label'),e.getAttribute('title'),...Array.from(e.childNodes).slice(0,12)
      .filter(n=>n.nodeType===Node.TEXT_NODE).map(n=>n.nodeValue)];
    if(!text.some(t=>typeof t==='string'&&whole.test(t.slice(0,512))))return;
    for(let p=e,d=0;p&&d<8;p=parent(p),d++){
      if(row(p)){rows.add(p);break;}
      if(['body','html','main','ul','ol'].includes(p.localName)||['tree','grid','table','list'].includes(p.getAttribute('role')))break;
    }
  })){r.state='scan-capped';return r;}
  r.oneFixtureRow=rows.size===1;
  if(!r.oneFixtureRow){r.state='fixture-row-not-unique';return r;}
  const only=rows.values().next().value;
  globalThis.earlierVerifiedEdgeHubRow=only;
  const actions=new Set();
  if(!walk(only,160,e=>{
    if(!e.matches('button,[role=button],[role=menuitem],cr-button,fluent-button'))return;
    let onRow=false;
    for(let p=e,d=0;p&&d<12;p=parent(p),d++){
      if(p===only){onRow=true;break;}
      if(row(p))break;
    }
    if(!onRow)return;
    const name=(e.getAttribute('aria-label')||e.getAttribute('title')||e.textContent||'').trim();
    if(!/^Save as(?![\p{L}\p{N}_])/iu.test(name))return;
    r.domMatching++;
    if(e.matches('cr-button,fluent-button'))r.domWrapper++;
    if(!visible(e)){r.domHidden++;return;}
    if(e.disabled||e.getAttribute('aria-disabled')==='true'){r.domDisabled++;return;}
    actions.add(e);
  })){r.state='scan-capped';return r;}
  r.domEligible=actions.size;
  r.oneSaveAs=actions.size===1;
  if(!r.oneSaveAs){r.state=actions.size?'dom-duplicate-exact-save-as':'dom-no-exact-save-as';return r;}
  const button=actions.values().next().value;
  if(arm){
    globalThis.earlierVerifiedEdgeHubAction={button,row:only};
    button.focus({preventScroll:true});
  }
  const previous=globalThis.earlierVerifiedEdgeHubAction;
  let active=document.activeElement;
  while(active?.shadowRoot?.activeElement)active=active.shadowRoot.activeElement;
  r.focused=previous?.button===button&&previous.row===only&&active===button&&document.hasFocus()&&document.visibilityState==='visible';
  r.state=r.focused?'exact-control-focused':'save-as-focus-not-verified';
  return r;
}
async function readHubAxAction(sessionId,phase,expectedBackend) {
  const group='earlier-edge-hub-ax';
  const send=(method,params)=>browser.send(method,params,sessionId);
  const resolveKinds={node:0,missing:0,other:0,rejected:0};
  const reasons=new Set(), shapes=new Set();
  const evidence={axResolveKinds:resolveKinds,axDomReasons:[],axDomShapes:[],axFixtureAncestor:false,
    axPositiveRect:false,axCssVisible:false,axFocusable:false,axAncestorControl:false};
  const safeReasons=new Set(['wrong-document','document-not-visible','fixture-row-unavailable','disabled-or-hidden-ancestor',
    'outside-exact-fixture-row','ambiguous-focusable-ancestor','no-positive-control-rectangle','control-css-hidden',
    'control-not-focusable','eligible','in-page-attestation-rejected']);
  const safeShapes=new Set(['native-button','native-link','explicit-role','custom','tabindex','generic','unavailable']);
  function observe(proof) {
    reasons.add(safeReasons.has(proof?.reason)?proof.reason:'in-page-attestation-rejected');
    shapes.add(safeShapes.has(proof?.shape)?proof.shape:'unavailable');
    for(const [key,flag] of [['axFixtureAncestor','fixtureAncestor'],['axPositiveRect','rect'],['axCssVisible','cssVisible'],
      ['axFocusable','focusable'],['axAncestorControl','ancestorControl']]) evidence[key]||=proof?.[flag]===true;
    evidence.axDomReasons=[...reasons];
    evidence.axDomShapes=[...shapes];
    return proof;
  }
  try{
    const {result:row}=await send('Runtime.evaluate',{expression:'globalThis.earlierVerifiedEdgeHubRow',objectGroup:group});
    if(!row?.objectId||row.subtype!=='node')return {...evidence,axState:'row-object-not-available'};
    let nodes;
    try{({nodes}=await send('Accessibility.queryAXTree',{objectId:row.objectId}));}
    catch{return {...evidence,axState:'query-unsupported'};}
    const {counts,candidates,state}=inspectAxSaveActions(nodes);
    Object.assign(evidence,counts,{axState:state});
    if(!candidates.length)return evidence;
    const eligible=[];
    for(const backendNodeId of candidates){
      let object;
      try{({object}=await send('DOM.resolveNode',{backendNodeId,objectGroup:group}));}
      catch{resolveKinds.rejected++;continue;}
      if(!object?.objectId){resolveKinds.missing++;continue;}
      if(object.subtype!=='node'){resolveKinds.other++;continue;}
      resolveKinds.node++;
      const proof=observe(await invokeAx(object.objectId,'inspect').catch(()=>null));
      if(proof?.eligible)eligible.push({backendNodeId,objectId:object.objectId});
    }
    evidence.axEligible=eligible.length;
    if(eligible.length!==1)return {...evidence,axState:eligible.length?'duplicate-composed-controls':'composed-control-not-eligible'};
    const exact=eligible[0];
    if(expectedBackend!==undefined&&expectedBackend!==exact.backendNodeId)return {...evidence,axState:'ax-control-changed'};
    const proof=observe(await invokeAx(exact.objectId,phase).catch(()=>null));
    if(!proof?.eligible)return {...evidence,axState:'composed-control-not-eligible'};
    return {...evidence,backendNodeId:exact.backendNodeId,axState:proof.focused?'focused':'focus-not-verified',axFocused:proof.focused===true};
  }catch{return {...evidence,axState:'ax-transport-rejected'};}
  finally{await send('Runtime.releaseObjectGroup',{objectGroup:group}).catch(()=>{});}
  async function invokeAx(objectId,phase) {
    // Runtime.callFunctionOn requires a function declaration, not ES export syntax.
    const result=await send('Runtime.callFunctionOn',{objectId,functionDeclaration:attestHubAxButton.toString(),
      arguments:[{value:phase}],returnByValue:true});
    if(result.exceptionDetails)throw new Error('Verified AX object call failed');
    return result.result?.value;
  }
}
function keepAxReceipt(proof) {
  const {backendNodeId,...safe}=proof;
  Object.assign(edgeHub,safe);
  return backendNodeId;
}

async function sameWindowId(targetId) {
  const result=await browser.send('Browser.getWindowForTarget',{targetId});
  return Number.isSafeInteger(result.windowId)&&result.windowId>0?result.windowId:null;
}
const hubRoute=url=>hubUrls.has(url)?(url.startsWith('edge://downloads-hub')?'hyphen-hub':'slash-hub'):null;
async function originalExportPrepared(overview) {
  return invoke(page,overview=>{
    const e=globalThis.earlierNativeBackupExport;
    return location.href===overview&&e?.count===1&&e.trusted===true&&e.active===true&&
      [...document.querySelectorAll('[role="status"]')].some(node=>node.textContent.trim()==='Metadata backup prepared.');
  },overview).catch(()=>false);
}
async function driveEdgeHub(before,isHelperActive,overview) {
  if(!before){edgeHub.state='target-discovery-unsupported';return;}
  edgeHub.preExistingExact=before.length>0;
  if(edgeHub.preExistingExact){edgeHub.state='preexisting-hub-target';return;}
  let sessionId,targetId,topLevel,ignoredLive,released=false,preparedSince=0;
  const eligibleHubTargets=async()=>{
    const raw=await visibleHubTargets();
    edgeHub.exactTargetCount=Math.min(8,raw.length);
    return raw.filter(t=>!(ignoredLive&&t.targetId===ignoredLive.id&&t.type==='browser_ui'&&t.url===ignoredLive.url));
  };
  try{
    const mainWindowId=await sameWindowId(page.targetId);
    if(!mainWindowId){edgeHub.state='overview-window-not-verified';return;}
    const until=Date.now()+7800;
    while(isHelperActive()&&Date.now()<until){
      if(await hasNativeFile()){edgeHub.state='native-file-already-present';return;}
      const prepared=await originalExportPrepared(overview);
      if(!prepared){edgeHub.state='trusted-export-not-prepared';await delay(120);continue;}
      if(!preparedSince)preparedSince=Date.now();
      const hits=await eligibleHubTargets();
      if(hits.length>1){edgeHub.state='ambiguous-hub-target';return;}
      if(ignoredLive&&!topLevel&&hits.length){edgeHub.state='unexpected-hub-target-after-live-rejection';return;}
      if(!hits.length){
        edgeHub.state=ignoredLive?'live-hub-window-mapping-unsupported':'hub-target-not-observed';
        if(targetId||(!ignoredLive&&Date.now()-preparedSince<1250)){await delay(120);continue;}
        // Exactly one deliberate top-level attempt, never an arbitrary browser
        // window and never before the original app has prepared its export.
        if(!(await originalExportPrepared(overview))||await hasNativeFile()||!isHelperActive())return;
        if(await sameWindowId(page.targetId)!==mainWindowId){edgeHub.state='overview-window-not-verified';return;}
        if((await eligibleHubTargets()).length!==0){
          if(ignoredLive){edgeHub.state='unexpected-hub-target-after-live-rejection';return;}
          await delay(120);continue;
        }
        edgeHub.route='top-level';
        topLevel=await browser.newPage();
        targetId=topLevel.targetId;
        sessionId=topLevel.sessionId;
        if((await sameWindowId(targetId))!==mainWindowId){edgeHub.state='hub-window-mismatch';return;}
        edgeHub.windowVerified=true;
        if(!isHelperActive()||await hasNativeFile()){edgeHub.state='native-step-no-longer-needed';return;}
        const nav=await topLevel.send('Page.navigate',{url:ignoredLive?'edge://downloads-hub/':'edge://downloads/hub'});
        if(nav.errorText){edgeHub.state='hub-navigation-rejected';return;}
        const navLimit=Math.min(until,Date.now()+2400);
        let committed=null;
        do{
          committed=await topLevel.evaluate('({url:location.href,ready:document.readyState})').catch(()=>null);
          if(committed?.url!=='about:blank'&&committed?.ready==='complete')break;
          await delay(100);
        }while(isHelperActive()&&Date.now()<navLimit);
        edgeHub.navigation=hubRoute(committed?.url);
        if(!edgeHub.navigation||committed?.ready!=='complete'){edgeHub.state='internal-navigation-not-attested';return;}
        if((await sameWindowId(targetId))!==mainWindowId||!isHelperActive()||await hasNativeFile()){
          edgeHub.state='hub-window-mismatch';return;
        }
        await topLevel.bringToFront();
        continue;
      }
      const [target]=hits;
      edgeHub.targetType=target.type;
      edgeHub.navigation=hubRoute(target.url);
      if(targetId&&targetId!==target.targetId){edgeHub.state='hub-target-changed';return;}
      if(topLevel&&!createdHubType(target.type)){edgeHub.state='top-level-target-type-unverified';return;}
      // Browser UI targets can be observable without having an ordinary
      // Browser.getWindowForTarget mapping. Never attach/input in this case.
      let targetWindowId;
      try{targetWindowId=await sameWindowId(target.targetId);}catch(error){
        if(target.type!=='browser_ui'||targetId||topLevel||ignoredLive||released)throw error;
        targetWindowId=null;
      }
      if(targetWindowId===null&&target.type==='browser_ui'&&!targetId&&!topLevel&&!ignoredLive&&!released){
        ignoredLive={id:target.targetId,url:target.url};
        edgeHub.liveWindowMappingUnsupported=true;
        edgeHub.ignoredKnownLiveBrowserUi=true;
        edgeHub.state='live-hub-window-mapping-unsupported';
        continue;
      }
      if(targetWindowId!==mainWindowId){edgeHub.state='hub-window-mismatch';return;}
      edgeHub.windowVerified=true;
      if(!sessionId){
        edgeHub.route='live-flyout';
        ({sessionId}=await browser.send('Target.attachToTarget',{targetId:target.targetId,flatten:true}));
        targetId=target.targetId;
      }
      const {frameTree}=await browser.send('Page.getFrameTree',{},sessionId);
      if(!hubUrls.has(frameTree?.frame?.url)||frameTree?.frame?.parentId){edgeHub.state='internal-document-not-verified';return;}
      const sample=async arm=>{
        const ret=await browser.send('Runtime.evaluate',{expression:'('+locateHubControl.toString()+')('+JSON.stringify(filename)+','+arm+')',returnByValue:true},sessionId);
        if(ret.exceptionDetails||!ret.result?.value)throw new Error('Attested Hub evaluation failed');
        return ret.result.value;
      };
      Object.assign(edgeHub,await sample(false));
      if(edgeHub.state==='internal-document-not-verified')return;
      if(!edgeHub.oneFixtureRow){await delay(120);continue;}
      const ax=await readHubAxAction(sessionId,'arm');
      const backend=keepAxReceipt(ax);
      const useDom=ax.axState==='query-unsupported';
      if(useDom){
        Object.assign(edgeHub,await sample(true));
        if(!edgeHub.focused){await delay(120);continue;}
      }else if(!ax.axFocused||!Number.isSafeInteger(backend)){
        edgeHub.state='computed-save-as-not-verified';await delay(120);continue;
      }
      const newest=await eligibleHubTargets();
      if(newest.length!==1||newest[0].targetId!==targetId||(topLevel&&!createdHubType(newest[0].type))){edgeHub.state='hub-target-changed';return;}
      if((await sameWindowId(targetId))!==mainWindowId||(await sameWindowId(page.targetId))!==mainWindowId){
        edgeHub.state='hub-window-mismatch';return;
      }
      if(await hasNativeFile()||!isHelperActive()){edgeHub.state='native-step-no-longer-needed';return;}
      Object.assign(edgeHub,await sample(false));
      if(!useDom){
        const final=await readHubAxAction(sessionId,'verify',backend);
        keepAxReceipt(final);
        edgeHub.oneSaveAs=final.axEligible===1;
        edgeHub.focused=final.axFocused===true;
      }
      if(!edgeHub.focused||!edgeHub.oneFixtureRow||!edgeHub.oneSaveAs||!isHelperActive()||released){
        edgeHub.state='save-as-focus-not-verified';return;
      }
      edgeHub.actionSelection=useDom?'raw-dom':'composed-ax';
      // Raw CDP may perform this middle step once; it never satisfies the
      // native-window ownership, actual dialog dwell, or Windows confirm gate.
      released=true;
      edgeHub.state='enter-attempted';
      const key={key:'Enter',code:'Enter',windowsVirtualKeyCode:13,nativeVirtualKeyCode:13};
      await Promise.all([
        browser.send('Input.dispatchKeyEvent',{...key,type:'rawKeyDown'},sessionId),
        browser.send('Input.dispatchKeyEvent',{...key,type:'keyUp'},sessionId),
      ]);
      edgeHub.enterSent=true;
      edgeHub.state='enter-sent';return;
    }
  }catch{edgeHub.state=edgeHub.state==='enter-attempted'?'enter-transport-failed':'hub-inspection-unsupported';}
  finally{if(sessionId)await browser.send('Target.detachFromTarget',{sessionId}).catch(()=>{});}
}

async function observeDownload() {
  let p;
  const missing={downloadsPageReached:false,downloadManagerPresent:false,expectedDownloadPresent:false,expectedDownloadState:'unavailable',
    expectedDownloadVisible:false,expectedSaveAsVisible:false,shadowTreeObserved:false,downloadsPageHasExpectedFilename:false,
    downloadsPageHasSaveAs:false,downloadsPageHasKeepAllow:false,downloadsPageShowsComplete:false,downloadsPageShowsPending:false};
  try {
    p=await browser.newPage();
    await p.navigate(brand==='edge'?'edge://downloads/all':'chrome://downloads/');
    await delay(350);
    return await invoke(p,name=>{
      const downloadsPageReached=/^(edge|chrome):\/\/downloads\//.test(location.href);
      const filenamePattern=new RegExp('(?:^|[^\\p{L}\\p{N}_.-])'+name.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g,'\\$&')+'(?:$|[^\\p{L}\\p{N}_.-])','u');
      const matches=v=>typeof v==='string'&&filenamePattern.test(v.slice(0,512));
      const rowTag=el=>['downloads-item','edge-downloads-item','download-item','downloads-history-item'].includes(el.localName)||/^edge-.*download.*item$/.test(el.localName);
      const managerTag=el=>['downloads-manager','edge-downloads-manager','download-manager'].includes(el.localName);
      const parent=el=>el.parentElement??el.getRootNode()?.host??null;
      const elementVisible=el=>!!(el?.getClientRects().length&&el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}));
      const selector='button,[role=button],[role=menuitem],cr-button,fluent-button';
      const validStates=new Set(['COMPLETE','IN_PROGRESS','INTERRUPTED','CANCELLED','PAUSED','PENDING']);
      const statusValue=el=>String((el.data??el.item??{}).state??'').toUpperCase();
      const attrs=el=>[el.getAttribute('aria-label'),el.getAttribute('title')];
      let manager=false,seen=0,shadows=false,saveAs=false,keepAllow=false,complete=false,waiting=false,state='not-observed';
      const anchors=[], queue=[document];
      // TreeWalker avoids materializing an unbounded querySelectorAll; shadow roots are separately capped.
      while(queue.length&&seen<3000) {
        const walker=document.createTreeWalker(queue.shift(),NodeFilter.SHOW_ELEMENT);
        let el;
        while(seen<3000&&(el=walker.nextNode())) {
          seen++;
          if(el.shadowRoot){shadows=true;if(queue.length<64)queue.push(el.shadowRoot);}
          if(managerTag(el))manager=true;
          if(anchors.length>=16||!elementVisible(el))continue;
          if(attrs(el).some(matches)||Array.prototype.slice.call(el.childNodes,0,24).some(n=>n.nodeType===Node.TEXT_NODE&&matches(n.nodeValue)))anchors.push(el);
        }
      }
      const inspected=new Set();
      for(const anchor of anchors){
        // Prefer a semantic item; for stranger layouts use only bounded local ancestors.
        const candidates=[];
        for(let el=anchor;el&&candidates.length<5;el=parent(el)){
          if(managerTag(el)||['body','html','main','section','ul','ol'].includes(el.localName)||['list','grid','table','tree'].includes(el.getAttribute('role')))break;
          candidates.push(el);
          if(rowTag(el)||['row','listitem'].includes(el.getAttribute('role'))||['li','tr'].includes(el.localName))break;
        }
        for(const row of candidates.reverse()){
          if(inspected.has(row))break;
          const flags={saveAs:false,keepAllow:false,complete:false,waiting:false};
          const roots=[row];let rowSeen=0,otherFile=false;
          while(roots.length&&rowSeen<96){
            const top=roots.shift();
            const walk=document.createTreeWalker(top,NodeFilter.SHOW_ELEMENT);
            let el=top.nodeType===Node.ELEMENT_NODE?top:walk.nextNode();
            for(;el&&rowSeen<96;el=walk.nextNode()){
              rowSeen++;
              if(el.shadowRoot&&roots.length<12)roots.push(el.shadowRoot);
              if(!elementVisible(el))continue;
              const own=Array.prototype.slice.call(el.childNodes,0,12).filter(n=>n.nodeType===Node.TEXT_NODE).map(n=>n.nodeValue).join(' ').slice(0,256).trim();
              const labels=attrs(el).concat(own).filter(v=>typeof v==='string').map(v=>v.slice(0,256).trim());
              if(labels.some(v=>/^[^\\/:*?"<>|\r\n]{1,180}\.[a-z0-9]{1,8}$/i.test(v)&&!matches(v)))otherFile=true;
              if(el.matches(selector)){
                flags.saveAs||=labels.some(v=>/^save as(?:[.…]+)?$/i.test(v));
                flags.keepAllow||=labels.some(v=>/^(?:keep(?: anyway)?|allow(?: download)?)(?:[.…]+)?$/i.test(v));
                for(const nested of Array.prototype.slice.call(el.children,0,6)){
                  const label=(nested.textContent??'').slice(0,64).trim();
                  if(elementVisible(nested)){flags.saveAs||=/^save as(?:[.…]+)?$/i.test(label);flags.keepAllow||=/^(?:keep(?: anyway)?|allow(?: download)?)(?:[.…]+)?$/i.test(label);}
                }
              }
              flags.complete||=labels.some(v=>/^(?:complete|completed|download complete)$/i.test(v));
              flags.waiting||=labels.some(v=>/^(?:pending|in progress|downloading(?:[.…]+)?|awaiting confirmation|waiting(?: for confirmation)?)$/i.test(v));
            }
          }
          if(otherFile||rowSeen>=96)continue;
          inspected.add(row);
          const value=statusValue(row);
          if(validStates.has(value)&&state==='not-observed')state=value;
          saveAs||=flags.saveAs;keepAllow||=flags.keepAllow;
          complete||=flags.complete||value==='COMPLETE';
          waiting||=flags.waiting||['IN_PROGRESS','PENDING','PAUSED'].includes(value);
          if(rowTag(row)||flags.saveAs||flags.keepAllow||flags.complete||flags.waiting||validStates.has(value))break;
        }
      }
      const found=anchors.length>0;
      if(found&&state==='not-observed')state=complete?'COMPLETE':waiting?'PENDING':'other';
      return {downloadsPageReached,downloadManagerPresent:manager,expectedDownloadPresent:found,expectedDownloadState:state,
        expectedDownloadVisible:found,expectedSaveAsVisible:saveAs,shadowTreeObserved:shadows,
        downloadsPageHasExpectedFilename:found,downloadsPageHasSaveAs:saveAs,downloadsPageHasKeepAllow:keepAllow,
        downloadsPageShowsComplete:complete,downloadsPageShowsPending:waiting};
    },filename);
  }catch{return missing;}
  finally{await p?.close().catch(()=>{});}
}

async function storageState() {
  return invoke(page,async id=>{
    const options=(await chrome.storage.local.get('earlier-privacy-v1'))['earlier-privacy-v1'];
    const db=await new Promise((resolve,reject)=>{
      const req=indexedDB.open('earlier-vault-v1');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    });
    const get=request=>new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
    try{
      const tx=db.transaction(['frames','segments','settings']);
      const [frameCount,segment,record]=await Promise.all([
        get(tx.objectStore('frames').count()),get(tx.objectStore('segments').get(id)),get(tx.objectStore('settings').get('overview-edits-v1')),
      ]);
      return {options,frameCount,pinned:segment?.pinned??false,labels:Object.keys(record?.edits??{}).length};
    }finally{db.close();}
  },id);
}
async function seed(reset) {
  await invoke(page,async({id,reset})=>{
    await chrome.storage.local.set({'earlier-privacy-v1':{pauseUntil:1234,excludedDomains:['existing.test']}});
    const db=await new Promise((resolve,reject)=>{
      const req=indexedDB.open('earlier-vault-v1');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    });
    try{
      await new Promise((resolve,reject)=>{
        const tx=db.transaction(['frames','segments','settings'],'readwrite');
        tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);tx.onerror=()=>reject(tx.error);
        const segments=tx.objectStore('segments');
        if(reset){
          tx.objectStore('settings').delete('overview-edits-v1');
          const row=segments.get(id);
          row.onsuccess=()=>{if(!row.result){tx.abort();return;}segments.put({...row.result,pinned:false,pinKey:0});};
          return;
        }
        const ts=Date.now(),d=new Date(ts);
        const day=[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
        tx.objectStore('frames').put({id,ts,day,segment:id,url:'https://captured.test/',domain:'captured.test',file:'fixture.webp',bytes:3,reelOffsetMs:null,stripIndex:null,dpr:1,zoomFactor:1,source:'browser'});
        segments.put({id,day,start:ts,status:'ready',pinned:false,pinKey:0});
      });
    }finally{db.close();}
  },{id,reset});
}
async function visibleText(text) {
  return invoke(page,text=>document.body?.innerText.includes(text)===true,text);
}
async function openStorage() {
  await until(()=>invoke(page,()=>!!document.querySelector('details.storage summary')),'Backup controls did not mount');
  assert(await invoke(page,()=>{
    const details=document.querySelector('details.storage');
    const input=details?.querySelector('input[type=file]');
    if(!details||details.open||!input)return false;
    details.querySelector('summary').click();
    return details.open===true;
  }),'Storage disclosure did not open from its initial closed state');
  await until(()=>invoke(page,()=>!!document.querySelector('details.storage input[type=file]')?.getClientRects().length),'Metadata import control not shown');
}
async function selectFile(file,accept) {
  const doc=await page.send('DOM.getDocument',{depth:0});
  const {nodeId}=await page.send('DOM.querySelector',{nodeId:doc.root.nodeId,selector:importInput});
  assert(nodeId>0,'Expected native extension import input');
  if(accept===undefined){
    await page.send('DOM.setFileInputFiles',{nodeId,files:[file]});
    return;
  }
  const decision=page.waitForEvent('Page.javascriptDialogOpening',{timeout:8000}).then(async message=>{
    assert.equal(message.type,'confirm','Unexpected metadata confirmation type');
    await page.send('Page.handleJavaScriptDialog',{accept});
  });
  await Promise.all([decision,page.send('DOM.setFileInputFiles',{nodeId,files:[file]})]);
}
async function importFixture(name,value,accept) {
  const file=join(profile,name);
  await writeFile(file,JSON.stringify(value),{flag:'wx'});
  await selectFile(file,accept);
}
const enabledInput=()=>invoke(page,()=>document.querySelector('details.storage input[type=file]')?.disabled===false);
const readyLabel=()=>invoke(page,()=>[...document.querySelectorAll('button')].some(b=>{
  const text=(b.getAttribute('aria-label')??'')+' '+(b.textContent??'');
  return text.includes('Restored label')&&text.includes('Pinned');
}));

try{
  const prefFolder=join(profile,'Default');
  await mkdir(prefFolder,{recursive:true});
  await mkdir(downloads,{recursive:true});
  await writeFile(join(prefFolder,'Preferences'),JSON.stringify({
    download:{prompt_for_download:true,default_directory:downloads,directory_upgrade:true},
    savefile:{default_directory:downloads},
  }),{flag:'wx'});
  phase='signed-raw-launch';
  const launched=await launchRawSignedChromium(profile,dist,brand);
  ({browser,version}=launched);
  assert(Number.isInteger(launched.pid)&&launched.pid>0,'Exact signed browser PID was not supplied');
  assert.match(launched.origin,/^chrome-extension:\/\/[a-p]{32}$/,'Invalid loaded package origin');
  const overview=launched.origin+'/rewind.html';
  phase='read-only-settings';
  settings=await observeSettings();
  console.log(JSON.stringify({phase,transport:'raw-cdp',browserOwnedDownloads:true,...settings}));
  assert.equal(settings.promptPref,true,'Signed browser did not report an active native download prompt preference');
  phase='open-clean-overview';
  page=await browser.newPage();
  await page.send('Page.enable');
  await page.navigate(overview);
  await until(()=>visibleText('No saved moments yet.'),'Clean overview did not render');
  phase='open-storage-disclosure';
  await openStorage();
  phase='seed-disposable-vault';
  await seed(false);
  phase='verify-disposable-baseline';
  const baseline=await storageState();
  assert.deepEqual(baseline,{options:{pauseUntil:1234,excludedDomains:['existing.test']},frameCount:1,pinned:false,labels:0});
  phase='reject-history-bearing-import';
  await importFixture('invalid-history.json',{...fixture,history:[{url:'https://private-fixture.test/'}]},true);
  await until(()=>visibleText('Could not import metadata.'),'Invalid history-bearing backup was not rejected');
  assert.deepEqual(await storageState(),baseline,'Rejected history-bearing backup changed local state');
  // Reload so invalid-scheme evidence cannot accidentally reuse a previous error label.
  await page.navigate(overview);
  await openStorage();
  phase='reject-invalid-scheme-import';
  await importFixture('invalid-policy.json',{...fixture,exclusions:['file:///synthetic']},true);
  await until(()=>visibleText('Could not import metadata.'),'Invalid scheme was not rejected');
  assert.deepEqual(await storageState(),baseline,'Invalid scheme changed local state');
  phase='canceled-import';
  await importFixture('canceled.json',fixture,false);
  await until(enabledInput,'Canceled backup did not restore import controls');
  assert.deepEqual(await storageState(),baseline,'Canceled import changed local state');
  phase='valid-import';
  await importFixture('valid.json',fixture,true);
  await until(()=>visibleText('Imported metadata: 1 exclusions added, 1 labels and 1 pins matched, 2 unmatched.'),'Valid import counts differ');
  await until(readyLabel,'Imported label and pin not visible in Overview');
  phase='trusted-export-handoff';
  assert(!(await hasNativeFile()),'Disposable Save As target exists before Export');
  const helper=spawn('pwsh.exe',['-STA','-NoProfile','-NonInteractive','-File',
    fileURLToPath(new URL('./windows-save-as.ps1',import.meta.url)),
    '-ExpectedBinary',launched.executablePath,'-ExpectedFile',nativeFile,'-ExpectedPid',String(launched.pid),
    '-Browser',brand==='edge'?'Edge':'Chrome','-WaitForReadySignal'],
  {windowsHide:true,stdio:['pipe','pipe','pipe']});
  let stdout='',stderr='',timeout=false;
  nativeArmStage='await-helper-ready';
  const readySignal='EARLIER_NATIVE_SAVE_AS_READY';
  helper.stdout.setEncoding('utf8');
  helper.stdout.on('data',chunk=>{stdout=(stdout+chunk).slice(-16384);});
  // Never emit raw stderr (it may contain paths or window titles). Retain a
  // bounded in-memory window solely to classify parser/logic/startup errors.
  helper.stderr.setEncoding('utf8');
  helper.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-4096);});
  helper.stdin.on('error',()=>{}); // A failed/closed helper does not authorize input.
  const finished=new Promise(resolve=>{
    helper.once('error',()=>resolve({status:null,error:true}));
    helper.once('close',status=>resolve({status,error:timeout}));
  });
  const deadline=setTimeout(()=>{timeout=true;helper.kill();},45000);
  let child,hubTask;
  try{
    await until(()=>stdout.split(/\r?\n/).includes(readySignal)||helper.exitCode!==null,'Native helper did not arm',20000);
    assert(stdout.split(/\r?\n/).includes(readySignal)&&helper.exitCode===null,'Native helper exited before readiness');
    nativeArmStage='verify-renderer-focus';
    // Edge may be foregrounding an internal browser page just after its
    // settings readback. Retry only the reversible focus attestation while
    // the helper is blocked on stdin. No input is sent on either attempt.
    const focusExport=()=>invoke(page,async overview=>{
      const buttons=[...document.querySelectorAll('details.storage button')].filter(b=>b.textContent.trim()==='Export metadata backup'&&!b.disabled&&b.getClientRects().length);
      if(buttons.length!==1||location.href!==overview)return false;
      const button=buttons[0];
      button.scrollIntoView({block:'center'});
      button.focus({preventScroll:true});
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      return document.activeElement===button&&document.hasFocus()&&document.visibilityState==='visible';
    },overview);
    await page.bringToFront();
    if(!(await focusExport())){
      await new Promise(resolve=>setTimeout(resolve,150));
      await page.bringToFront();
      assert(await focusExport(),'Exact Export control did not regain focus before the arm signal');
    }
    nativeArmStage='bind-renderer-observation';
    assert(await invoke(page,async overview=>{
      const buttons=[...document.querySelectorAll('details.storage button')].filter(b=>b.textContent.trim()==='Export metadata backup'&&!b.disabled&&b.getClientRects().length);
      if(buttons.length!==1||!document.hasFocus()||document.visibilityState!=='visible')return false;
      const button=buttons[0];
      const state=globalThis.earlierNativeBackupExport={count:0,trusted:false,active:false,keydown:0,keyup:0,buttonBlur:0,windowBlur:0};
      for(const type of ['keydown','keyup']) window.addEventListener(type,event=>{if(event.isTrusted&&event.key==='Enter')state[type]++;},true);
      button.addEventListener('blur',()=>state.buttonBlur++);
      window.addEventListener('blur',()=>state.windowBlur++);
      button.addEventListener('click',event=>{
        state.count++;state.trusted=event.isTrusted;state.active=navigator.userActivation?.isActive===true;
      },{capture:true});
      button.scrollIntoView({block:'center'});
      button.focus({preventScroll:true});
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      return location.href===overview&&document.activeElement===button&&document.hasFocus()&&document.visibilityState==='visible';
    },overview),'Exact Export button did not hold focus after Windows helper startup');
    const before=brand==='edge'?await visibleHubTargets().catch(()=>null):null;
    nativeArmStage='one-shot-arm-sent';
    helper.stdin.end('ARM_EARLIER_EXPORT\n');
    if(brand==='edge')hubTask=driveEdgeHub(before,()=>helper.exitCode===null&&helper.signalCode===null&&!timeout,overview);
    child=await finished;
    await hubTask;
  } finally {
    clearTimeout(deadline);
    if(helper.exitCode===null&&helper.signalCode===null)helper.kill();
    await finished;
    nativeHelperDiagnostic=timeout?'helper-timeout':/ParserError|ParserException|MissingEndCurlyBrace/.test(stderr)?'helper-parser-error':
      /ParameterBinding|NamedParameterNotFound|UnknownParameter/.test(stderr)?'helper-arguments':
      /Add-Type|TypeLoadException/.test(stderr)?'helper-native-type-error':stderr?'helper-stderr-other':null;
  }
  let raw;
  try{raw=JSON.parse(stdout.split(/\r?\n/).filter(line=>line.trim().startsWith('{')).at(-1)??'null');}catch{/* missing helper proof fails closed */}
  inputProof=sanitizedInput(raw);
  const seen=await invoke(page,()=>globalThis.earlierNativeBackupExport??null).catch(()=>null);
  const count=key=>Number.isSafeInteger(seen?.[key])&&seen[key]>=0?Math.min(seen[key],20):0;
  exportEvidence={one:seen?.count===1,trusted:seen?.trusted===true,active:seen?.active===true,
    keydown:count('keydown'),keyup:count('keyup'),buttonBlur:count('buttonBlur'),windowBlur:count('windowBlur')};
  exportStatus=await invoke(page,()=>{
    const values=[...document.querySelectorAll('[role="status"]')].map(el=>el.textContent.trim());
    if(values.includes('Metadata backup prepared.'))return 'prepared';
    if(values.some(value=>value.startsWith('Could not export metadata.')))return 'error';
    return 'other';
  }).catch(()=> 'other');
  code=readInputCode(raw);
  assert(exportEvidence.one&&exportEvidence.trusted&&exportEvidence.active,'Expected one OS-triggered trusted Export activation');
  assert(!child.error&&child.status===0&&inputProof?.nativeSaveAs&&inputProof.heldMs>=2350,'Native signed Save As dialog hold and confirmation did not verify');
  const same=inputProof.dialogOwnership==='same-process'&&inputProof.dialogPidRole==='browser-root'&&inputProof.dialogSubType==='none';
  const broker=inputProof.dialogOwnership==='verified-broker'&&inputProof.dialogPidRole==='browser-utility'&&inputProof.dialogSubType==='util-win'&&inputProof.brokerValidated;
  assert(same||broker,'Native dialog SHA receipt lacks signed browser ownership attestation');
  assert.equal(exportStatus,'prepared','Native Export did not report a prepared backup');
  phase='download-bytes';
  await until(async()=>await stat(nativeFile).then(s=>s.isFile()&&s.size>0&&s.size<65536).catch(()=>false),'Native Save As did not produce the bounded fixture file');
  const payload=await readFile(nativeFile,'utf8');
  assert.deepEqual(JSON.parse(payload),expected,'Native backup contents did not match expected metadata');
  assert(!payload.includes('captured.test')&&!payload.includes('fixture.webp'),'A native backup leaked synthetic capture data');
  assert.equal((await storageState()).options.pauseUntil,1234,'Export changed pause state');
  phase='download-roundtrip';
  // Any disposable Hub tab stays alive through the Windows hold and native
  // confirmation. Only now, after the actual file, restore the Overview.
  await page.bringToFront();
  await seed(true);
  assert.deepEqual(await storageState(),baseline,'Reset of synthetic metadata did not restore baseline');
  await page.navigate(overview);
  await openStorage();
  await selectFile(nativeFile,true);
  await until(()=>visibleText('Imported metadata: 1 exclusions added, 1 labels and 1 pins matched, 0 unmatched.'),'Actual exported file did not round-trip');
  await until(readyLabel,'Restored label and pin did not render after actual-file import');
  const final=await storageState();
  assert.equal(final.frameCount,1);
  assert.equal(final.pinned,true);
  assert.equal(final.labels,1);
  assert.equal(final.options.pauseUntil,1234);
  const receipt={status:'PASS',mode:'native-'+brand+'-save-as',transport:'raw-cdp',testedSha,version,build,browser:brand,
    negativePolicy:true,cancelUnchanged:true,exportStatus,keyboardExport:true,backupRoundtrip:true,delayedMs:inputProof.heldMs,nativeSaveAs:true,
    dialogOwnership:inputProof.dialogOwnership,dialogPidRole:inputProof.dialogPidRole,dialogSubType:inputProof.dialogSubType,
    brokerValidated:inputProof.brokerValidated,browserFlyout:inputProof.browserFlyout,
    edgeHandoff:inputProof.edgeHandoff,edgeHub,physicalWindows:false};
  phase='receipt';
  await writeReceipt('',receipt);
  console.log(JSON.stringify(receipt));
}catch{
  const trusted=exportEvidence?.one&&exportEvidence?.trusted&&exportEvidence?.active;
  const actualFile=await hasNativeFile();
  const nativeStage=['trusted-export-handoff','download-bytes','download-roundtrip','receipt'].includes(phase);
  const classified=phase==='trusted-export-handoff'&&!trusted?'trusted-export-not-observed'
    :phase==='trusted-export-handoff'&&actualFile&&!inputProof?.nativeSaveAs?'auto-saved'
      :phase==='trusted-export-handoff'?code:'fixture-failed';
  const download=nativeStage&&browser?await observeDownload():null;
  const diagnostic={status:'FAIL',testedSha,transport:'raw-cdp',browser:brand,version,phase,code:classified,
    expectedFixtureFileExists:actualFile,exportEvidence,exportStatus,settings,inputProof,nativeHelperCode:inputProof?code:null,
    nativeArmStage,nativeHelperDiagnostic,download,edgeHub,nativeSaveAs:false,physicalWindows:false};
  await writeReceipt('-diagnostic',diagnostic);
  console.error(JSON.stringify(diagnostic));
  process.exitCode=1;
}finally{
  try{await browser?.close();}
  finally{await rm(profile,{recursive:true,force:true,maxRetries:4,retryDelay:200});}
}

