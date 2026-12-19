// Select exact computed controls under the already attested fixture row.
export function inspectAxSaveActions(nodes) {
  const counts={axMatching:0,axHidden:0,axDisabled:0,axMissingBackend:0,axDuplicateBackend:0,axBackendCount:0,axEligible:0};
  const candidates=new Set();
  if(!Array.isArray(nodes)||nodes.length>240)return {counts,candidates:[],state:'ax-scan-capped'};
  const match=/^Save as(?![\p{L}\p{N}_])/iu;
  for(const node of nodes){
    if(!['button','menuitem'].includes(node?.role?.value)||typeof node?.name?.value!=='string'||
       !match.test(node.name.value.trim()))continue;
    counts.axMatching++;
    const has=name=>Array.isArray(node.properties)&&node.properties.some(p=>p.name===name&&p.value?.value===true);
    if(node.ignored!==false||has('hidden')||has('hiddenRoot')){counts.axHidden++;continue;}
    if(has('disabled')){counts.axDisabled++;continue;}
    const id=node.backendDOMNodeId;
    if(!Number.isSafeInteger(id)||id<=0){counts.axMissingBackend++;continue;}
    if(candidates.has(id)){counts.axDuplicateBackend++;continue;}
    candidates.add(id);
  }
  counts.axBackendCount=candidates.size;
  if(candidates.size>12)return {counts,candidates:[],state:'ax-action-budget-exceeded'};
  return {counts,candidates:[...candidates],state:candidates.size?'ax-computed-candidates':'ax-no-eligible-name'};
}
