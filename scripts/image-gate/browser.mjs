import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
const { chromium, firefox } = await import(new URL('../../.test-tools/node_modules/playwright/index.mjs', import.meta.url).href);

const fileMap = new Map([
  ['/packages/media/src/image.ts', '../../packages/media/src/image.ts'],
  ['/packages/core/src/dhash.ts', '../../packages/core/src/dhash.ts'],
]);
const server = createServer(async (req,res) => {
  res.setHeader('Content-Security-Policy', "script-src 'self'; object-src 'self'; worker-src 'self'; connect-src 'none'");
  try {
    if (req.url === '/') {
      res.setHeader('Content-Type','text/html');
      res.end('<!doctype html><meta charset=utf-8><title>Earlier image fixture</title>');
      return;
    }
    const file = fileMap.get(req.url);
    if (!file) { res.writeHead(404); res.end(); return; }
    res.setHeader('Content-Type','text/javascript');
    res.end(stripTypeScriptTypes(await readFile(new URL(file,import.meta.url),'utf8'),{mode:'transform'}));
  } catch { res.writeHead(500); res.end(); }
});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
const {port}=server.address();
const hashes=[];
try {
  for (const [name, engine] of [['chromium',chromium],['firefox',firefox]]) {
    if (process.env.EARLIER_IMAGE_ENGINE && name !== process.env.EARLIER_IMAGE_ENGINE) continue;
    const executablePath = name === 'chromium' ? process.env.EARLIER_CHROMIUM_EXECUTABLE : process.env.EARLIER_FIREFOX_EXECUTABLE;
    const browser=await engine.launch({ executablePath });
    try {
      const page=await browser.newPage();
      await page.goto('http://127.0.0.1:'+port);
      const result=await page.evaluate(async () => {
        const { ImageProcessor }=await import('/packages/media/src/image.ts');
        const fixture=document.createElement('canvas');
        fixture.width=320; fixture.height=160;
        const ctx=fixture.getContext('2d');
        const gradient=ctx.createLinearGradient(0,0,320,0);
        gradient.addColorStop(0,'black');
        gradient.addColorStop(1,'white');
        ctx.fillStyle=gradient;
        ctx.fillRect(0,0,320,160);
        const jpeg=fixture.toDataURL('image/jpeg',0.9);
        const counts={sample:0,full:0,closed:0};
        const decode=globalThis.createImageBitmap.bind(globalThis);
        const close=ImageBitmap.prototype.close;
        globalThis.createImageBitmap=async (...args) => {
          if (args[1]?.resizeWidth===9 && args[1]?.resizeHeight===8) counts.sample++;
          else counts.full++;
          return decode(...args);
        };
        ImageBitmap.prototype.close=function() { counts.closed++; return close.call(this); };
        const p=new ImageProcessor();
        const first=await p.transform(jpeg,undefined,true);
        if(first.duplicate) throw new Error('Expected baseline encode');
        let duplicates=0, unique=0;
        const start=performance.now();
        for(let i=0;i<50;i++) if((await p.transform(jpeg,first.hash,true)).duplicate) duplicates++;
        const duplicateFullDecodes=counts.full-1;
        for(let i=0;i<50;i++) {
          const changed=ctx.createLinearGradient(0,0,320,0);
          changed.addColorStop(0,'rgb('+String(205+i)+',255,255)');
          changed.addColorStop(1,'rgb('+String(i)+',0,0)');
          ctx.fillStyle=changed;
          ctx.fillRect(0,0,320,160);
          const sample=fixture.toDataURL('image/jpeg',0.9);
          if(!(await p.transform(sample,first.hash,true)).duplicate) unique++;
        }
        for(let i=0;i<200;i++) await p.transform(jpeg,first.hash,true);
        return {counts,duplicateFullDecodes,hash:first.hash,width:first.width,height:first.height,mime:first.image.type,duplicates,unique,ms:performance.now()-start};
      });
      assert.equal(result.duplicates,50);
      assert.equal(result.unique,50);
      assert.equal(result.duplicateFullDecodes,0);
      assert.deepEqual(result.counts,{sample:301,full:51,closed:352});
      assert.equal(result.width % 16,0);
      assert.equal(result.height % 16,0);
      assert.match(result.mime,/^image\/(webp|jpeg)$/);
      hashes.push(BigInt('0x'+result.hash));
      console.log(name,JSON.stringify(result));
    } finally { await browser.close(); }
  }
  if (hashes.length === 2) {
    const distance=(hashes[0]^hashes[1]).toString(2).replaceAll('0','').length;
    assert(distance<=2, 'Cross-engine fixture hashes exceeded distance 2');
    console.log('Cross-engine Hamming distance:',distance);
  } else assert(process.env.EARLIER_IMAGE_ENGINE && hashes.length === 1, 'No test engine ran');
} finally { server.close(); }
