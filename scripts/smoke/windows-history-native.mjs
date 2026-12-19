import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createFixture} from './windows-fixture-server.mjs';
import {launchOfficialEdge} from './official-edge.mjs';

const {chromium}=await import(new URL('../../.test-tools/node_modules/playwright/index.mjs',import.meta.url).href);
const sha=process.env.EARLIER_EXPECTED_SHA;
assert(/^[a-f0-9]{40}$/.test(sha??''),'Exact candidate SHA required');
const receiptDir=process.env.EARLIER_HISTORY_RECEIPT_DIRECTORY;
assert(receiptDir,'Native History receipts directory required');
assert.equal(process.platform,'win32');
const dist=fileURLToPath(new URL('../../apps/extension/.output/edge-mv3/',import.meta.url));
const manifest=JSON.parse(await readFile(join(dist,'manifest.json'),'utf8'));
assert(manifest.optional_permissions?.includes('history')&&!manifest.permissions?.includes('history'),'History must remain optional');
assert.deepEqual(manifest.host_permissions??[],[]);

async function openFixture(server) {
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok)});
  return 'http://127.0.0.1:'+server.address().port;
}
async function closeFixture(server) {
  server.closeAllConnections();
  await new Promise(ok=>server.close(ok));
}
const allowedServer=createFixture(), privateServer=createFixture();
try {
  const allowedOrigin=await openFixture(allowedServer);
  const privateOrigin=await openFixture(privateServer);
  for (const decision of ['deny','allow']) {
    const profile=await mkdtemp(join(tmpdir(),'earlier-native-history-'));
    let context;
    try {
      const edge=await launchOfficialEdge(chromium,profile,dist,{native:true});
      assert(!edge.blocked,edge.blocked);
      context=edge.context;
      const fixture=await context.newPage();
      assert.equal((await fixture.goto(allowedOrigin+'/article?tab=one#section'))?.status(),200);
      assert.equal((await fixture.goto(privateOrigin+'/login?access_token=synthetic-only'))?.status(),200);
      const welcome=context.pages().find(p=>p.url().endsWith('/welcome.html'))??await context.newPage();
      await welcome.goto(edge.origin+'/welcome.html');
      await welcome.bringToFront();
      await welcome.getByRole('button',{name:'Next',exact:true}).click();
      const permitted=()=>welcome.evaluate(()=>chrome.permissions.contains({permissions:['history']}));
      const state=()=>welcome.evaluate(()=>new Promise((resolve,reject)=>{
        const req=indexedDB.open('earlier-onboarding',1);
        req.onerror=()=>reject(req.error);
        req.onsuccess=()=>{
          const db=req.result;
          if(!db.objectStoreNames.contains('settings')) { db.close(); resolve(null); return; }
          const read=db.transaction('settings').objectStore('settings').get('earlier-privacy-v1');
          read.onsuccess=()=>{db.close();resolve(read.result??null)};
          read.onerror=()=>{db.close();reject(read.error)};
        };
      }));
      assert.equal(await permitted(),false,'Fresh browser must not have history permission');
      const button=welcome.getByRole('button',{name:'Allow history and preview'});
      await button.focus();
      assert.equal(await button.evaluate(node=>document.hasFocus()&&document.activeElement===node),true);
      const proof=JSON.parse(execFileSync('pwsh.exe',['-STA','-NoProfile','-File',
        fileURLToPath(new URL('./windows-history-key.ps1',import.meta.url)),
        '-ExpectedBinary',edge.executablePath,'-Decision',decision],{encoding:'utf8',timeout:25000,windowsHide:true}));
      assert.equal(proof.nativePrompt,true);
      assert.equal(proof.decision,decision);
      assert(['OS-keyboard','OS-pointer'].includes(proof.activation),'Missing native activation receipt');
      let runtimeRevocation=false;
      if(decision==='deny'){
        await welcome.getByText('History access was declined. You can continue without it.').waitFor();
        assert.equal(await permitted(),false);
        await welcome.getByRole('button',{name:'Skip import'}).click();
      }else{
        await welcome.getByText('Preview ready. Nothing has been saved.').waitFor();
        assert.equal(await permitted(),true);
        assert.equal((await state())?.history?.length??0,0);
        await welcome.getByRole('button',{name:'Use this import'}).click();
      }
      await welcome.getByRole('button',{name:'Next',exact:true}).click();
      await welcome.getByRole('button',{name:'Start Visual Timeline'}).click();
      await welcome.getByRole('heading',{name:'Your timeline'}).waitFor();
      const rows=(await state())?.history;
      assert(Array.isArray(rows),'Missing exact persisted onboarding record');
      if(decision==='allow'){
        assert(rows.some(row=>row.origin===allowedOrigin),'Allowed fixture origin absent');
        for(const row of rows){
          assert.deepEqual(Object.keys(row).sort(),['origin','ts']);
          assert.equal(row.origin,allowedOrigin,'Unexpected or protected origin was persisted');
          assert(Number.isFinite(row.ts));
        }
        // This proves actual runtime revocation/cleanup, not a user clicking
        // a native revoke UI. Optional permission is removed after the test.
        assert.equal(await welcome.evaluate(()=>chrome.permissions.remove({permissions:['history']})),true);
        assert.equal(await permitted(),false);
        const deadline=Date.now()+5000;
        while((await state())?.history.length&&Date.now()<deadline) await new Promise(r=>setTimeout(r,100));
        assert.deepEqual((await state())?.history,[],'Permission removal must erase imported history');
        runtimeRevocation=true;
      }else assert.equal(rows.length,0);
      const receipt={testedSha:sha,version:edge.version,scenario:decision,nativePermissionPrompt:true,nativeActivation:proof.activation,
        importedOriginCount:rows.length,originAndTimeOnly:true,protectedFixtureExcluded:true,runtimeRevocation,nativeRevokeUi:false};
      await mkdir(receiptDir,{recursive:true});
      await writeFile(join(receiptDir,decision+'.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
      console.log(JSON.stringify(receipt));
    }finally{
      try{await context?.close()}finally{await rm(profile,{recursive:true,force:true,maxRetries:4,retryDelay:250})}
    }
  }
}finally{
  for(const server of [allowedServer,privateServer]) if(server.listening)await closeFixture(server);
}
