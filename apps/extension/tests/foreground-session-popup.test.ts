import assert from 'node:assert/strict';
import { test } from 'vitest';
import { parseSessionReply, sameForegroundSessionTarget } from '../entrypoints/popup/foreground-session-state.ts';

test('unknown and malformed session replies fail closed', () => {
  for (const input of [null, {}, {status:'arbitrary'}, {status:'running',expiresAt:Infinity,frames:2},
     {status:'running',expiresAt:100,frames:31}, {status:'running',expiresAt:100,frames:0.5}]) {
    assert.equal(parseSessionReply(input),null);
  }
  assert.deepEqual(parseSessionReply({status:'running',expiresAt:100,frames:30}),{status:'running',expiresAt:100,frames:30});
  assert.deepEqual(parseSessionReply({status:'off',reason:'secret details'}),{status:'off'});
});
test('consent cannot silently switch tabs, windows, or documents', () => {
  const before = {tabId:1,windowId:2,url:'https://example.org/first'};
  assert.equal(sameForegroundSessionTarget(before,{...before}),true);
  for (const after of [null,{...before,tabId:8},{...before,windowId:7},{...before,url:'https://example.org/changed'}]) {
    assert.equal(sameForegroundSessionTarget(before,after),false);
  }
});

test('startup replies retain only finite phase and reason labels across rollback', () => {
  assert.deepEqual(parseSessionReply({status:'stopping',startStage:'stream-id',reason:'capture-error'}),
    {status:'stopping',startStage:'stream-id',reason:'capture-error'});
  assert.deepEqual(parseSessionReply({status:'off',startStage:'https://private.example/path',reason:'private'}),
    {status:'off'});
});
