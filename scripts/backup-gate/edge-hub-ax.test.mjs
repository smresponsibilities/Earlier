import test from 'node:test';
import assert from 'node:assert/strict';
import { attestHubAxButton, inspectAxSaveActions } from './edge-hub-ax.mjs';

function button(name,id,options={}){
  return {role:{value:options.role??'button'},name:{value:name},backendDOMNodeId:id,
    ignored:options.ignored??false,properties:['hidden','disabled'].filter(name=>options[name])
      .map(name=>({name,value:{value:true}}))};
}

test('composed AX resolves host alias and native button to only one backend action',()=>{
  const {candidates,counts}=inspectAxSaveActions([button('Save as…',1,{ignored:true}),button('Save as',2),button('Save as',2)]);
  assert.deepEqual(candidates,[2]);assert.equal(counts.axMatching,3);assert.equal(counts.axHidden,1);assert.equal(counts.axDuplicateBackend,1);
});
test('separate computed buttons remain separate; the caller must prove at most one eligible control',()=>{
  const {candidates}=inspectAxSaveActions([button('Save as',2),button('Save as earlier-metadata-v1.json',3)]);
  assert.deepEqual(candidates,[2,3]);
});
test('diagnostics distinguish hidden, disabled, missing DOM node, and zero permitted Save As actions',()=>{
  const {counts,candidates,state}=inspectAxSaveActions([
    button('Save as',1,{hidden:true}),button('Save as…',2,{disabled:true}),button('Save as',null),
    button('Save',3),button('Keep',4),button('Open',5),button('Save asphalt',6),button('Save as',7,{role:'link'}),
  ]);
  assert.deepEqual(candidates,[]);assert.equal(state,'ax-no-eligible-name');assert.equal(counts.axMatching,3);
  assert.equal(counts.axHidden,1);assert.equal(counts.axDisabled,1);assert.equal(counts.axMissingBackend,1);
});
test('incomplete large row or candidate sets fail closed',()=>{
  assert.equal(inspectAxSaveActions(Array(241).fill(button('Save as',1))).state,'ax-scan-capped');
  assert.equal(inspectAxSaveActions(Array.from({length:13},(_,i)=>button('Save as',i+1))).state,'ax-action-budget-exceeded');
});

function domFixture({tag='a',focusable=true,visible=true,width=30,disabled=false,belongs=true,enclosing=false}={}){
  const d={visibilityState:'visible',activeElement:null,hasFocus:()=>true};
  const w={};w.top=w;globalThis.window=w;globalThis.document=d;globalThis.location={href:'edge://downloads-hub/'};
  delete globalThis.earlierVerifiedEdgeHubAxAction;
  const row={isConnected:true,ownerDocument:d,localName:'downloads-item',getAttribute:()=>null,matches:()=>false,hasAttribute:()=>false};
  globalThis.earlierVerifiedEdgeHubRow=row;
  const attrs=new Map(tag==='a'?[['href','#']]:tag.includes('-')&&focusable?[['tabindex','0']]:[]);
  const make=(localName,map,values)=>({
    localName,isConnected:true,ownerDocument:d,inert:false,disabled:values.disabled??false,tabIndex:values.focusable?0:-1,
    assignedSlot:null,parentElement:values.parent,getRootNode:()=>d,
    matches(selector){if(selector===':disabled')return this.disabled;
      if(selector==='a[href]')return localName==='a'&&map.has('href');
      if(selector.startsWith('button,'))return localName==='button';
      if(selector==='[role=button],[role=menuitem]')return ['button','menuitem'].includes(map.get('role'));
      return false;
    },getAttribute:name=>map.get(name)??null,hasAttribute:name=>map.has(name),
    checkVisibility:()=>values.visible,getClientRects:()=>[{width:values.width,height:20}],
    focus(){if(values.focusable)d.activeElement=this;},textContent:'',
  });
  const parent=enclosing?make('button',new Map([['aria-label','Save as']]),{parent:row,focusable:true,visible:true,width:30}):row;
  const source=make(tag,attrs,{parent:belongs?parent:null,focusable,visible,width,disabled});
  return source;
}
test('compiled AX button with native link or focusable custom DOM shape is attested by real focus',()=>{
  for(const tag of ['a','edge-action-button']){
    const source=domFixture({tag});
    const first=attestHubAxButton.call(source,'arm');
    assert(first.eligible&&first.focused);assert(first.fixtureAncestor&&first.rect&&first.cssVisible&&first.focusable);
    assert(attestHubAxButton.call(source,'verify').focused);
  }
});
test('only a narrow explicit Save-as ancestor may supply the legitimate native focus control',()=>{
  const source=domFixture({tag:'span',focusable:false,enclosing:true});
  const r=attestHubAxButton.call(source,'arm');
  assert(r.eligible&&r.focused&&r.ancestorControl);assert.equal(r.shape,'native-button');
});
test('do not send input for no row, geometry, CSS visibility, disabled, or non-focusable controls',()=>{
  const cases=[
    [{belongs:false},'outside-exact-fixture-row'],[{width:0},'no-positive-control-rectangle'],
    [{visible:false},'control-css-hidden'],[{disabled:true},'disabled-or-hidden-ancestor'],
    [{tag:'span',focusable:false},'control-not-focusable'],
  ];
  for(const [options,reason] of cases){
    const r=attestHubAxButton.call(domFixture(options),'arm');
    assert.equal(r.reason,reason);assert(!r.eligible&&!r.focused);
  }
});
