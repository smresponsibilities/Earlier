import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

// Only exact signed Microsoft Edge and the documented DevTools installation
// method are accepted. No fallback or browser policy modifications.
const denied = /(?:Extensions\.loadUnpacked.*(?:wasn't found|method not found)|(?:disabled|disallowed) by (?:enterprise )?policy|does not have permission to invoke this method)/i;
export const unavailableEdgeApi = message => denied.test(message);

export function launchOfficialEdge(chromium, profile, dist, options = {}) {
  return launchSignedChromium(chromium,profile,dist,'edge',options);
}
export function launchOfficialChrome(chromium, profile, dist, options = {}) {
  return launchSignedChromium(chromium,profile,dist,'chrome',options);
}
// Only the pinned native Save As fixture relies on this Playwright protocol seam.
export async function launchWithBrowserOwnedDownloads(chromium,profile,options) {
  const manifest=JSON.parse(await readFile(new URL('../../.test-tools/node_modules/playwright/package.json',import.meta.url),'utf8'));
  assert.equal(manifest.version,'1.58.2','Browser-owned Download protocol seam must be re-reviewed when Playwright changes');
  assert.equal(typeof chromium._channel?.launchPersistentContext,'function','Pinned Playwright launcher protocol unavailable');
  const {acceptDownloads:_unused,viewport,...raw}=options;
  const result=await chromium._channel.launchPersistentContext({...raw,userDataDir:profile,timeout:30000,
    noDefaultViewport:viewport===null,acceptDownloads:'internal-browser-default'});
  const context=result.context?._object;
  const browser=result.browser?._object;
  assert(context&&browser,'Pinned launcher did not expose the exact persistent context');
  browser._connectToBrowserType(chromium,{},undefined);
  return context;
}

async function launchSignedChromium(chromium, profile, dist, brand, options) {
  const isEdge = brand === 'edge';
  const label = isEdge ? 'Microsoft Edge' : 'Google Chrome';
  assert.equal(process.platform,'win32','Official Edge smoke is a hosted Windows test');
  const roots=[process.env['ProgramFiles(x86)'],process.env.ProgramFiles,process.env.ProgramW6432].filter(Boolean);
  let executablePath;
  for(const root of new Set(roots)){
    const candidate=join(root,...(isEdge ? ['Microsoft','Edge','Application','msedge.exe'] : ['Google','Chrome','Application','chrome.exe']));
    try {
      if((await stat(candidate)).isFile()){executablePath=candidate;break;}
    } catch(error){if(error.code!=='ENOENT')throw error;}
  }
  if(!executablePath)return {blocked:'NOT RUN: '+label+' binary was not found in the hosted Program Files roots'};
  const identity=JSON.parse(execFileSync('pwsh.exe',['-NoProfile','-NonInteractive','-Command',[
    '$ErrorActionPreference = "Stop"',
    '$item = Get-Item -LiteralPath $env:EARLIER_EDGE_BINARY',
    '$sig = Get-AuthenticodeSignature -LiteralPath $item.FullName',
    '[PSCustomObject]@{version=$item.VersionInfo.ProductVersion; product=$item.VersionInfo.ProductName; status=[string]$sig.Status; publisher=$sig.SignerCertificate.Subject} | ConvertTo-Json -Compress',
  ].join('; ')],{encoding:'utf8',windowsHide:true,timeout:30_000,env:{...process.env,EARLIER_EDGE_BINARY:executablePath}}));
  assert.equal(identity.status,'Valid','Edge Authenticode verification failed');
  assert.match(identity.publisher,isEdge ? /(?:^|,\s*)O=Microsoft Corporation(?:,|$)/ : /(?:^|,\s*)O=Google LLC(?:,|$)/,'Unexpected '+label+' signing publisher');
  if (!isEdge) assert.equal(identity.product,'Google Chrome','Official Google Chrome product name required');
  assert.match(identity.version,/^\d+\.\d+\.\d+\.\d+$/,'Unexpected Edge binary version');
  let context, session;
  try {
    const launchOptions={
      executablePath,acceptDownloads:true,ignoreDefaultArgs:['--disable-extensions'],
      ...(options.native ? {headless:false,viewport:null} : {}),
      // Playwright connects over its built-in remote-debugging pipe.
      args:['--enable-unsafe-extension-debugging','--no-first-run','--no-default-browser-check',
        ...(options.native ? ['--start-maximized','--remote-debugging-port=0'] : [])],
    };
    context=options.browserOwnedDownloads
      ? await launchWithBrowserOwnedDownloads(chromium,profile,launchOptions)
      : await chromium.launchPersistentContext(profile,launchOptions);
    const browser=context.browser();
    assert(browser,'Could not open the CDP browser session for official Edge');
    session=await browser.newBrowserCDPSession();
    const version=await session.send('Browser.getVersion');
    if (isEdge) assert.match(version.userAgent,/\bEdg\/\d+\./,'Hosted binary is not Edge');
    else {
      assert.match(version.userAgent,/\bChrome\/\d+\./,'Hosted binary is not Chrome');
      assert.doesNotMatch(version.userAgent,/\b(?:Edg|Chromium)\//,'Unexpected browser substitution');
    }
    let id;
    try {
      ({id}=await session.send('Extensions.loadUnpacked',{path:dist}));
    } catch(error) {
      if (!unavailableEdgeApi(error.message))throw error;
      await session.detach();
      await context.close();
      return {blocked:'NOT RUN: signed '+label+' refused the documented unpacked-extension CDP method',version:identity.version};
    }
    assert.match(id,/^[a-p]{32}$/,'Official Edge returned an invalid extension ID');
    await session.detach();
    return {context,origin:'chrome-extension://'+id,version:identity.version,executablePath};
  } catch(error) {
    await session?.detach().catch(()=>{});
    await context?.close().catch(()=>{});
    throw error;
  }
}
