import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

interface Check {
  id: string;
  rule: string;
  state: 'proved' | 'rattle' | 'typescript' | 'by_hand';
  kind?: number;
  setting?: string;
  spec?: string;
  source: string;
  says: string;
  doesNotSay: string;
}

const root = new URL('../../', import.meta.url);
const checks: Check[] = JSON.parse(readFileSync(new URL('docs/rattle-checks.json', root), 'utf8'));
const proved = checks.filter((c) => c.state === 'proved');

test('every row names a source file that exists', () => {
  assert.ok(checks.length > 0);
  for (const c of checks) assert.ok(existsSync(new URL(c.source, root)), `${c.id}: ${c.source}`);
});

test('a proved row names a kind, a setting and a spec file under core/specs that exists', () => {
  assert.ok(proved.length > 0);
  for (const c of proved) {
    assert.equal(typeof c.kind, 'number', `${c.id} kind`);
    assert.ok(c.setting, `${c.id} setting`);
    assert.ok(c.spec?.startsWith('core/specs/'), `${c.id} spec`);
    assert.ok(existsSync(new URL(c.spec!, root)), `${c.id}: ${c.spec}`);
  }
});

test("no row's text has an em dash, or the words verified, certified, secure, guaranteed", () => {
  for (const c of checks) {
    const text = JSON.stringify(c);
    assert.ok(!text.includes('\u2014'), `${c.id} has an em dash`);
    assert.ok(!/verified|certified|secure|guaranteed/i.test(text), `${c.id} has a banned word`);
  }
});

test('every says of a proved row contains "given the"', () => {
  for (const c of proved) assert.ok(c.says.includes('given the'), c.id);
});

test('ids are unique', () => {
  const ids = checks.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
});
