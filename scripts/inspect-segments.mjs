import { mkdir, writeFile } from 'node:fs/promises';
import { clusterVisits, TopicOrganizer } from '../packages/core/src/chaptering.ts';
import { sampleTrace } from '../packages/core/fixtures/segment-trace.ts';

const frames = sampleTrace();
const segments = clusterVisits(frames);
const lanes = new TopicOrganizer().organize(segments);
const html = value => String(value).replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

const raw = frames.map(frame => `<tr><td>${html(frame.id)}</td><td>${html(frame.at / 1000)}</td><td>${html(frame.tabId)}</td><td>${html(frame.title)}</td><td>${html(frame.dwellMs / 1000)}</td></tr>`).join('');
const timeline = segments.map(segment =>
  `<li><strong>${html(segment.title)}</strong> · ${segment.frames.length} frames · ${segment.detours.length} detours
    <ul>${segment.detours.map(frame => `<li>${html(frame.id)} ${html(frame.title)}</li>`).join('')}</ul></li>`
).join('');
const organized = lanes.map(lane =>
  `<li><strong>${html(lane.bucket)}</strong>: ${lane.segments.map(segment => html(segment.title)).join(', ')}</li>`
).join('');
const result = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Earlier segment fixture</title><style>
body{font:1rem/1.5 system-ui;max-width:64rem;margin:2rem auto;padding:0 1rem;color:#18242e}
table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #ddd;padding:.2rem .55rem;text-align:left}
summary{cursor:pointer}h2{margin-top:2rem}
</style><main><h1>Earlier segment fixture</h1><p>Only synthetic visit data. ${frames.length} visits, ${segments.length} segments, ${lanes.length} lanes.</p>
<details><summary>Raw tab trace</summary><table><thead><tr><th>ID</th><th>Start (s)</th><th>Tab</th><th>Title</th><th>Dwell (s)</th></tr></thead><tbody>${raw}</tbody></table></details>
<h2>Timeline segments</h2><ol>${timeline}</ol><h2>Organized topic lanes</h2><ol>${organized}</ol></main></html>`;

await mkdir('tests/artifacts', { recursive: true });
await writeFile('tests/artifacts/segment-report.html', result);
console.log('Wrote tests/artifacts/segment-report.html');
