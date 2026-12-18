import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = await import(new URL('../../.test-tools/node_modules/playwright/index.mjs', import.meta.url).href);

const path=fileURLToPath(new URL('../../apps/extension/.output/chrome-mv3/',import.meta.url));
const profile=await mkdtemp(join(tmpdir(),'earlier-t05-browser-'));
let context;
try {
  const executablePath=process.env.EARLIER_CHROMIUM_EXECUTABLE;
  context=await chromium.launchPersistentContext(profile,{
    ...(executablePath ? { executablePath } : { channel:'chromium' }),
    args:['--disable-extensions-except='+path,'--load-extension='+path],
  });
  const background=context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const extension=new URL(background.url()).origin==='null' ? background.url().split('/').slice(0,3).join('/') : new URL(background.url()).origin;
  const page=await context.newPage();
  await page.goto(extension+'/popup.html');
  const replies=await page.evaluate(async () => {
    const canvas=document.createElement('canvas');
    canvas.width=320; canvas.height=160;
    const p=canvas.getContext('2d');
    p.fillStyle='#84ccaa'; p.fillRect(0,0,320,160);
    const jpeg=canvas.toDataURL('image/jpeg',0.9);
    const navigation={tabId:10,openerTabId:null,navigationId:'synthetic',url:'https://fixture.test/page'};
    window.__imageFixture={route:'synthetic-image',jpeg,navigation};
    const first=await chrome.runtime.sendMessage(window.__imageFixture);
    const second=await chrome.runtime.sendMessage(window.__imageFixture);
    return {first,second};
  });
  assert.equal(replies.first?.duplicate,false,JSON.stringify(replies));
  assert.equal(replies.first.mime,'image/webp');
  assert.deepEqual(Object.keys(replies.first).sort(), ['bytes','duplicate','hash','height','mime','width']);
  assert.equal(replies.second?.duplicate,true,JSON.stringify(replies));
  await background.evaluate(() => chrome.offscreen.closeDocument());
  const received=await page.evaluate(() => chrome.runtime.sendMessage(window.__imageFixture));
  assert.equal(received?.duplicate,true,JSON.stringify(received));
  const save=page.getByRole('button',{name:'Save current tab'});
  const consent=page.getByRole('checkbox',{name:'Allow one screenshot of this tab'});
  assert(await save.isDisabled());
  await consent.check();
  await save.dispatchEvent('click');
  assert.equal(await page.getByRole('status').allTextContents().then(values => values.includes('Screenshot saved in this browser.')),false);
  // A trusted click in an extension-document tab does not authorize capturing that tab.
  await save.click();
  await page.getByText('Screenshot was not saved. Reopen on a permitted tab and try again.').waitFor({state:'visible'});
  assert(await save.isDisabled());
  assert.equal(await page.evaluate(async () => (await indexedDB.databases()).some(db=>db.name==='earlier-vault-v1')),false);
  console.log('Chromium packaged popup refused synthetic and extension-page capture; no durable vault opened.');
  console.log('Chromium packaged extension emitted metadata only and restored dedup after offscreen replacement.');
} finally {
  await context?.close();
  await rm(profile,{force:true,recursive:true});
}
