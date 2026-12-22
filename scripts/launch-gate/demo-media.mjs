import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { chromium } = await import(new URL('../../.test-tools/node_modules/playwright/index.mjs', import.meta.url).href);
const dist = fileURLToPath(new URL('../../apps/demo-site/dist/index.html', import.meta.url));
const tmp = await mkdtemp(join(tmpdir(), 'earlier-demo-assets-'));
const out = fileURLToPath(new URL('../../tests/artifacts/launch/', import.meta.url));
await mkdir(out, { recursive: true });
const resolution = { width: 1280, height: 800 };
const start = pathToFileURL(dist);
// Vite emits ES modules. Serve the built assets on loopback rather than using
// Chromium's file-access overrides.
const {createServer} = await import('node:http');
const {dirname, resolve, relative, isAbsolute} = await import('node:path');
const {readFile} = await import('node:fs/promises');
const root = dirname(dist);
let externalRequests = 0;
const http = createServer(async (req,res)=>{
  try {
    const name = new URL(req.url,start).pathname;
    const filename = resolve(root,'.'+(name === '/' ? '/index.html' : name));
    const rel = relative(root,filename);
    if (isAbsolute(rel) || rel.startsWith('..') || !/^(?:(?:index|privacy|verify)\.html|assets[/\\][\w.-]+\.(?:css|js))$/.test(rel)) {
      res.writeHead(404).end(); return;
    }
    res.writeHead(200,{'content-type':filename.endsWith('.js')?'text/javascript':filename.endsWith('.css')?'text/css':'text/html'});
    res.end(await readFile(filename));
  } catch { res.writeHead(404).end(); }
});
const localOnly = route => {
  if (new URL(route.request().url()).origin !== url) { externalRequests++; return route.abort(); }
  return route.continue();
};
await new Promise((ok,fail)=>{http.once('error',fail);http.listen(0,'127.0.0.1',ok);});
const url = 'http://127.0.0.1:'+http.address().port;
let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport:resolution, deviceScaleFactor:1, offline:false,
    recordVideo:{dir:tmp,size:resolution} });
  await context.route('**/*', localOnly);
  const page = await context.newPage();
  await page.goto(url);
  await page.getByRole('heading',{name:'Find the moment you saved.'}).waitFor();
  await page.screenshot({path:join(out,'01-demo-overview.png'),animations:'disabled'});
  const scenes=[['Code review','code-review'],['Layout study','layout-study'],['Recipe notes','recipe-notes'],['Route planning','route-planning']];
  const search=page.getByRole('searchbox',{name:'Find a reel'});
  await search.fill('recipe');
  assert.equal(await page.getByRole('button',{name:'Code review',exact:true}).count(),0);
  await search.clear();
  await page.getByRole('button',{name:'Route planning, frame 3',exact:true}).hover();
  await page.getByRole('heading',{name:'Route planning',exact:true}).waitFor();
  await page.getByText('Frame 3 of 3',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Code review, frame 1',exact:true}).focus();
  await page.keyboard.press('Enter');
  await page.getByText('Frame 1 of 3',{exact:true}).waitFor();
  // Keyboard focus takes precedence over incidental mouse movement; only an
  // explicit step selection is announced, not passive pointer previews.
  const step = page.getByRole('button',{name:'Code review, frame 2',exact:true});
  await page.keyboard.press('Tab');
  assert.equal(await step.evaluate(node=>node.matches(':focus-visible')),true);
  await page.getByRole('button',{name:'Route planning, frame 3',exact:true}).hover();
  await page.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
  assert.equal(await page.getByRole('heading',{name:'Code review',exact:true}).count(),1);
  assert.equal(await step.evaluate(node=>node===document.activeElement),true);
  await page.keyboard.press('Space');
  assert.match(await page.getByRole('status').innerText(),/^Code review, frame 2 of 3\./);
  assert.equal(await step.getAttribute('aria-current'),'step');
  const reduced = await browser.newContext({reducedMotion:'reduce'});
  await reduced.route('**/*', localOnly);
  try {
    const quiet = await reduced.newPage();
    await quiet.goto(url);
    const target = quiet.getByRole('button',{name:'Route planning, frame 3',exact:true});
    assert.equal(await quiet.getByText('Hover across the day to preview.').isVisible(),false);
    await target.hover();
    await quiet.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
    assert.equal(await quiet.getByRole('heading',{name:'Code review',exact:true}).count(),1);
    assert.equal(await quiet.getByRole('status').innerText(),'');
    await target.click();
    assert.equal(await target.getAttribute('aria-current'),'step');
    assert.match(await quiet.getByRole('status').innerText(),/^Route planning, frame 3 of 3\./);
  } finally {
    await reduced.close();
  }
  const mobile = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await mobile.route('**/*', localOnly);
  try{
    const phone = await mobile.newPage();
    await phone.goto(url);
    await phone.getByRole('button',{name:'Layout study, frame 2',exact:true}).tap();
    await phone.getByText('Frame 2 of 3',{exact:true}).waitFor();
    assert.equal(await phone.evaluate(()=>document.documentElement.scrollWidth===innerWidth),true);
  } finally { await mobile.close(); }
  for (const [i,[name,slug]] of scenes.entries()){
    await page.getByRole('button',{name,exact:true}).click();
    await page.getByRole('heading',{name,exact:true}).waitFor();
    await page.getByRole('button',{name:'Next',exact:true}).click();
    await page.getByText('Frame 2 of 3',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Pin sample',exact:true}).click();
    await page.getByRole('button',{name:'Unpin sample',exact:true}).waitFor();
    await page.screenshot({path:join(out,`0${i+2}-${slug}.png`),animations:'disabled'});
    await page.waitForTimeout(3200); // Recorded hold for readability, not an assertion wait.
  }
  await page.waitForTimeout(2400);
  const video = page.video();
  await context.close();
  const input = await video.path();
  const output = join(out,'earlier-demo-15s.mp4');
  execFileSync('ffmpeg',['-y','-i',input,'-vf','fps=30,tpad=stop_mode=clone:stop_duration=4','-t','15','-an','-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart',output],{stdio:'pipe'});
  const media=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-show_format','-of','json',output],{encoding:'utf8'}));
  assert.equal(media.streams.length,1);
  assert.equal(media.streams[0].codec_type,'video');
  assert.equal(media.streams[0].width,1280);
  assert.equal(media.streams[0].height,800);
  assert.ok(Math.abs(Number(media.format.duration)-15)<.15,'Expected 15s silent MP4');
  // The Privacy Policy and Verify Locally pages must render from the same
  // build with zero extension-of-site requests, including through the nav.
  const docs = await browser.newContext({ viewport: resolution });
  await docs.route('**/*', localOnly);
  try {
    const doc = await docs.newPage();
    await doc.goto(url);
    await doc.getByRole('link',{name:'Privacy Policy'}).click();
    await doc.getByRole('heading',{name:'Privacy Policy',exact:true}).waitFor();
    await doc.getByRole('heading',{name:'What is stored, and where'}).waitFor();
    await doc.screenshot({path:join(out,'06-privacy.png'),animations:'disabled',fullPage:true});
    await doc.getByRole('navigation',{name:'Pages'}).getByRole('link',{name:'Verify Locally'}).click();
    await doc.getByRole('heading',{name:'Verify Earlier locally',exact:true}).waitFor();
    await doc.getByText('node scripts/network-gate/packaged.mjs').waitFor();
    await doc.screenshot({path:join(out,'07-verify-locally.png'),animations:'disabled',fullPage:true});
    assert.equal(externalRequests,0,'Expected zero external requests from the demo site pages');
  } finally {
    await docs.close();
  }
} finally {
  await browser?.close();
  http.closeAllConnections();
  await new Promise(ok=>http.close(ok));
  await rm(tmp,{recursive:true,force:true});
}
