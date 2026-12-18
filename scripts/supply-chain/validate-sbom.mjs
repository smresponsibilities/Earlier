import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseLicense } from './check-licenses.mjs';

const require = createRequire(new URL('./validate-sbom-tools/package.json', import.meta.url));
const schemaCommit = '8a27bfd1be5be0dcb2c208a34d2f4fa0b6d75bd7'; // CycloneDX 1.6.1
const schemaBase = 'http://cyclonedx.org/schema/';
const schemaDigests = {
  'bom-1.6.schema.json': 'efc54d749e32a6e16abd19394b80b4c67d846e12c782e04505130375f94ea541',
  'jsf-0.82.schema.json': '8bae002c25e723db7ee1f26afde680ae1a2b1a8f6b4b4b0fd65dc3becb090aae',
  'spdx.schema.json': 'c41917196639055e9f9670811bac23ef777732144f3ff5a2f39686f61580dbe6',
};
const localPackages = new Set(['earlier-workspace','@earlier/core','@earlier/media','@earlier/storage','@earlier/ui','@earlier/demo','@earlier/extension']);
const requiredRuntime = new Map([['svelte@5.55.7','MIT'],['mediabunny@1.66.8','MPL-2.0']]);
const bundledTooling = new Set(['wxt@0.21.5','@wxt-dev/browser@0.3.10']);
const toolingProperty = 'earlier:bundled-build-tool-runtime';
const length = {'SHA-256':32,'SHA-384':48,'SHA-512':64};
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
function check(ok, reason) { if (!ok) throw new Error(reason); }
const json = async file => JSON.parse(await readFile(file,'utf8'));
const asArray = value => Array.isArray(value) ? value : [];
const key = ({name,version}) => name+'@'+version;

function verifySchema(name, bytes) {
  check(sha256(bytes)===schemaDigests[name],'Schema SHA-256 mismatch: '+name);
  const schema=JSON.parse(bytes);
  check(schema.$id===schemaBase+name,'Unexpected schema identity: '+name);
  return schema;
}

async function prepareSchemas(dir) {
  const payloads=await Promise.all(Object.keys(schemaDigests).map(async name=>{
    const response=await fetch('https://raw.githubusercontent.com/CycloneDX/specification/'+schemaCommit+'/schema/'+name,
      {redirect:'error',signal:AbortSignal.timeout(30_000)});
    check(response.ok,'Schema fetch failed for '+name+' ('+response.status+')');
    const bytes=Buffer.from(await response.arrayBuffer());
    verifySchema(name,bytes);
    return [name,bytes];
  }));
  await mkdir(dir,{recursive:true});
  for(const [name,bytes] of payloads)await writeFile(join(dir,name),bytes);
}

export async function createSchemaValidator(dir) {
  const Ajv=require('ajv');
  const ajv=new Ajv({strict:false,allErrors:false,validateFormats:true});
  require('ajv-formats')(ajv);
  require('ajv-formats-draft2019')(ajv);
  for(const name of Object.keys(schemaDigests))ajv.addSchema(verifySchema(name,await readFile(join(dir,name))));
  const validate=ajv.getSchema(schemaBase+'bom-1.6.schema.json');
  return value=>{
    if(!validate(value)){
      const error=validate.errors?.[0];
      throw new Error('CycloneDX 1.6 schema: '+(error?.instancePath||'/')+' '+(error?.message||'invalid'));
    }
  };
}

function identity(component) {
  const purl=component.purl;
  check(typeof purl==='string','Missing component package URL');
  const match=/^pkg:npm\/([^@?#]+)@([^/?#]+)$/.exec(purl);
  check(match,'Invalid npm package URL: '+purl);
  const [,rawName,version]=match;
  const name=decodeURIComponent(rawName);
  check(/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(name),'Invalid npm package identity: '+name);
  const actual=component.group ? component.group+'/'+component.name : component.name;
  check(actual===name&&version===component.version,'Component identity disagrees with package URL: '+purl);
  return {name,version};
}

function graph(bom) {
  check(bom?.bomFormat==='CycloneDX'&&bom.specVersion==='1.6','Expected CycloneDX 1.6');
  const root=bom.metadata?.component;
  check(root&&identity(root).name==='earlier-workspace','Expected Earlier workspace metadata root');
  const components=new Map(), identities=new Set();
  for(const row of [root,...asArray(bom.components)]){
    check(!row.components?.length,'Flat pnpm graph required; nested components would evade coverage');
    const id=identity(row);
    check(row['bom-ref']===row.purl&&!components.has(row['bom-ref']),'Invalid or duplicate bom-ref: '+row['bom-ref']);
    check(!identities.has(key(id)),'Duplicate package identity: '+key(id));
    identities.add(key(id));
    components.set(row['bom-ref'],{row,...id});
  }
  check(components.size>1,'SBOM has no dependency components');
  const edges=new Map();
  for(const edge of asArray(bom.dependencies)){
    check(components.has(edge.ref)&&!edges.has(edge.ref),'Unknown or duplicate dependency ref: '+edge.ref);
    check(Array.isArray(edge.dependsOn),'Missing dependsOn array for '+edge.ref);
    check(new Set(edge.dependsOn).size===edge.dependsOn.length,'Duplicate dependency edge: '+edge.ref);
    for(const ref of edge.dependsOn)check(components.has(ref)&&ref!==edge.ref,'Invalid dependency edge: '+edge.ref+' -> '+ref);
    edges.set(edge.ref,edge.dependsOn);
  }
  check(edges.size===components.size,'Missing dependency graph nodes');
  const pending=[root['bom-ref']], visited=new Set(pending);
  for(let i=0;i<pending.length;i++)for(const ref of edges.get(pending[i]))if(!visited.has(ref)){
    pending.push(ref); visited.add(ref);
  }
  check(visited.size===components.size,'Unreachable SBOM component');
  return components;
}

function validLicense(value) {
  try { return parseLicense(value).expression===value; }
  catch { return false; }
}

export function validateReleasePolicy(bom) {
  const components=graph(bom);
  let npmPackages=0;
  const presentTooling=new Set();
  const presentRuntime=new Set();
  for(const {row,name,version} of components.values()){
    if(localPackages.has(name))continue; // First-party workspace source; no registry distribution or invented hash.
    npmPackages++;
    const id=key({name,version});
    const flag=asArray(row.properties).find(p=>p.name===toolingProperty);
    if(bundledTooling.has(id)){
      check(flag?.value==='verified-installed-source','Missing reviewed bundled build-tool provenance: '+id);
      presentTooling.add(id);
    }else check(!flag,'Unexpected bundled build-tool provenance: '+id);
    check(asArray(row.licenses).length===1&&validLicense(row.licenses[0]?.expression),'Missing or unreviewed license: '+id);
    if(requiredRuntime.has(id)){
      check(requiredRuntime.get(id)===row.licenses[0].expression,'Unexpected license on pinned runtime '+id);
      presentRuntime.add(id);
    }
    const distribution=asArray(row.externalReferences).filter(ref=>ref.type==='distribution');
    check(distribution.length===1&&isRegistryTarball(distribution[0].url,name,version),'Missing exact HTTPS distribution reference: '+name+'@'+version);
    const hashes=asArray(distribution[0].hashes);
    check(hashes.length>0,'Missing registry distribution digest: '+name+'@'+version);
    for(const hash of hashes)check(length[hash.alg]&&hash.content.length===length[hash.alg]*2&&
      /^[a-f0-9]+$/.test(hash.content)&&!/^[0]+$/.test(hash.content),'Invalid registry distribution digest: '+name+'@'+version);
  }
  check(npmPackages>0,'SBOM has no registry packages');
  check(presentTooling.size===bundledTooling.size,'Missing reviewed bundled build-tool dependencies');
  check(presentRuntime.size===requiredRuntime.size,'Missing pinned Svelte or Mediabunny runtime');
  return {components:components.size,registryPackages:npmPackages,workspacePackages:components.size-npmPackages};
}

export function lockIntegrity(integrity) {
  check(typeof integrity==='string'&&integrity.trim(),'Missing lockfile registry integrity');
  const seen=new Set();
  return integrity.trim().split(/\s+/).map(entry=>{
    const match=/^(sha256|sha384|sha512)-([A-Za-z0-9+/]+={0,2})$/.exec(entry);
    check(match,'Unsupported or invalid lockfile registry SRI');
    const alg='SHA-'+match[1].slice(3), decoded=Buffer.from(match[2],'base64');
    check(!seen.has(alg)&&decoded.length===length[alg]&&decoded.toString('base64')===match[2]&&
      decoded.some(byte=>byte!==0),'Invalid lockfile registry SRI digest');
    seen.add(alg);
    return {alg,content:decoded.toString('hex')};
  });
}

function registryPath(name,version) {
  return '/'+name+'/-/'+name.split('/').at(-1)+'-'+version+'.tgz';
}
function isRegistryTarball(raw,name,version) {
  try {
    const url=new URL(raw);
    return url.origin==='https://registry.npmjs.org'&&!url.username&&!url.password&&!url.search&&!url.hash&&
      decodeURIComponent(url.pathname)===registryPath(name,version);
  } catch { return false; }
}
function registryUrl(name,version,resolution) {
  const url=resolution.tarball??'https://registry.npmjs.org'+registryPath(name,version);
  check(isRegistryTarball(url,name,version),'Nonstandard registry resolution requires review: '+name+'@'+version);
  return url;
}

export function enrichBom(raw, licenses, lockBytes, parseLock) {
  check(licenses?.schemaVersion===1&&licenses.lockfileSha256===sha256(lockBytes),
    'Installed license report does not match the exact lockfile');
  check(Array.isArray(licenses.packages),'Installed license report has no package list');
  const reports=new Map();
  for(const row of licenses.packages){
    const id=key(row);
    check(typeof row.name==='string'&&typeof row.version==='string'&&
      validLicense(row.license)&&!reports.has(id),'Invalid or duplicate reviewed license entry: '+id);
    check(Boolean(row.bundledTooling)===bundledTooling.has(id),'Invalid bundled tooling declaration: '+id);
    reports.set(id,parseLicense(row.license).expression);
  }
  const lock=parseLock(lockBytes.toString('utf8'));
  check(String(lock?.lockfileVersion)==='9.0'&&lock.packages&&typeof lock.packages==='object','Expected pnpm v9 lockfile packages');
  const bom=structuredClone(raw);
  const inventory=graph(bom);
  const ids=new Set([...inventory.values()].map(key));
  const rootEdge=bom.dependencies.find(row=>row.ref===bom.metadata.component['bom-ref']);
  for(const id of bundledTooling){
    check(reports.has(id),'Missing installed license and provenance for bundled helper '+id);
    if(ids.has(id))continue;
    const at=id.lastIndexOf('@'), name=id.slice(0,at), version=id.slice(at+1);
    const group=name.startsWith('@') ? name.split('/')[0] : undefined;
    const purl='pkg:npm/'+name.replace(/^@/,'%40')+'@'+version;
    const row={type:'library',name:name.split('/').at(-1),version,purl,'bom-ref':purl,scope:'required',...(group?{group}:{})};
    bom.components.push(row);
    rootEdge.dependsOn.push(purl);
    bom.dependencies.push({ref:purl,dependsOn:[]});
  }
  for(const {row,name,version} of graph(bom).values()){
    if(localPackages.has(name))continue;
    const id=key({name,version});
    check(reports.has(id),'No reviewed installed license for '+id);
    const resolution=Object.hasOwn(lock.packages,id) ? lock.packages[id]?.resolution : undefined;
    check(resolution,'Package not in exact lockfile: '+id);
    row.licenses=[{expression:reports.get(id)}];
    if(bundledTooling.has(id))row.properties=[...asArray(row.properties).filter(p=>p.name!==toolingProperty),
      {name:toolingProperty,value:'verified-installed-source'}];
    row.externalReferences=[...asArray(row.externalReferences).filter(ref=>ref.type!=='distribution'),
      {type:'distribution',url:registryUrl(name,version,resolution),hashes:lockIntegrity(resolution.integrity)}];
    reports.delete(id);
  }
  check(!reports.size,'Production license report packages missing from SBOM: '+[...reports.keys()].join(', '));
  validateReleasePolicy(bom);
  return bom;
}

async function main(args) {
  if(args[0]==='--prepare-schemas'&&args.length===2){
    await prepareSchemas(args[1]);
    console.log('Verified pinned CycloneDX 1.6.1 schema bytes');
  }else if(args[0]==='--enrich'&&args.length===6){
    const [raw,report,lock,out,dir]=args.slice(1);
    check(resolve(out)!==resolve(raw),'Enriched artifact must not overwrite raw SBOM');
    const validate=await createSchemaValidator(dir);
    const base=await json(raw);
    validate(base);
    const yaml=require('yaml');
    const bom=enrichBom(base,await json(report),await readFile(lock),text=>yaml.parse(text,{maxAliasCount:0}));
    validate(bom);
    await writeFile(out,JSON.stringify(bom,null,2)+'\n');
    console.log(JSON.stringify({schema:'CycloneDX 1.6.1',...validateReleasePolicy(bom)}));
  }else if(args.length===2){
    const [file,dir]=args;
    const bom=await json(file);
    const validate=await createSchemaValidator(dir);
    validate(bom);
    console.log(JSON.stringify({schema:'CycloneDX 1.6.1',...validateReleasePolicy(bom)}));
  }else throw new Error('Usage: validate-sbom.mjs --prepare-schemas DIR | --enrich RAW LICENSE_REPORT LOCK OUT SCHEMA_DIR | BOM SCHEMA_DIR');
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  main(process.argv.slice(2)).catch(error=>{console.error(error.message);process.exitCode=1;});
}
