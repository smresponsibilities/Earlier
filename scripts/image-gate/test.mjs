import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeJpeg, imageDimensions, ImageProcessor } from '../../packages/media/src/image.ts';
import { singleFlightOffscreen } from '../../apps/extension/media/chromium-offscreen.ts';
import { isNavigationIdentity, readImageSession } from '../../apps/extension/media/session.ts';

const jpeg = 'data:image/jpeg;base64,' + Buffer.from([255,216,255,192,0,8,8,0,32,0,32,0,255,217]).toString('base64');
test('bounded JPEG frame and positive 16-pixel-aligned output', () => {
  assert.equal(decodeJpeg(jpeg).type, 'image/jpeg');
  assert.throws(() => decodeJpeg(jpeg.replace('jpeg','png')));
  assert.throws(() => decodeJpeg('data:image/jpeg;base64,YQ=='));
  assert.deepEqual(imageDimensions(1920,1080), {width:1280,height:720});
  assert.deepEqual(imageDimensions(7,7), {width:16,height:16});
});
test('one creation under ten calls, then one recovery for a lost document', async () => {
  let created = 0, present = false;
  const ensure = singleFlightOffscreen({
    getURL: path => 'chrome-extension://test/' + path,
    getContexts: async filter => {
      assert.deepEqual(filter.documentUrls, ['chrome-extension://test/image-offscreen.html']);
      return present ? [{}] : [];
    },
  }, { createDocument: async () => { created++; present = true; } });
  await Promise.all(Array.from({length:10}, ensure));
  assert.equal(created, 1);
  present = false;
  await Promise.all(Array.from({length:10}, ensure));
  assert.equal(created, 2);
});
test('session dedup bound, salt scope, and no raw navigation URL storage', async () => {
  let values = {};
  const storage = { get: async () => values, set: async items => { values = items; } };
  const nav = { tabId: 1, openerTabId: 2, navigationId:'n0', url:'https://fixture.test/a' };
  assert(isNavigationIdentity(nav));
  assert.equal(isNavigationIdentity({ ...nav, url: 'https://user:secret@fixture.test/' }), false);
  await assert.rejects(readImageSession(storage, { ...nav, url: 'file:///tmp/example' }), /Invalid navigation identity/);
  const first = await readImageSession(storage,nav);
  await first.save('0000000000000000');
  assert.equal((await readImageSession(storage,nav)).hash, '0000000000000000');
  assert.equal((await readImageSession(storage,{...nav,openerTabId:3})).hash,undefined);
  assert.equal((await readImageSession(storage,{...nav,url:'https://fixture.test/b'})).hash,undefined);
  for (let i=1;i<=70;i++) await (await readImageSession(storage,{...nav,navigationId:'n'+i})).save('0000000000000000');
  assert.equal(Object.values(values)[0].length,64);
  assert.equal((await readImageSession(storage,nav)).hash,undefined);
  assert.doesNotMatch(JSON.stringify(values), /fixture/);
});
test('pass-two call count, 300 operations and bitmap closure under synthetic canvas', async () => {
  let small=0, full=0, closed=0, encoding='image/webp';
  globalThis.OffscreenCanvas = class {
    getContext(){return {drawImage(){},getImageData(){return {data:new Uint8ClampedArray(9*8*4)}}};}
    async convertToBlob({ type }) {return new Blob([new Uint8Array([0])], {type: type==='image/webp' ? encoding : type});}
  };
  globalThis.createImageBitmap = async (_source, options) => {
    if (options) small++; else full++;
    return {width:1920,height:1080,close(){closed++;}};
  };
  const p=new ImageProcessor();
  for(let i=0;i<50;i++) assert.equal((await p.transform(jpeg,'0000000000000000')).duplicate,true);
  assert.equal(full,0);
  for(let i=0;i<50;i++) assert.equal((await p.transform(jpeg,'ffffffffffffffff')).duplicate,false);
  assert.equal(full,50);
  for(let i=0;i<200;i++) await p.transform(jpeg);
  assert.equal(closed,small+full);
  assert.equal(small,300);
  encoding='image/png';
  await assert.rejects(p.transform(jpeg), /encoder unavailable/);
  assert.equal((await p.transform(jpeg,undefined,true)).image.type,'image/jpeg');
});

test('trusted vault stage rejects mislabeled, revoked and failed writes; project JSON is metadata only', async () => {
  const { storeLocalImage }=await import('../../apps/extension/media/storage-seam.ts');
  const { projectImageMetadata }=await import('../../apps/extension/media/protocol.ts');
  const frame={id:'frame',day:'2026-12-17',segment:'s',domain:'fixture.test',url:'https://fixture.test',ts:1};
  const result={ hash:'0000000000000000', duplicate:false, width:16,height:32,bytes:3,mime:'image/webp',buffer:new ArrayBuffer(3) };
  let writes=0;
  const vault={ request: async ({buffer}) => { assert.equal(buffer,result.buffer); writes++; } };
  await assert.rejects(storeLocalImage({...result,mime:'image/jpeg'},frame,vault,()=>true),/encoding/);
  await assert.rejects(storeLocalImage(result,frame,vault,()=>false),/not authorized|no longer authorized/);
  await storeLocalImage({hash:result.hash,duplicate:true},frame,vault,()=>true);
  assert.equal(writes,0);
  await assert.rejects(storeLocalImage(result,frame,{request:async()=>{throw new Error('vault failed');}},()=>true),/vault failed/);
  assert.equal((await storeLocalImage(result,frame,vault,()=>true)).bytes,3);
  assert.equal(writes,1);
  assert(!Object.hasOwn(projectImageMetadata(result),'buffer'));
  assert.throws(()=>projectImageMetadata({...result,mime:'image/jpeg'}));
});
