import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeDHash64, hammingDistance64 } from '../src/dhash.ts';
import { PolicyEngine, verifyPostCaptureUrl } from '../src/policy.ts';
import type { CaptureContext } from '../src/policy.ts';

const valid: CaptureContext = {
  url: 'https://docs.example.com/guide', tabId: 1, windowId: 2, navigationGeneration: 0,
  consentGeneration: 0, captureEnabled: true, foregroundGesture: true, focused: true,
  incognito: false, idleState: 'active', now: 100,
};
const check = new PolicyEngine();

test('hash identifies adjacent luma ordering and handles length/range errors', () => {
  const row = (descending: boolean) => makeFrame((x) => descending ? 255 - x : x);
  assert.equal(computeDHash64(row(false), 90, 80), 0n);
  assert.equal(computeDHash64(row(true), 90, 80), (1n << 64n) - 1n);
  assert.equal(hammingDistance64(0n, (1n << 64n) - 1n), 64);
  assert.equal(hammingDistance64(0xffffn, 0xffn), 8);
  assert.throws(() => hammingDistance64(-1n, 0n), RangeError);
  assert.throws(() => hammingDistance64(0n, 1n << 64n), RangeError);
  assert.throws(() => computeDHash64(new Uint8ClampedArray(7), 1, 2), RangeError);
  assert.throws(() => computeDHash64(new Uint8ClampedArray(4), 0, 1), RangeError);
  assert.throws(() => computeDHash64(new Uint8ClampedArray(4), 1.1, 1), RangeError);
  assert.equal(computeDHash64(new Uint8ClampedArray(4), 1, 1), 0n);
});

function makeFrame(pixel: (x: number, y: number) => number) {
  const buf = new Uint8ClampedArray(90 * 80 * 4);
  for (let y = 0; y < 80; y++) for (let x = 0; x < 90; x++) {
    const i = (y * 90 + x) * 4;
    buf[i] = buf[i+1] = buf[i+2] = pixel(x,y);
    buf[i+3] = 255;
  }
  return buf;
}

test('synthetic cursor and 40% vertical scroll hit the fixture thresholds', () => {
  const page = (x: number, y: number) => ((Math.floor((x + y) / 10)) % 2) * 200;
  const base = makeFrame(page);
  const a = computeDHash64(base,90,80);
  const cursor = makeFrame((x,y) => x === 5 && y === 5 ? 255 : page(x,y));
  const scrolled = makeFrame((x,y) => page(x,y + 32));
  assert.equal(hammingDistance64(a, computeDHash64(base.slice(),90,80)), 0);
  assert.ok(hammingDistance64(a, computeDHash64(cursor,90,80)) <= 2);
  assert.ok(hammingDistance64(a, computeDHash64(scrolled,90,80)) >= 14);
});

for (const scheme of ['https', 'HtTpS', 'HTTP']) {
  for (const word of ['login', 'signin', 'sign-in', 'oauth', 'oauth2', 'sso', '2fa', 'mfa', 'checkout', 'billing', 'payment', 'reset-password']) {
    for (const path of [`/${word}`, `/a/${word.toUpperCase()}.html`, `/a/${encodeURIComponent(word[0]!).replace(word[0]!, '%'+word.charCodeAt(0).toString(16))}${word.slice(1)}`, `/${word};session=1`]) {
      test(`rejects sensitive URL ${scheme}://example.org${path}`, () => {
        assert.equal(check.decide({...valid,url:`${scheme}://example.org${path}?ok=1`}), 'sensitive');
      });
    }
  }
}

test('blocks private or uncertain context, unavailable permission, restricted sites, and parser repair', () => {
  for (const change of [
    {incognito:true},{incognito:undefined},{captureEnabled:false},{focused:false},
    {consentGeneration:-1},{foregroundGesture:false},{idleState:'locked'},{navigationGeneration:NaN},{now:NaN},
  ]) assert.equal(check.shouldCapture({...valid,...change} as CaptureContext),false);
  for (const url of [
    '', 'https:///example.com','https:// example.com','https://example.org\\login',
    'https://user:pass@example.org/','file:///etc/file','chrome://extensions',
    'about:blank','blob:https://example.org/id','https://chromewebstore.google.com/a',
    'https://chrome.google.com/WebStore/detail','https://addons.mozilla.org/', 'https://microsoftedge.microsoft.com/addons/',
    'https://bitwarden.com./','https://vault.1password.com/path','https://sub.onlinesbi.com/',
    'https://example.com/%25%25%32%46login',
  ]) assert.equal(check.shouldCapture({...valid,url}),false,url);
  assert.equal(check.shouldCapture({...valid,url:'HtTpS://good.example/logic?how=login'}),true);
});

test('wildcard excludes its apex; normalized exact rules, deny precedence, and pause expiry', () => {
  const p = new PolicyEngine({block:['docs.example.com','*.private.example'],allow:['*.example.com','münich.example','private.example'],allowlistOnly:true,pauseUntil:150});
  assert.equal(p.decide(valid),'paused');
  assert.equal(p.decide({...valid,now:150}),'user-block');
  for (const host of ['x.example.com','www.x.example.com','xn--mnich-kva.example.','private.example']) {
    assert.equal(p.shouldCapture({...valid,now:150,url:`https://${host}/docs`}),true,host);
  }
  for (const host of ['example.com','x.private.example','myexample.com','x.example.com.evil.org']) {
    assert.equal(p.shouldCapture({...valid,now:150,url:`https://${host}/docs`}),false,host);
  }
  for (const rule of ['*','https://example.com','foo.example/path','*.','-foo.example']) {
    assert.throws(() => new PolicyEngine({block:[rule]}),TypeError);
  }
  const override = new PolicyEngine({allowlistOnly:true,allow:['chase.com']});
  assert.equal(override.shouldCapture({...valid,url:'https://chase.com/'}),false);
});

test('revalidation discards navigation, consent, focus, tab or window races', () => {
  assert.equal(check.verifyAfterCapture(valid,{...valid,now:101}),true);
  for (const change of [
    {url:'https://docs.example.com/login'},{url:'https://docs.example.com/guide#changed'},
    {url:'https://docs.example.com/guide?q=changed'},{url:'https://other.example/guide'},
    {incognito:true},{windowId:9},{tabId:7},{navigationGeneration:1},{consentGeneration:1},
    {focused:false},{captureEnabled:false},{foregroundGesture:false},{idleState:'idle'},{now:99},
  ]) assert.equal(check.verifyAfterCapture(valid,{...valid,...change} as CaptureContext),false);
  assert.equal(verifyPostCaptureUrl('https://EXAMPLE.org:443','https://example.org/'),true);
  assert.equal(verifyPostCaptureUrl('file:///x','file:///x'),false);
});

test('seeded variants cannot bypass blocked paths or spoof subdomain rules', () => {
  const policy = new PolicyEngine({block:['*.restricted.example']});
  let seed=0x71332581;
  const next=()=> (seed=(Math.imul(seed,1664525)+1013904223)>>>0);
  for (let i=0;i<256;i++) {
    const letters=[...'checkout'].map(ch=>{
      const n=next();
      return n%3===0 ? '%'+ch.charCodeAt(0).toString(16) : n%3===1 ? ch.toUpperCase() : ch;
    }).join('');
    const prefix=next().toString(36);
    assert.equal(policy.shouldCapture({...valid,url:`https://${prefix}.safe.example/a/${letters}`}),false);
    assert.equal(policy.shouldCapture({...valid,url:`https://${prefix}.restricted.example/path`}),false);
    assert.equal(policy.shouldCapture({...valid,url:`https://${prefix}.restricted.example.safe.example/path`}),true);
  }
});

test('accepts exact localhost and IPv6 exclusions but not ports or wildcards on literals', () => {
  const p = new PolicyEngine({block:['localhost', '[0:0:0:0:0:0:0:1]']});
  for (const url of ['http://localhost:5173/docs', 'http://[::1]:5173/docs'])
    assert.equal(p.shouldCapture({...valid,url}),false,url);
  assert.equal(p.shouldCapture({...valid,url:'https://localhost.example.org/docs'}),true);
  for (const rule of ['*.localhost','*.[::1]','localhost:5173','[::1]:5173'])
    assert.throws(() => new PolicyEngine({block:[rule]}),/Invalid hostname/);
});

test('benign query/anchors are allowed without admitting known credential fields or routes', () => {
  for (const url of [
    'https://example.org/article?tab=1#section-2',
    'https://example.org/search?q=login#toc',
    'https://example.org/#/guide?sort=asc',
  ]) assert.equal(check.shouldCapture({...valid,url}),true,url);
  for (const url of [
    'https://example.org/article?access_token=one',
    'https://example.org/article#id_token=one',
    'https://example.org/#/guide?%2574oken=one',
    'https://example.org/#/%6Cogin',
  ]) assert.equal(check.decide({...valid,url}),'sensitive',url);
});

test('keeps benign headings while screening all assigned fragment fields', () => {
  for (const fragment of ['#code','#token','#reference','#heading?sort=1#section']) {
    assert.equal(check.decide({...valid,url:'https://fixture.example/guide'+fragment}),'allowed');
  }
  for (const fragment of ['#/article?view=1?access_token=synthetic','#/article?view=1;token=synthetic','#/article%3Fview%3D1%3Fcode%3Dsynthetic','#prefs%5Bpassword%5D=synthetic']) {
    assert.equal(check.decide({...valid,url:'https://fixture.example/guide'+fragment}),'sensitive');
  }
});
test('normalizes trailing DNS dots consistently for exclusions and protected hosts', () => {
  const restricted = new PolicyEngine({block:['example.com','*.fixture.example']});
  assert.equal(restricted.decide({...valid,url:'https://example.com./guide'}),'user-block');
  assert.equal(restricted.decide({...valid,url:'https://sub.fixture.example./guide'}),'user-block');
  assert.equal(restricted.decide({...valid,url:'https://1password.com./guide'}),'sensitive');
  assert.equal(restricted.decide({...valid,url:'https://example.com../guide'}),'unsafe-url');
});
