import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const {chromium} = await import(new URL('../../.test-tools/node_modules/playwright/index.mjs',import.meta.url).href);
const axe = await readFile(new URL('../../.test-tools/node_modules/axe-core/axe.min.js',import.meta.url),'utf8');
const extension = fileURLToPath(new URL('../../apps/extension/.output/chrome-mv3/',import.meta.url));
const demo = fileURLToPath(new URL('../../apps/demo-site/dist/',import.meta.url));
const folder = process.env.EARLIER_VISUAL_ROOT ?? process.cwd();
const scratch = await mkdtemp(join(tmpdir(),'earlier-packaged-visual-'));
const rows = [];
const violations = [];
const types = {'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp'};
const server = createServer(async (req,res) => {
  try {
    const path = new URL(req.url,'http://127.0.0.1').pathname;
    const root = resolve(demo);
    const file = resolve(root,'.'+(path === '/' ? '/index.html' : path));
    if (!file.startsWith(root+sep)) throw new Error('Unrecognized route');
    const data = await readFile(file);
    res.writeHead(200,{'content-type':types[extname(file)] ?? 'application/octet-stream'}).end(data);
  } catch { res.writeHead(404).end(); }
});
const contexts = [];
const channels = (process.env.EARLIER_VISUAL_CHANNELS ?? 'chromium').split(',').map(name => name.trim()).filter(Boolean);
// Pseudo-localization (T-17/T-36): duplicate every word for long-string
// pressure and flip the document to RTL, then re-check overflow and axe.
// The transform is test-only page input; the extension never reads it.
async function checkPseudoLocale(page, surface, widths) {
  await page.evaluate(() => {
    document.documentElement.setAttribute('dir', 'rtl');
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.textContent?.trim()) nodes.push(node);
    }
    for (const node of nodes) node.textContent = '‹' + node.textContent.replace(/(\S+)/gu, '$1$1') + '›';
  });
  for (const width of widths) {
    await page.setViewportSize({width, height: 900});
    const geometry = await page.evaluate(() => ({
      width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth,
      wide: [...document.querySelectorAll('body *')].filter(n => n.getBoundingClientRect().right > document.documentElement.clientWidth + 1
        || n.getBoundingClientRect().left < -1)
        .slice(0, 6).map(n => (n.id ? '#' + n.id : n.tagName + (typeof n.className === 'string' && n.className ? '.' + n.className.split(' ')[0] : ''))),
    }));
    if (geometry.scroll > geometry.width) violations.push({surface: surface + '-pseudo-rtl', width, rule: 'horizontal-overflow', geometry});
    const axeResult = await page.evaluate(async () => {
      const found = await globalThis.axe.run();
      return found.violations.filter(v => v.impact === 'serious' || v.impact === 'critical')
        .map(v => ({id: v.id, targets: v.nodes.map(n => n.target)}));
    });
    violations.push(...axeResult.map(v => ({...v, surface: surface + '-pseudo-rtl', width})));
    rows.push({surface: surface + '-pseudo-rtl', width, geometry, a11ySeriousOrCritical: axeResult.length});
  }
}
async function check(page, surface, theme, channel, widths) {
  // Test-only source via Playwright; never shipped or fetched in the extension.
  await page.evaluate(axe);
  for (const width of widths) {
    await page.setViewportSize({width,height:900});
    const geometry = await page.evaluate(() => ({
      width:document.documentElement.clientWidth, scroll:document.documentElement.scrollWidth,
      dark:matchMedia('(prefers-color-scheme: dark)').matches,
      reduced:matchMedia('(prefers-reduced-motion: reduce)').matches,
    }));
    assert.equal(geometry.dark,theme==='dark');
    assert.equal(geometry.reduced,true);
    if (geometry.scroll > geometry.width) violations.push({surface,theme,channel,width,rule:'horizontal-overflow',geometry});
    const axeResult = await page.evaluate(async () => {
      const found = await globalThis.axe.run();
      return found.violations.filter(v => v.impact === 'serious' || v.impact === 'critical')
        .map(v => ({id:v.id,impact:v.impact,targets:v.nodes.map(n=>n.target)}));
    });
    violations.push(...axeResult.map(v => ({...v,surface,theme,channel,width})));
    rows.push({surface,theme,channel,width,reducedMotion:true,geometry,a11ySeriousOrCritical:axeResult.length});
  }
}
try {
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const local = 'http://127.0.0.1:'+server.address().port;
  for (const channel of channels) {
  for (const theme of ['light','dark']) {
    const context = await chromium.launchPersistentContext(join(scratch,channel+'-'+theme),{
      channel,headless:true,colorScheme:theme,reducedMotion:'reduce',
      args:['--disable-extensions-except='+extension,'--load-extension='+extension],
    });
    contexts.push(context);
    await context.route('**/*',route => route.request().url().startsWith(local+'/') ||
      !/^https?:/i.test(route.request().url()) ? route.continue() : route.abort());
    const worker = context.serviceWorkers().find(w=>w.url().startsWith('chrome-extension://')) ??
      await context.waitForEvent('serviceworker',{predicate:w=>w.url().startsWith('chrome-extension://')});
    const base = 'chrome-extension://'+new URL(worker.url()).hostname;
    const page = context.pages().find(p=>p.url().endsWith('/welcome.html')) ?? await context.newPage();
    await page.goto(base+'/welcome.html');
    await page.getByRole('heading',{name:'Find the moment you remember.'}).waitFor();
    await page.getByRole('slider').press('End');
    assert.equal(await page.getByRole('slider').inputValue(),'11');
    await page.getByRole('slider').press('Home');
    await check(page,'welcome-1',theme,channel,[390,1440]);
    await checkPseudoLocale(page,'welcome-1',[390]);
    // checkPseudoLocale rewrites every text node in place; reload so the flow
    // drives real, unmutated labels again (T-36B).
    await page.reload();
    await page.getByRole('heading',{name:'Find the moment you remember.'}).waitFor();
    for (const [i,button] of ['Next','Skip import','Next','Start Visual Timeline'].entries()) {
      if (i > 0) await check(page,'welcome-'+(i+1),theme,channel,[390,1440]);
      await page.getByRole('button',{name:button,exact:button==='Next'}).press('Enter');
    }
    await page.goto(base+'/rewind.html');
    await page.getByText('No saved moments yet.').waitFor();
    await check(page,'overview-empty',theme,channel,[390,1440]);
    await checkPseudoLocale(page,'overview-empty',[390]);
    await page.goto(base+'/popup.html');
    const recovery = page.locator('#popup-recovery-drawer summary');
    await recovery.press('Enter');
    assert.equal(await recovery.evaluate(node=>node.parentElement.open),true);
    await recovery.press('Enter');
    await check(page,'popup-packaged',theme,channel,[360]);
    await checkPseudoLocale(page,'popup-packaged',[360]);
    await page.goto(local+'/');
    await page.locator('main').waitFor();
    await check(page,'demo',theme,channel,[390,1440]);
    const contrast = await page.locator('.sample svg').evaluate(svg => {
      const read = node => {
        const rgb = getComputedStyle(node).fill.match(/\d+/g)?.map(Number);
        if (rgb?.length !== 3) throw new Error('Expected an opaque sRGB stage color');
        const [r,g,b] = rgb.map(value => {
          const s = value / 255;
          return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const bg = read(svg.querySelector('rect[height="258"]'));
      const ratio = l => (Math.max(l,bg) + 0.05) / (Math.min(l,bg) + 0.05);
      return {title:ratio(read(svg.querySelector('text[y="120"]'))),accent:ratio(read(svg.querySelector('text[y="84"]')))};
    });
    rows.push({surface:'demo-stage-svg',theme,channel,contrast});
    if (contrast.accent < 4.5 || contrast.title < 4.5) violations.push({surface:'demo-stage-svg',theme,channel,rule:'text-contrast',contrast});
    await context.close();
  }
  }
} finally {
  await mkdir(folder,{recursive:true});
  await writeFile(join(folder,'packaged-visual-'+process.platform+'.json'),
    JSON.stringify({schema:1,mode:'packaged-not-native',platform:process.platform,channels,rows,violations},null,2)+'\n');
  await Promise.all(contexts.map(context=>context.close().catch(()=>{})));
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
  await rm(scratch,{recursive:true,force:true});
}
assert.deepEqual(violations,[]);
