import { expect, test } from 'vitest';
import { manualCaptureThrottle } from '../entrypoints/popup/throttle';

test('a backward clock step fails closed once and rebases the throttle', () => {
  expect(manualCaptureThrottle(90_000,10_000)).toEqual({allowed:false,record:true});
  expect(manualCaptureThrottle(10_000,11_499)).toEqual({allowed:false,record:false});
  expect(manualCaptureThrottle(10_000,11_500)).toEqual({allowed:true,record:true});
});
test('invalid clocks are never accepted and an empty timestamp can start', () => {
  expect(manualCaptureThrottle(undefined,10_000)).toEqual({allowed:true,record:true});
  expect(manualCaptureThrottle(200,NaN)).toEqual({allowed:false,record:false});
});
