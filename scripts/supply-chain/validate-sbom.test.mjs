import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSchemaValidator, enrichBom, lockIntegrity, validateReleasePolicy } from './validate-sbom.mjs';

const fixtureBytes=Buffer.from('fixture lockfile');
const rootRef='pkg:npm/earlier-workspace@0.0.0';
const runtimeRef='pkg:npm/svelte@5.55.7';
const mediaRef='pkg:npm/mediabunny@1.66.8';
const sri='sha512-'+Buffer.alloc(64,19).toString('base64');
const licenses=()=>({
  schemaVersion:1,
  lockfileSha256:createHash('sha256').update(fixtureBytes).digest('hex'),
  packages:[
    {name:'svelte',version:'5.55.7',license:'MIT'},
    {name:'mediabunny',version:'1.66.8',license:'MPL-2.0'},
    {name:'wxt',version:'0.21.5',license:'MIT',bundledTooling:true},
    {name:'@wxt-dev/browser',version:'0.3.10',license:'MIT',bundledTooling:true},
  ],
});
const lock=()=>({lockfileVersion:'9.0',packages:{
  'svelte@5.55.7':{resolution:{integrity:sri}},
  'mediabunny@1.66.8':{resolution:{integrity:sri}},
  'wxt@0.21.5':{resolution:{integrity:sri}},
  '@wxt-dev/browser@0.3.10':{resolution:{integrity:sri}},
}});
const bom=()=>({
  bomFormat:'CycloneDX',specVersion:'1.6',
  metadata:{component:{type:'library',name:'earlier-workspace',version:'0.0.0',purl:rootRef,'bom-ref':rootRef}},
  components:[{type:'library',name:'svelte',version:'5.55.7',purl:runtimeRef,'bom-ref':runtimeRef},
    {type:'library',name:'mediabunny',version:'1.66.8',purl:mediaRef,'bom-ref':mediaRef}],
  dependencies:[{ref:rootRef,dependsOn:[runtimeRef,mediaRef]},{ref:runtimeRef,dependsOn:[]},{ref:mediaRef,dependsOn:[]}],
});
const enriched=()=>enrichBom(bom(),licenses(),fixtureBytes,lock);
test('joins the authoritative license and SRI, adds only reviewed bundled helpers and does not hash local source',()=>{
  const raw=bom();
  const artifact=enrichBom(raw,licenses(),fixtureBytes,lock);
  assert.deepEqual(validateReleasePolicy(artifact),{components:5,registryPackages:4,workspacePackages:1});
  assert.equal(raw.components.length,2);
  assert.equal(artifact.metadata.component.hashes,undefined);
  assert.deepEqual(artifact.components[0].licenses,[{expression:'MIT'}]);
  assert.deepEqual(artifact.components[0].externalReferences[0].hashes,[{alg:'SHA-512',content:'13'.repeat(64)}]);
  assert.equal(artifact.components[3].purl,'pkg:npm/%40wxt-dev/browser@0.3.10');
  assert.ok(artifact.dependencies[0].dependsOn.includes('pkg:npm/wxt@0.21.5'));
});
test('rejects invalid versions, duplicate refs, unknown edge refs, unreachable nodes and missing graph rows',()=>{
  for(const [change,error] of [
    [d=>{d.specVersion='1.5';},/1\.6/],
    [d=>{d.components.push(d.components[0]);},/duplicate bom-ref/],
    [d=>{d.dependencies[0].dependsOn.push('unknown');},/Invalid dependency edge/],
    [d=>{d.dependencies[0].dependsOn.pop();},/Unreachable/],
    [d=>{d.dependencies.pop();},/Missing dependency graph nodes/],
    [d=>{d.components[0].version='3.0.0';},/disagrees/],
    [d=>{delete d.components[0].licenses;},/Missing or unreviewed license/],
    [d=>{d.components[0].licenses=[{expression:'MIT OR LicenseRef-proprietary'}];},/Missing or unreviewed license/],
    [d=>{d.components[0].licenses=[{expression:'ISC'}];},/Unexpected license/],
    [d=>{d.components.shift();d.dependencies.shift();d.dependencies.shift();d.dependencies.unshift({ref:rootRef,dependsOn:[mediaRef,...d.components.slice(1).map(row=>row.purl)]});},/Missing pinned/],
    [d=>{delete d.components[0].externalReferences[0].hashes;},/Missing registry distribution digest/],
    [d=>{d.components[0].externalReferences[0].url='https://registry.npmjs.org/wrong/-/svelte-5.55.7.tgz';},/Missing exact HTTPS/],
  ]){
    const d=enriched();
    change(d);
    assert.throws(()=>validateReleasePolicy(d),error);
  }
});
test('rejects report drift, missing or extra license coverage, and unreviewed build-tool origins',()=>{
  const report=licenses(); report.lockfileSha256='other';
  assert.throws(()=>enrichBom(bom(),report,fixtureBytes,lock),/exact lockfile/);
  const missing=licenses(); missing.packages.shift();
  assert.throws(()=>enrichBom(bom(),missing,fixtureBytes,lock),/No reviewed installed license/);
  const extra=licenses(); extra.packages.push({name:'extra',version:'1.0.0',license:'ISC'});
  assert.throws(()=>enrichBom(bom(),extra,fixtureBytes,lock),/packages missing from SBOM/);
  const forge=licenses(); forge.packages[0].bundledTooling=true;
  assert.throws(()=>enrichBom(bom(),forge,fixtureBytes,lock),/Invalid bundled tooling/);
  const unwitnessed=licenses(); unwitnessed.packages.find(row=>row.name==='wxt').bundledTooling=false;
  assert.throws(()=>enrichBom(bom(),unwitnessed,fixtureBytes,lock),/Invalid bundled tooling/);
});
test('rejects malformed, short, zero, duplicate or SHA-1 digest and unknown lock package',()=>{
  for(const value of [undefined,'bad','sha512-Zm9v','sha512-'+Buffer.alloc(64).toString('base64'),sri+' '+sri,'sha1-'+Buffer.alloc(20,99).toString('base64')])
    assert.throws(()=>lockIntegrity(value),/lockfile registry SRI|lockfile registry integrity/);
  assert.throws(()=>enrichBom(bom(),licenses(),fixtureBytes,()=>({lockfileVersion:'9.0',packages:{}})),/not in exact lockfile/);
});
const schemaDir=process.env.EARLIER_CYCLONEDX_SCHEMA_DIR;
test('official schema rejects structurally invalid BOM even when local graph policy still passes',{skip:!schemaDir},async()=>{
  const validate=await createSchemaValidator(schemaDir), good=enriched();
  assert.doesNotThrow(()=>validate(good));
  for(const change of [
    d=>{d.components[0].type='no-such-component-type';},
    d=>{d.version='1';},
    d=>{d.serialNumber='not a uuid';},
    d=>{d.metadata.timestamp='yesterday';},
  ]){
    const d=enriched();
    change(d);
    assert.doesNotThrow(()=>validateReleasePolicy(d));
    assert.throws(()=>validate(d),/CycloneDX 1\.6 schema/);
  }
});
test('refuses tampered schema even if the modified JSON still parses',{skip:!schemaDir},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'earlier-sbom-schema-'));
  try{
    for(const file of ['bom-1.6.schema.json','jsf-0.82.schema.json','spdx.schema.json'])
      await cp(join(schemaDir,file),join(dir,file));
    const target=join(dir,'spdx.schema.json');
    await writeFile(target,(await readFile(target,'utf8'))+'\n');
    await assert.rejects(createSchemaValidator(dir),/Schema SHA-256 mismatch/);
  }finally{await rm(dir,{recursive:true,force:true});}
});
