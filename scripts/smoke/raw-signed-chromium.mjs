import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const frameLimit=16*1024*1024;
const safeMethod=/^[A-Za-z][A-Za-z0-9]*\.[A-Za-z][A-Za-z0-9]*$/;

export function createRawCdpTransport(writer,reader) {
  let seq=0, buffered=Buffer.alloc(0), closed=false;
  const pending=new Map(), observers=new Set();
  function finish() {
    if(closed)return;
    closed=true;
    for(const item of [...pending.values(),...observers]) item.reject(new Error('Raw browser CDP pipe closed'));
  }
  function wait(set,item,timeout,label) {
    return new Promise((resolve,reject)=>{
      const key=item.id;
      const remove=()=>{clearTimeout(timer);set.delete(key)};
      const timer=setTimeout(()=>{remove();reject(new Error(label+' timed out'))},timeout);
      const entry={...item,resolve:value=>{remove();resolve(value)},reject:error=>{remove();reject(error)}};
      set.set(key,entry);
    });
  }
  // Browser pipe CDP frames contain UTF-8 JSON terminated by NUL, not newlines.
  reader.on('data',chunk=>{
    if(closed)return;
    buffered=Buffer.concat([buffered,chunk]);
    let cut;
    while((cut=buffered.indexOf(0))!==-1){
      if(cut>frameLimit){finish();return}
      const frame=buffered.subarray(0,cut);
      buffered=buffered.subarray(cut+1);
      if(!frame.length)continue;
      let msg;
      try{msg=JSON.parse(frame.toString('utf8'));}catch{finish();return}
      if(msg.id!==undefined){
        const entry=pending.get(msg.id);
        if(!entry)continue;
        if(msg.error)entry.reject(new Error('Raw CDP '+entry.method+' rejected ('+(Number(msg.error.code)||0)+')'));
        else entry.resolve(msg.result??{});
        continue;
      }
      for(const entry of observers){
        if(entry.method!==msg.method||(entry.sessionId!==undefined&&entry.sessionId!==msg.sessionId))continue;
        try{
          if(!entry.predicate||entry.predicate(msg.params??{})){
            entry.remove();entry.resolve(msg.params??{});
          }
        }catch(error){entry.remove();entry.reject(error)}
      }
    }
    if(buffered.length>frameLimit)finish();
  });
  reader.on('error',finish);
  reader.on('end',finish);
  writer.on('error',finish);
  function send(method,params={},sessionId) {
    assert(safeMethod.test(method),'Invalid CDP method');
    if(closed)return Promise.reject(new Error('Raw browser CDP pipe closed'));
    // Native browser owns downloads from launch to close; do not let callers
    // silently switch the test to a DevTools-intercepted download.
    if(/\.setDownloadBehavior$/i.test(method))return Promise.reject(new Error('Download override prohibited in raw native fixture'));
    const id=++seq;
    const frame=Buffer.from(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})})+'\0');
    assert(frame.length<=frameLimit,'Raw CDP message exceeds fixture bound');
    // A cold signed browser can take longer to serve its first CDP reply on a
    // busy hosted runner. Give only startup identity retrieval more slack:
    // no prompt interaction has occurred, and all identity assertions follow.
    const budget=method==='Browser.getVersion'?18000:8000;
    const result=wait(pending,{id,method},budget,'Raw CDP '+method);
    writer.write(frame);
    return result;
  }
  function waitForEvent(method,{sessionId,predicate,timeout=8000}={}) {
    assert(safeMethod.test(method),'Invalid CDP event');
    if(closed)return Promise.reject(new Error('Raw browser CDP pipe closed'));
    return new Promise((resolve,reject)=>{
      const item={method,sessionId,predicate,resolve,reject};
      const timer=setTimeout(()=>{item.remove();reject(new Error('Raw CDP event '+method+' timed out'))},timeout);
      item.remove=()=>{clearTimeout(timer);observers.delete(item)};
      item.reject=error=>{item.remove();reject(error)};
      observers.add(item);
    });
  }
  return {send,waitForEvent,finish};
}

async function exactBrand(brand) {
  assert.equal(process.platform,'win32','Raw signed browser fixture requires Windows');
  assert(['edge','chrome'].includes(brand),'Unknown signed browser');
  const edge=brand==='edge';
  const suffix=edge?['Microsoft','Edge','Application','msedge.exe']:['Google','Chrome','Application','chrome.exe'];
  let executablePath;
  for(const root of new Set([process.env['ProgramFiles(x86)'],process.env.ProgramFiles,process.env.ProgramW6432].filter(Boolean))){
    const target=join(root,...suffix);
    try{if((await stat(target)).isFile()){executablePath=target;break;}}catch(error){if(error.code!=='ENOENT')throw error;}
  }
  assert(executablePath,'Official signed Chromium-family binary not found');
  const verifyArgs=['-NoProfile','-NonInteractive','-Command',[
    '$ErrorActionPreference="Stop"',
    '$item=Get-Item -LiteralPath $env:EARLIER_NATIVE_BROWSER',
    '$sig=Get-AuthenticodeSignature -LiteralPath $item.FullName',
    '[PSCustomObject]@{version=$item.VersionInfo.ProductVersion; product=$item.VersionInfo.ProductName; status=[string]$sig.Status; publisher=$sig.SignerCertificate.Subject} | ConvertTo-Json -Compress',
  ].join(';')];
  const verifyEnv={...process.env,EARLIER_NATIVE_BROWSER:executablePath};
  let check=spawnSync('pwsh.exe',verifyArgs,{encoding:'utf8',windowsHide:true,timeout:30000,env:verifyEnv});
  if(check.error?.code==='ENOENT')check=spawnSync('powershell.exe',verifyArgs,{encoding:'utf8',windowsHide:true,timeout:30000,env:verifyEnv});
  assert(check.status===0&&!check.error,'Browser signature verification did not complete');
  const id=JSON.parse(check.stdout);
  assert.equal(id.status,'Valid','Native fixture browser signature invalid');
  assert.match(id.publisher,edge?/(?:^|,\s*)O=Microsoft Corporation(?:,|$)/:/(?:^|,\s*)O=Google LLC(?:,|$)/,'Unexpected browser signing organization');
  assert.equal(id.product,edge?'Microsoft Edge':'Google Chrome','Unexpected signed browser product');
  assert.match(id.version,/^\d+\.\d+\.\d+\.\d+$/,'Browser file version was invalid');
  return {executablePath,version:id.version};
}

export async function launchRawSignedChromium(profile,dist,brand='edge',{loopbackProxy}={}) {
  assert(loopbackProxy===undefined||/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(loopbackProxy),
    'The fixture proxy must be exact loopback');
  const proxyArgs=loopbackProxy ? [
    '--proxy-server='+loopbackProxy, '--proxy-bypass-list=<-loopback>;127.0.0.1;localhost',
    '--disable-quic', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
  ] : [];
  const actual=await realpath(profile);
  const diff=relative(await realpath(tmpdir()),actual);
  assert(diff&&!isAbsolute(diff)&&diff!=='..'&&!diff.startsWith('..'+sep)&&/^earlier-[a-z0-9-]+$/i.test(basename(actual)),
    'Native raw browser requires an isolated Earlier temporary profile');
  assert((await stat(join(dist,'manifest.json'))).isFile(),'Exact unpacked fixture manifest missing');
  const {executablePath,version}=await exactBrand(brand);
  const child=spawn(executablePath,[
    '--user-data-dir='+actual,'--remote-debugging-pipe','--enable-unsafe-extension-debugging',
    '--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-sync',
    '--start-maximized',...proxyArgs,'about:blank',
  ],{stdio:['ignore','ignore','ignore','pipe','pipe'],windowsHide:false});
  const cd=createRawCdpTransport(child.stdio[3],child.stdio[4]);
  const finished=new Promise(resolve=>{
    child.once('exit',()=>{cd.finish();resolve()});
    child.once('error',()=>{cd.finish();resolve()});
  });
  let closing;
  const close=()=>closing??=(async()=>{
    // Scope shutdown to this disposable process and never enumerate/kill
    // unrelated installed browsers.
    if(child.exitCode===null&&!child.killed) {
      void cd.send('Browser.close').catch(()=>{});
      await Promise.race([finished,delay(3000)]);
      if(child.exitCode===null&&!child.killed)child.kill();
      await Promise.race([finished,delay(3000)]);
    }
    cd.finish();
  })();
  try {
    assert(Number.isInteger(child.pid)&&child.pid>0,'Standalone signed browser PID missing');
    const identity=await cd.send('Browser.getVersion');
    if(brand==='edge')assert.match(identity.userAgent,/\bEdg\/\d+\./,'Raw fixture is not Microsoft Edge');
    else {
      assert.match(identity.userAgent,/\bChrome\/\d+\./,'Raw fixture is not Google Chrome');
      assert.doesNotMatch(identity.userAgent,/\b(?:Edg|Chromium)\//,'Unexpected browser substitution');
    }
    assert(identity.userAgent.includes(version)||identity.userAgent.includes(version.split('.')[0]+'.0.0.0'),
      'Signed browser process UA major/version did not match the binary');
    // Installation only. All subsequent acceptance actions are delegated to
    // the native signed-window tests; DevTools never clicks to prove outcomes.
    const {id}=await cd.send('Extensions.loadUnpacked',{path:await realpath(dist)});
    assert.match(id,/^[a-p]{32}$/,'Signed browser returned invalid installed extension identity');
    const origin='chrome-extension://'+id;
    async function newPage(start) {
      const {targetId}=await cd.send('Target.createTarget',{url:'about:blank'});
      assert(targetId,'Raw browser page target unavailable');
      const {sessionId}=await cd.send('Target.attachToTarget',{targetId,flatten:true});
      const send=(method,params)=>cd.send(method,params,sessionId);
      const evaluate=async(expression,{awaitPromise=true}={})=>{
        const value=await send('Runtime.evaluate',{expression,awaitPromise,returnByValue:true});
        assert(!value.exceptionDetails,'Raw fixture JavaScript evaluation failed');
        return value.result?.value;
      };
      const navigate=async url=>{
        const {errorText}=await send('Page.navigate',{url});
        assert(!errorText,'Raw fixture page navigation failed');
        const end=Date.now()+10000;
        do{
          const loaded=await evaluate('({href:location.href,ready:document.readyState})').catch(()=>null);
          if(loaded&&(loaded.href===url||loaded.href===url+'/')&&loaded.ready==='complete')return;
          await delay(80);
        }while(Date.now()<end);
        throw new Error('Raw fixture document did not become ready');
      };
      const page={targetId,sessionId,send,evaluate,navigate,
        waitForEvent:(method,options={})=>cd.waitForEvent(method,{...options,sessionId}),
        bringToFront:()=>send('Page.bringToFront'),
        close:()=>cd.send('Target.closeTarget',{targetId}),
      };
      if(start)await navigate(start);
      return page;
    }
    return {browser:{send:cd.send,waitForEvent:cd.waitForEvent,newPage,close},origin,executablePath,version,pid:child.pid};
  }catch(error){await close();throw error}
}
