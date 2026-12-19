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

/** Runs only in the already attested Edge Hub CDP target; self-contained. */
export function attestHubAxButton(phase) {
  const result={eligible:false,focused:false,reason:'wrong-document',shape:'unavailable',
    fixtureAncestor:false,rect:false,cssVisible:false,focusable:false,ancestorControl:false};
  const row=globalThis.earlierVerifiedEdgeHubRow;
  const source=this;
  if(!source||!source.isConnected||source.ownerDocument!==document||window!==window.top||
     !['edge://downloads/hub','edge://downloads/hub/','edge://downloads-hub','edge://downloads-hub/'].includes(location.href))return result;
  if(document.visibilityState!=='visible'){result.reason='document-not-visible';return result;}
  if(!row?.isConnected||row.ownerDocument!==document){result.reason='fixture-row-unavailable';return result;}
  const parent=el=>el.assignedSlot??el.parentElement??el.getRootNode()?.host??null;
  const shape=el=>el.matches('button,input[type=button],input[type=submit]')?'native-button':
    el.matches('a[href]')?'native-link':
    el.matches('[role=button],[role=menuitem]')?'explicit-role':
    el.localName.includes('-')?'custom':el.hasAttribute('tabindex')?'tabindex':'generic';
  const blocked=el=>el.inert||el.disabled||el.matches(':disabled')||el.getAttribute('aria-disabled')==='true'||el.getAttribute('aria-hidden')==='true';
  const isFocusable=el=>typeof el.focus==='function'&&
    (el.tabIndex>=0||el.hasAttribute('tabindex')||el.shadowRoot?.delegatesFocus===true);
  result.shape=shape(source);
  const bounded=[];
  for(let el=source,n=0;el&&n<16;el=parent(el),n++){
    if(blocked(el)){result.reason='disabled-or-hidden-ancestor';return result;}
    if(el===row){result.fixtureAncestor=true;break;}
    bounded.push(el);
  }
  if(!result.fixtureAncestor||bounded.length===0){result.reason='outside-exact-fixture-row';return result;}
  const box=el=>[...el.getClientRects()].some(rect=>rect.width>0&&rect.height>0);
  const visible=el=>el.checkVisibility({visibilityProperty:true,opacityProperty:true});
  const eligible=el=>box(el)&&visible(el)&&isFocusable(el);
  let control=source;
  if(!eligible(control)){
    // A computed AX node may be wrapped by one actual focus control. Do not
    // walk beyond the exact fixture row or assume a generic host acts for it.
    // Any substitute must be nearby and independently identify as Save As.
    const enclosing=bounded.slice(1,3).filter(el=>{
      const kind=shape(el);
      const name=(el.getAttribute('aria-label')||el.getAttribute('title')||el.textContent||'').trim();
      return ['native-button','native-link','explicit-role','custom','tabindex'].includes(kind)&&
        /^Save as(?![\p{L}\p{N}_])/iu.test(name)&&eligible(el);
    });
    if(enclosing.length>1){result.reason='ambiguous-focusable-ancestor';return result;}
    if(enclosing.length===1){control=enclosing[0];result.ancestorControl=true;result.shape=shape(control);}
  }
  result.rect=box(control);
  result.cssVisible=visible(control);
  result.focusable=isFocusable(control);
  if(!result.rect){result.reason='no-positive-control-rectangle';return result;}
  if(!result.cssVisible){result.reason='control-css-hidden';return result;}
  if(!result.focusable){result.reason='control-not-focusable';return result;}
  result.eligible=true;result.reason='eligible';
  if(phase==='arm'){
    globalThis.earlierVerifiedEdgeHubAxAction={source,control,row};
    control.focus({preventScroll:true});
  }
  const prior=globalThis.earlierVerifiedEdgeHubAxAction;
  if(prior?.source!==source||prior.control!==control||prior.row!==row)return result;
  let node=control;
  for(let depth=0;node&&depth<8;depth++){
    const root=node.getRootNode();
    if(root.activeElement!==node)return result;
    if(root===document){
      result.focused=document.hasFocus()&&document.visibilityState==='visible';
      return result;
    }
    node=root.host;
  }
  return result;
}
