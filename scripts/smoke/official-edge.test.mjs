import assert from 'node:assert/strict';
import test from 'node:test';
import {unavailableEdgeApi} from './official-edge.mjs';

test('only known unsupported official extension installation capabilities are reported as NOT RUN',()=>{
  for(const expected of [
    "Protocol error (Extensions.loadUnpacked): 'Extensions.loadUnpacked' wasn't found",
    'Protocol error (Extensions.loadUnpacked): The caller does not have permission to invoke this method.',
    'Unpacked installation is disabled by enterprise policy',
  ]) assert.equal(unavailableEdgeApi(expected),true,expected);
  for(const expected of ['Can not read manifest at extension path','Expected Pinned to appear','Browser closed','Timed out after 15000 ms'])
    assert.equal(unavailableEdgeApi(expected),false,expected);
});
