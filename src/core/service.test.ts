import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_CORE, nodeProgram } from '../door/test-core.js';
import { RULES } from './rules.js';
import { ServiceCore } from './service.js';

const DAY_CAP = RULES[4]!;
const COMMITMENT = RULES[5]!;

const make = (env: NodeJS.ProcessEnv, o: Partial<Parameters<typeof ServiceCore.create>[0]> = {}) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'service-core-'));
  const core = ServiceCore.create({ service: 'charter-test', dataDir, rules: [DAY_CAP, COMMITMENT], env, held: 'a test payment was not made', answerMs: 10_000, waitMs: 2000, log: () => undefined, ...nodeProgram(FAKE_CORE), ...o });
  return { core, dataDir, state: () => JSON.parse(readFileSync(join(dataDir, 'core-state.json'), 'utf8')) };
};

test('off: nothing runs, and the answer is the service\'s own', () => {
  assert.equal(make({}).core, undefined);
});

test('in charge: the state file says when it last answered its known questions rightly', async () => {
  const { core, state } = make({ CHARTER_CORE_GRANT: 'on' }, { checkMs: 50 });
  try {
    for (let i = 0; i < 100 && state().answeredAt === undefined; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(typeof state().answeredAt, 'number');
    assert.equal(state().blocked, 0);
    assert.equal(await core!.ruled(DAY_CAP, 'grant g', [0n, 1n, 5000n, 5000n], 'ok', true, 'why'), true);
  } finally {
    core!.stop();
  }
});

test('in charge: a program that answers a known question wrongly gives no yes, even to an answer it shares', async () => {
  // Kind 6 says no cap to everything: its known question is answered wrongly, and kind 5 is right.
  const wrong = nodeProgram(FAKE_CORE.replace("(no ? ' no ' + no : ' ok')", "(n[0] === 6n ? ' no cap' : no ? ' no ' + no : ' ok')"));
  const { core, state } = make({ CHARTER_CORE_GRANT: 'on' }, { checkMs: 50, ...wrong });
  try {
    for (let i = 0; i < 100 && core!.counts.asked === 0; i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(await core!.ruled(DAY_CAP, 'grant g', [0n, 1n, 5000n, 5000n], 'ok', true, 'it is unfit'), false);
    assert.equal(state().answeredAt, undefined);
    assert.equal(state().why, 'it is unfit');
  } finally {
    core!.stop();
  }
});

test('shadow: a number no line can carry is not asked, and the answer is the service\'s own', async () => {
  const { core, dataDir } = make({ CHARTER_CORE_GRANT: 'shadow' });
  try {
    assert.equal(await core!.ruled(COMMITMENT, 'grant g', [1n << 64n, 720n, 5000n], 'no too_big', false, 'why'), false);
    assert.equal(await core!.ruled(COMMITMENT, 'grant g', [3_960_000n, 720n, 5000n], 'ok', true, 'why'), true);
    await core!.settled();
    assert.equal(core!.counts.asked, 1);
    assert.equal(core!.counts.same, 1);
    assert.equal(existsSync(join(dataDir, 'core-state.json')), false);
    assert.equal(existsSync(join(dataDir, 'core-differs.json')), false);
  } finally {
    core!.stop();
  }
});
