import http from 'node:http';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const nav = '<nav><a href="/">Start</a> · <a href="/article">Article</a> · <a href="/diagram">Diagram</a> · <a href="/login">Fake login</a> · <a href="/checkout">Fake checkout</a></nav>';
const html = (title, content) => '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="icon" href="data:,"><title>' + title + '</title><body><header><p>EARLIER · SYNTHETIC WINDOWS FIXTURE</p>' + nav + '</header><main><h1>' + title + '</h1>' + content + '</main></body></html>';
const pages = new Map([
  ['/', html('Local fixture', '<p>Use the fixture navigation to create synthetic visits. Never enter personal information.</p>')],
  ['/article', html('Synthetic article', '<p>Local museum notes: blue ceramic, amber glass and a fictional compass.</p>' + '<p>Prepared material for visual scrub testing.</p>'.repeat(40))],
  ['/diagram', html('Synthetic diagram', '<svg viewBox="0 0 320 120" width="320" role="img" aria-label="Blue square beside an amber circle"><rect x="12" y="10" width="100" height="100" fill="#1657a3"/><circle cx="207" cy="60" r="50" fill="#e99e28"/></svg>')],
  ['/login', html('Synthetic login', '<p>Test fixture only: do not enter real values.</p><label>Fake user <input autocomplete="off"></label><label>Fake password <input type="password" autocomplete="off"></label>')],
  ['/checkout', html('Synthetic checkout', '<p>No purchase is possible. Do not enter payment details.</p><label>Fake card number <input autocomplete="cc-number" inputmode="numeric"></label>')],
]);
export function createFixture() {
  return http.createServer((req, res) => {
    // Ignore query parameters for routing without echoing them or following redirects.
    // Keep exact fixture paths; do not normalize arbitrary request targets.
    const path = (req.url ?? '').split('?', 1)[0];
    const allowed = req.method === 'GET' || req.method === 'HEAD';
    const valid = pages.has(path) || path === '/api/health';
    const status = !allowed ? 405 : valid ? 200 : 404;
    const json = path === '/api/health' && status === 200;
    res.writeHead(status, {
      'content-type': json ? 'application/json' : 'text/html; charset=utf-8',
      'content-security-policy': "default-src 'none'; img-src data:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...(allowed ? {} : {allow:'GET, HEAD'}),
    });
    res.end(req.method === 'HEAD' ? undefined : json ? '{"ok":true,"fixture":"earlier-windows"}' : status === 200 ? pages.get(path) : '');
  });
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const readyFile = process.argv[2];
  if (!readyFile) throw new Error('Provide an isolated ready-file path.');
  const server = createFixture();
  server.listen(0, '127.0.0.1', () => {
    writeFileSync(readyFile, String(server.address().port), {flag:'wx'});
  });
}
