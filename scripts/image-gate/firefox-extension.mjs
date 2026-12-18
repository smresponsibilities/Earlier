import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyFirefoxReel } from './firefox-reel.mjs';
import { fileURLToPath } from 'node:url';
const { firefox } = await import(new URL('../../.test-tools/node_modules/playwright/index.mjs', import.meta.url).href);

const path=fileURLToPath(new URL('../../apps/extension/.output/firefox-mv3/',import.meta.url));
const addonId='earlier@shivammahajan.com';
const uuid='ef020455-4501-47d0-97e5-ba6189d6f498';
const profile=await mkdtemp(join(tmpdir(),'earlier-t05-firefox-'));
const downloads=join(profile,'fixture-downloads');
await mkdir(downloads);
const prefs={
  'extensions.webextensions.uuids':JSON.stringify({[addonId]:uuid}),
  'browser.download.folderList':2,
  'browser.download.dir':downloads,
  'browser.download.useDownloadDir':true,
  'browser.helperApps.neverAsk.saveToDisk':'video/webm,application/octet-stream',
};
await writeFile(join(profile,'user.js'),Object.entries(prefs).map(([key,value])=>
  'user_pref('+JSON.stringify(key)+', '+JSON.stringify(value)+');').join('\n')+'\n');
const exec=process.env.EARLIER_FIREFOX_EXECUTABLE || firefox.executablePath();
const child=spawn(exec,['--headless','--no-remote','--profile',profile,'--remote-debugging-port','0','about:blank'],{stdio:['ignore','pipe','pipe']});
let ws,timer;
try {
  const endpoint=await new Promise((resolve,reject)=>{
    const read=b=>{
      const url=/WebDriver BiDi listening on (ws:\/\/127[.]0[.]0[.]1:\d+)/.exec(String(b))?.[1];
      if(url) resolve(url);
    };
    child.stdout.on('data',read); child.stderr.on('data',read);
    child.once('error',reject); child.once('exit',code=>reject(new Error('Firefox exited: '+code)));
    timer=setTimeout(()=>reject(new Error('Firefox BiDi did not start')),20000);
  });
  clearTimeout(timer);
  ws=new WebSocket(endpoint+'/session');
  await Promise.race([once(ws,'open'),once(ws,'error').then(()=>{throw new Error('BiDi websocket failed');})]);
  let next=0;
  function command(method,params) {
    const id=++next;
    return new Promise((resolve,reject)=>{
      const done=event=>{
        const msg=JSON.parse(event.data);
        if(msg.id!==id)return;
        cleanup();
        if(msg.type==='success') resolve(msg.result);
        else reject(new Error(method+': '+msg.error+' '+msg.message));
      };
      const limit=setTimeout(()=>{cleanup();reject(new Error(method+' timed out'));},20000);
      const cleanup=()=>{clearTimeout(limit);ws.removeEventListener('message',done);};
      ws.addEventListener('message',done);
      ws.send(JSON.stringify({id,method,params}));
    });
  }
  await command('session.new',{capabilities:{alwaysMatch:{}}});
  const install=await command('webExtension.install',{extensionData:{type:'path',path}});
  assert.equal(install.extension,addonId);
  const tree=await command('browsingContext.getTree',{maxDepth:0});
  const context=tree.contexts[0].context;
  await command('browsingContext.navigate',{context,url:'moz-extension://'+uuid+'/popup.html',wait:'complete'});
  const x=await command('script.evaluate',{target:{context},awaitPromise:true,expression:`(async()=>{
    const canvas=document.createElement('canvas'); canvas.width=96; canvas.height=64;
    const p=canvas.getContext('2d'); p.fillStyle='#7392bb'; p.fillRect(0,0,96,64);
    const jpeg=canvas.toDataURL('image/jpeg',0.9);
    const navigation={tabId:20,openerTabId:null,navigationId:'fixture',url:'https://fixture.test/firefox'};
    const request={route:'synthetic-image',jpeg,navigation};
    const first=await browser.runtime.sendMessage(request);
    const second=await browser.runtime.sendMessage(request);
    return JSON.stringify({first,second});
  })()`});
  assert.equal(x.type,'success',JSON.stringify(x));
  const {first,second}=JSON.parse(x.result.value);
  assert.equal(first?.duplicate,false,JSON.stringify(first));
  assert.equal(first.mime,'image/webp');
  assert.deepEqual(Object.keys(first).sort(),['bytes','duplicate','hash','height','mime','width']);
  assert.equal(second?.duplicate,true,JSON.stringify(second));
  await verifyFirefoxReel({command,context,rewind:'moz-extension://'+uuid+'/rewind.html',downloads});
  await command('webExtension.uninstall',{extension:addonId});
  console.log('Packaged Firefox MV3 event page returned WebP metadata, then a session duplicate.');
} finally {
  clearTimeout(timer);
  ws?.close();
  if(child.exitCode===null) {
    child.kill();
    await Promise.race([once(child,'exit'),new Promise(resolve=>setTimeout(resolve,2500))]);
  }
  await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:100});
}
