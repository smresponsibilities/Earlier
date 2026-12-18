import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { assertNoExhibitBAttachment, parseLicense } from './check-licenses.mjs';

test('accepts only reviewed SPDX identifiers and parses compound structure', () => {
  assert.deepEqual(parseLicense('(MIT OR ISC) AND Apache-2.0'), {
    expression:'(MIT OR ISC) AND Apache-2.0', ids:['Apache-2.0','ISC','MIT'],
  });
  for (const id of ['MIT','ISC','BSD-2-Clause','BSD-3-Clause','0BSD','Apache-2.0','MPL-2.0',
    'LGPL-3.0-or-later','GPL-3.0-or-later','AGPL-3.0-only']) assert.deepEqual(parseLicense(id).ids,[id]);
});

test('rejects missing, exceptions, custom refs, unreviewed alternatives, and broken syntax', () => {
  for (const expression of [null,'','UNLICENSED','MIT OR GPL-2.0-only','GPL-3.0-or-later WITH Classpath-exception-2.0',
    'LicenseRef-Private','SEE LICENSE IN COPYING','MIT AND','(MIT OR ISC','MIT OR ISC)','MIT ISC','MIT || ISC',
    'MIT or ISC','MIT OR ()','MIT+','(' .repeat(19) + 'MIT' + ')'.repeat(19)]) assert.throws(() => parseLicense(expression));
});

test('Exhibit B attachment scan detects source-header wording and the no-exception variant', () => {
  for (const text of [
    '/* This Source Code Form is “Incompatible With\n * Secondary Licenses”, as defined by the MPL. */',
    '// SPDX-License-Identifier: MPL-2.0-no-copyleft-exception',
  ]) assert.throws(() => assertNoExhibitBAttachment(text,'fixture.ts'), /Exhibit B/);
  assert.doesNotThrow(() => assertNoExhibitBAttachment('This Source Code Form is subject to the terms of the MPL, v. 2.0.','fixture.ts'));
});

const moduleUrl = new URL('./check-licenses.mjs', import.meta.url).href;
for (const [label, call] of [
  ['NOASSERTION', "parseLicense('NOASSERTION')"],
  ['UNLICENSED', "parseLicense('UNLICENSED')"],
  ['GPL-2.0-only', "parseLicense('GPL-2.0-only')"],
  ['malformed SPDX', "parseLicense('(MIT OR')"],
  ['MPL Exhibit B', "assertNoExhibitBAttachment('This Source Code Form is Incompatible With Secondary Licenses', 'synthetic.ts')"],
]) test(label + ' exits non-zero', () => {
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval',
    `import { parseLicense, assertNoExhibitBAttachment } from ${JSON.stringify(moduleUrl)}; ${call}`],
  { encoding: 'utf8', timeout: 10_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /SPDX|Exhibit B/);
});
