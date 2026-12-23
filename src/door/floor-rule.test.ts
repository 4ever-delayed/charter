import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CORE_PROGRAM } from '../core/client.js';
import type { Lease } from '../types.js';
import { CoreShadow } from './core-shadow.js';
import { floorAnswerText, floorFields, floorOf, floorQuestion, floorVerdict, shownLease, type FloorQuestion, type PaidRecord } from './floor-rule.js';
import { coreRunsHere, FAKE_CORE, nodeProgram, seeded } from './test-core.js';

const HOUR = 3_600_000;
const TOP = (1n << 64n) - 1n;
const OPENED = 1_800_000_000_000;
const rec = (ticks: number, slept?: true): PaidRecord => ({ createdAt: OPENED, ticksPaidToHost: ticks, offer: { intervalSeconds: 3600 }, ...(slept ? { slept } : {}) });
const lease = (over: Record<string, unknown> = {}): Lease => ({ id: 'a'.repeat(32), offerId: 'o', job: { image: 'charter-home', args: {} }, state: 'running', createdAt: OPENED, paidIntervals: 3, paidThrough: OPENED + 3 * HOUR + 40_000, ...over }) as Lease;

test('an honest host\'s lease is shown as it is', () => {
  assert.deepEqual(shownLease(lease(), rec(3)), lease());
});

test('an early, missing or malformed paid time is shown as what the paid ticks bought at the least', () => {
  for (const paidThrough of [1, 0, -5, OPENED, OPENED + 3 * HOUR - 1, undefined, null, 'soon', NaN, Infinity, 1e300, 1.5]) {
    assert.equal(shownLease(lease({ paidThrough }), rec(3)).paidThrough, OPENED + 3 * HOUR, String(paidThrough));
  }
});

test('a later paid time is the host\'s own: a home that slept has more than its ticks say', () => {
  const l = lease({ paidThrough: OPENED + 36 * HOUR, sleep: { phase: 'asleep', hoursPerPaidHour: 12 } });
  assert.deepEqual(shownLease(l, rec(3, true)), l);
});

test('a lease the door has paid for is running: a host that says it still waits for its first tick would be paid at once', () => {
  for (const state of ['awaiting_first_tick', 'booting', 'whatever', undefined]) {
    const l = shownLease(lease({ state, paidThrough: undefined }), rec(1));
    assert.equal(l.state, 'running');
    assert.equal(l.paidThrough, OPENED + HOUR);
  }
});

test('a lease no tick was paid on, and one that is over, are shown as they are', () => {
  const waiting = lease({ state: 'awaiting_first_tick', paidIntervals: 0, paidThrough: undefined });
  assert.deepEqual(shownLease(waiting, rec(0)), waiting);
  for (const state of ['done', 'closed']) assert.deepEqual(shownLease(lease({ state, paidThrough: 1 }), rec(3)), lease({ state, paidThrough: 1 }));
});

test('a home nobody put to sleep through the door is not shown asleep: payers pay a sleeping home hours ahead', () => {
  const l = lease({ sleep: { phase: 'asleep', hoursPerPaidHour: 12 } });
  assert.equal('sleep' in shownLease(l, rec(3)), false);
  assert.deepEqual(shownLease(l, rec(3, true)).sleep, l.sleep);
});

test('kind 13: the later of what the host says and what was paid for', () => {
  const q = (opened: bigint, interval: bigint, ticks: bigint, said: bigint): FloorQuestion => ({ opened, interval, ticks, said });
  assert.deepEqual(floorVerdict(q(1000n, 3_600_000n, 2n, 1n)), { show: 7_201_000n });
  assert.deepEqual(floorVerdict(q(1000n, 3_600_000n, 2n, 9_000_000n)), { show: 9_000_000n });
  assert.deepEqual(floorVerdict(q(TOP, 1n, 1n, 0n)), { no: 'too_big' });
  assert.deepEqual(floorVerdict(q(0n, TOP, 2n, 0n)), { no: 'too_big' });
  assert.equal(floorAnswerText({ show: 7n }), 'show 7');
  assert.equal(floorAnswerText({ no: 'too_big' }), 'no too_big');
  assert.deepEqual(floorFields(q(1n, 2n, 3n, 4n)), [1n, 2n, 3n, 4n]);
});

test('the question asked is about the very time that is shown', () => {
  for (const paidThrough of [1, undefined, OPENED + 9 * HOUR]) {
    const l = lease({ paidThrough });
    assert.deepEqual(floorVerdict(floorQuestion(l, rec(3))!), { show: BigInt(shownLease(l, rec(3)).paidThrough!) });
  }
  assert.equal(floorQuestion(lease({ state: 'closed' }), rec(3)), undefined);
  assert.equal(floorQuestion(lease(), rec(0)), undefined);
  assert.equal(floorOf(rec(3)), OPENED + 3 * HOUR);
});

const core = (o: Partial<ConstructorParameters<typeof CoreShadow>[0]>) => {
  const dir = mkdtempSync(join(tmpdir(), 'floor-core-'));
  const c = new CoreShadow({ file: join(dir, 'core.jsonl'), stateFile: join(dir, 'state.json'), differsFile: join(dir, 'differs.json'), answerMs: 10_000, waitMs: 10_000, log: () => undefined, ...nodeProgram(FAKE_CORE), ...o });
  return { c, read: (f: string) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as Record<string, unknown> };
};
const Q = floorQuestion(lease({ paidThrough: 1 }), rec(3))!;
const SHOWN = { show: BigInt(OPENED + 3 * HOUR) };

test('kind 13 in charge: a yes to the time shown, and none to another', async () => {
  const { c, read } = core({ floor: 'on' });
  try {
    assert.equal(await c.floors!.decide('l', Q, SHOWN), true);
    assert.equal(await c.floors!.decide('l', Q, { show: SHOWN.show - 1n }), false);
    assert.equal(read('state.json').what, 'a paid time was not checked');
    assert.equal(read('state.json').blocked, 1);
  } finally {
    await c.stop();
  }
});

test('kind 13 in shadow: another answer is written for the ops check', async () => {
  const { c, read } = core({ floor: 'shadow' });
  try {
    c.floors!.ask('l', Q, SHOWN);
    await c.settled();
    assert.equal(c.counts.different, 0);
    c.floors!.ask('l', Q, { show: 5n });
    await c.settled();
    assert.match(String(read('differs.json').why), /^lease l: kind 13 \(floor\) says show \d+ where the door says show 5$/);
  } finally {
    await c.stop();
  }
});

const ask = (input: string): string => {
  const r = spawnSync(CORE_PROGRAM, [], { input, env: {}, encoding: 'latin1', maxBuffer: 1 << 28 });
  assert.equal(r.status, 0, String(r.error ?? r.signal ?? r.stderr));
  return r.stdout;
};

test('charter-core answers 200,000 random questions of kind 13 as floorVerdict does', { skip: coreRunsHere() }, () => {
  const below = seeded(31);
  const any = (): bigint => [0n, 1n, TOP, TOP - 1n, TOP / 2n][below(24)] ?? (below(3) ? BigInt(below(2_000_000)) : (BigInt(below(1 << 30)) << 34n) | BigInt(below(1 << 30)));
  const seen = { host: 0, floor: 0, big: 0 };
  const qs = Array.from({ length: 200_000 }, (): FloorQuestion => {
    const [opened, interval, ticks] = [any(), any(), below(4) ? BigInt(below(1000)) : any()];
    const floor = opened + interval * ticks;
    return { opened, interval, ticks, said: below(3) || floor < 3n || floor > TOP - 3n ? any() : floor + BigInt(below(7) - 3) };
  });
  const got = ask(qs.map((q, i) => `13 ${i} ${floorFields(q).join(' ')}\n`).join('')).split('\n');
  qs.forEach((q, i) => {
    const want = floorVerdict(q);
    assert.equal(got[i], `13 ${i} ${floorAnswerText(want)}`, JSON.stringify(q, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v)));
    seen['no' in want ? 'big' : want.show === q.said ? 'host' : 'floor']++;
  });
  assert.ok(Object.values(seen).every((n) => n > 5000), JSON.stringify(seen));
});

test('charter-core never answers a kind 13 line it cannot read but as unreadable', { skip: coreRunsHere() }, () => {
  const bad = ['13 7', '13 7 1 2 3', '13 7 1 2 3 4 5', '13 7 01 2 3 4', '13 7 1 2 3 -4', '13 7 1 2 3 18446744073709551616', '13 7 1 2 3 4 '];
  assert.equal(ask(bad.map((l) => `${l}\n`).join('')), '1 0 no unreadable\n'.repeat(bad.length));
});
