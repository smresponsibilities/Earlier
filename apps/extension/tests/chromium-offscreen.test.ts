import { expect, test } from 'vitest';
import { singleFlightOffscreen } from '../media/chromium-offscreen';

test('idle image processing and session media serialize on one offscreen document', async () => {
  let current = false;
  const actions: string[] = [];
  const runtime = { getURL: (path: string) => 'chrome-extension://fixture/' + path };
  const api = {
    hasDocument: async () => current,
    closeDocument: async () => {
      expect(current).toBe(true);
      actions.push('close');
      current = false;
    },
    createDocument: async ({reasons}: {reasons: string[]}) => {
      expect(current).toBe(false);
      actions.push(reasons.join('+'));
      current = true;
    },
  };
  const ensure = singleFlightOffscreen(runtime, api);
  await Promise.all([ensure(), ensure(), ensure(true), ensure(), ensure(true)]);
  expect(actions).toEqual(['WORKERS', 'close', 'WORKERS+USER_MEDIA']);
  const restarted = singleFlightOffscreen(runtime, api);
  await restarted(); // A fresh worker can still use the existing document for image work.
  await restarted(true);
  expect(actions).toEqual(['WORKERS', 'close', 'WORKERS+USER_MEDIA', 'close', 'WORKERS+USER_MEDIA']);
});
