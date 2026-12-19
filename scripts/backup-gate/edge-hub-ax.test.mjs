import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectAxSaveActions } from './edge-hub-ax.mjs';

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
