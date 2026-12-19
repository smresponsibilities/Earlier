// Optional CI diagnostic only. Accept only this gate's disposable git archive;
// never instrument the candidate package or a user's working copy/profile.
import assert from 'node:assert/strict';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, relative, resolve } from 'node:path';

assert.equal(process.env.GITHUB_ACTIONS,'true');
const scratch=await realpath(process.argv[2]);
const runnerTemp=await realpath(process.env.RUNNER_TEMP);
assert(basename(scratch).startsWith('earlier-firefox-trace.')&&!relative(runnerTemp,scratch).startsWith('..')&&scratch!==runnerTemp);
async function insert(path,needle,change){
  const file=resolve(scratch,'apps/extension/entrypoints/rewind',path);
  const original=await readFile(file,'utf8');
  assert.equal(original.split(needle).length,2,'Production trace anchor changed: '+path);
  await writeFile(file,original.replace(needle,()=>change+needle));
}
await insert('data.ts','    return { moments, days, day, edits:',`    const marker = globalThis as typeof globalThis & {__earlierCiStorageTrace?: unknown};
    marker.__earlierCiStorageTrace = {
      availableDays:days.length, capturedDates:capturedDates.size, requestedDayMatches:requestedDay===day,
      framesRead:frames.length, acceptedFrameOrigins:frames.filter(frame=>Boolean(safeOrigin(frame.url))).length,
      returnedMoments:moments.length, returnedSavedMoments:moments.filter(item=>Boolean(item.frame)).length,
      sameLocalDay:moments.filter(item=>dayKey(item.ts)===day).length, setupComplete:saved?.onboardingCompleted===true,
    };
`);
await insert('Overview.svelte','        ready = true;',`        const marker = globalThis as typeof globalThis & {__earlierCiRenderTrace?: unknown};
        void tick().then(()=>{
          if (!alive || generation !== epoch) return;
          marker.__earlierCiRenderTrace = {
            receivedMoments:result.moments.length, currentMoments:moments.length,
            sameLocalDay:moments.filter(item=>dayKey(item.ts)===day).length,
            dayMatchesResult:day===result.day, blocks:blocks.length, matchingBlocks:matchingBlocks.length,
            visibleBlocks:shown.length, pinnedOnly, searchEmpty:!query.trim(),
          };
        });
`);
