import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createFixture } from './windows-fixture-server.mjs';
const server=createFixture();
let base;
before(async () => {
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  assert.equal(server.address().address,'127.0.0.1');
  base='http://127.0.0.1:'+server.address().port;
});
after(()=>new Promise(resolve=>server.close(resolve)));
for(const path of ['/','/article','/diagram','/login','/checkout','/api/health']) {
  test(path+' returns only synthetic local resources',async()=>{
    const r=await fetch(base+path);
    assert.equal(r.status,200);
    assert.match(r.headers.get('content-security-policy'), /default-src 'none';.*form-action 'none'/);
    const body=await r.text();
    for(const [,url] of body.matchAll(/(?:src|href|action)="([^"]+)"/g))
      assert.ok(/^\/(?!\/)/.test(url)||url==='data:,',url);
    assert.doesNotMatch(body,/https?:\/\//i);
    if(path==='/api/health') assert.deepEqual(JSON.parse(body),{ok:true,fixture:'earlier-windows'});
  });
}
test('rejects writes and unknown paths',async()=>{
  assert.equal((await fetch(base+'/login',{method:'POST'})).status,405);
  assert.equal((await fetch(base+'/not-exposed')).status,404);
});

test('serves the same fixture when a query and real heading anchor are used',async()=>{
  const plain = await fetch(base+'/article');
  const decorated = await fetch(base+'/article?tab=1#section-2');
  assert.equal(decorated.status,200);
  const body = await decorated.text();
  assert.equal(body,await plain.text());
  assert.doesNotMatch(body,/tab=1/);
});
