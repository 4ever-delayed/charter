import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CORE_PROGRAM } from '../core/client.js';
import { capitalAtRisk, CapitalBook } from './capital.js';
import { CoreShadow, type DepositCore } from './core-shadow.js';
import { capitalAllocator, HostRegistry } from './hosts.js';
import { coreRunsHere, FAKE_CORE, nodeProgram } from './test-core.js';
import { depositAnswerText, depositFields, depositVerdict, type DepositQuestion } from './deposit-rule.js';

const TOP = (1n << 64n) - 1n;
const q = (o: Partial<DepositQuestion>): DepositQuestion => ({ deposit: 100_000n, cap: 1_000_000n, tier: 0n, locked: 0n, ...o });

test('a first deposit inside its tier gives the deposit', () => {
  assert.deepEqual(depositVerdict(q({})), { give: 100_000n });
  assert.equal(depositAnswerText(depositVerdict(q({}))), 'give 100000');
  assert.deepEqual(depositFields(q({ tier: 7n, locked: 3n })), [100_000n, 1_000_000n, 7n, 3n]);
});

test('a deposit that would pass the tier cap is refused, one that fills it exactly is given', () => {
  assert.deepEqual(depositVerdict(q({ tier: 900_000n })), { give: 100_000n });
  assert.deepEqual(depositVerdict(q({ tier: 900_001n })), { no: 'cap' });
  assert.deepEqual(depositVerdict(q({ cap: 0n })), { no: 'cap' });
  assert.equal(depositAnswerText({ no: 'cap' }), 'no cap');
});

test('a host that already holds its deposit gets no second one', () => {
  assert.deepEqual(depositVerdict(q({ locked: 100_000n, tier: 100_000n })), { no: 'host' });
  assert.deepEqual(depositVerdict(q({ locked: 100_001n, tier: 100_001n })), { no: 'host' });
  assert.deepEqual(depositVerdict(q({ locked: 99_999n, tier: 99_999n })), { give: 100_000n }, 'under one deposit at risk: a top-up');
  assert.deepEqual(depositVerdict(q({ deposit: 0n })), { no: 'host' }, 'a deposit of nothing is never given');
  // Its own deposit counts first, even when the tier is also full.
  assert.deepEqual(depositVerdict(q({ locked: 100_000n, tier: 1_000_000n })), { no: 'host' });
});

test('numbers at the top of 64 bits: no too_big, never a wrapped sum', () => {
  assert.deepEqual(depositVerdict(q({ cap: TOP, tier: TOP, deposit: 1n })), { no: 'too_big' });
  assert.deepEqual(depositVerdict(q({ cap: TOP, tier: TOP - 1n, deposit: 1n })), { give: 1n });
  assert.deepEqual(depositVerdict(q({ cap: TOP, tier: 1n, deposit: TOP })), { no: 'too_big' });
  // A number no line can carry.
  assert.deepEqual(depositVerdict(q({ tier: TOP + 1n })), { no: 'too_big' });
  assert.deepEqual(depositVerdict(q({ locked: -1n })), { no: 'too_big' });
});

/** capitalAllocator's decision before it was a function, kept here word for word as a second opinion. */
function before(x: DepositQuestion): bigint | 'over_cap' {
  if (x.locked >= x.deposit) return 'over_cap';
  return x.tier + x.deposit <= x.cap ? x.deposit : 'over_cap';
}

test('100,000 random questions: the rule gives what capitalAllocator gave before it, and only inside the cap', () => {
  let s = 3;
  const below = (n: number): number => ((s = (Math.imul(s, 1_103_515_245) + 12_345) >>> 0) >>> 8) % n;
  // The door's own caps are at most 18 digits (src/door/config.ts), so under 2^64.
  const capOf = (): bigint => [0n, 1n, 10n ** 18n - 1n][below(30)] ?? BigInt(below(200));
  const num = (): bigint => [0n, 1n, TOP, TOP - 1n][below(40)] ?? BigInt(below(200));
  const counts = { give: 0, host: 0, cap: 0, too_big: 0 };
  for (let run = 0; run < 100_000; run++) {
    const x: DepositQuestion = { deposit: num(), cap: capOf(), tier: num(), locked: num() };
    const said = depositVerdict(x);
    counts['give' in said ? 'give' : said.no]++;
    assert.equal('give' in said ? said.give : 'over_cap', before(x), JSON.stringify(depositFields(x).map(String)));
    if ('give' in said) assert.ok(said.give === x.deposit && x.locked < x.deposit && x.tier + x.deposit <= x.cap);
  }
  for (const [k, v] of Object.entries(counts)) assert.ok(v > 100, `${k}: ${v}`);
});

/** Questions whose numbers sit where the rule turns: beside each other, beside 0 and beside 2^64, and anywhere. */
function hard(n: number, seed: number): DepositQuestion[] {
  let s = seed;
  const rnd = (): number => {
    s = (Math.imul(s, 1_103_515_245) + 12_345) >>> 0;
    return s >>> 8;
  };
  const clip = (v: bigint): bigint => (v < 0n ? 0n : v > TOP ? TOP : v);
  const any = (): bigint => clip(((BigInt(rnd()) << 48n) | (BigInt(rnd()) << 24n) | BigInt(rnd())) >> BigInt(rnd() % 72));
  const near = (v: bigint): bigint => (rnd() % 6 === 0 ? any() : clip(v + BigInt(rnd() % 7) - 3n));
  return Array.from({ length: n }, () => {
    const deposit = rnd() % 8 === 0 ? TOP - BigInt(rnd() % 3) : rnd() % 2 ? BigInt(rnd() % 20) : any();
    const tier = rnd() % 8 === 0 ? TOP - BigInt(rnd() % 3) : rnd() % 2 ? BigInt(rnd() % 30) : any();
    return { deposit, tier, cap: near(tier + deposit), locked: rnd() % 3 ? near(deposit) : BigInt(rnd() % 10) };
  });
}

const ask = (input: string): string => {
  const r = spawnSync(CORE_PROGRAM, [], { input, env: {}, encoding: 'latin1', maxBuffer: 1 << 28 });
  assert.equal(r.status, 0, String(r.error ?? r.signal ?? r.stderr));
  return r.stdout;
};

test('charter-core answers 200,000 random questions of kind 3 as depositVerdict does', { skip: coreRunsHere() }, () => {
  const qs = hard(200_000, 13);
  const got = ask(qs.map((x, i) => `3 ${i} ${depositFields(x).join(' ')}\n`).join('')).split('\n');
  const kinds = new Map<string, number>();
  qs.forEach((x, i) => {
    const want = depositAnswerText(depositVerdict(x));
    const k = want.replace(/ \d+$/, '');
    kinds.set(k, (kinds.get(k) ?? 0) + 1);
    assert.equal(got[i], `3 ${i} ${want}`, depositFields(x).join(' '));
  });
  assert.equal(got.length, qs.length + 1);
  for (const k of ['give', 'no host', 'no cap', 'no too_big']) assert.ok((kinds.get(k) ?? 0) > 500, `${k}: ${kinds.get(k)}`);
});

test('charter-core never answers a kind 3 line it cannot read but as unreadable', { skip: coreRunsHere() }, () => {
  const good = '3 7 100000 1000000 900000 0';
  assert.equal(ask(`${good}\n3 8 100000 1000000 900001 0\n3 9 100000 1000000 100000 100000\n`), '3 7 give 100000\n3 8 no cap\n3 9 no host\n');
  const bad = [good + ' ', good + ' 1', '3 7 100000 1000000 900000', good.replace(' 0', ' 00'), good.replace(' 900000', ' 18446744073709551616'), good.replace('3 7', '3 07')];
  assert.equal(ask(bad.map((l) => l + '\n').join('')), '1 0 no unreadable\n'.repeat(bad.length));
});

/** A small seeded generator (mulberry32), so a failing run is replayed from its seed. */
function seeded(seed: number): (n: number) => number {
  let s = seed >>> 0;
  return (n) => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4_294_967_296) * n);
  };
}

const RUNS = 60;
const STEPS = 60;

/**
 * Random runs of the door's allocator: hosts register, pass and fail probes (three failures drop one), are funded, charged,
 * and withdrawn, with random deposits and caps. Before each deposit the door's own rule answers, and with `deposits` in
 * charge only its yes deposits. Checks the rule at every deposit, and gives what each run came to.
 * CHARTER_DEPOSIT_SEEDS=1-2000 (or one seed) runs those instead.
 */
async function depositRuns(deposits?: DepositCore): Promise<string[]> {
  const story: string[] = [];
  const [from, to] = (process.env.CHARTER_DEPOSIT_SEEDS ?? `1-${RUNS}`).split('-').map(Number) as [number, number?];
  for (let seed = from; seed <= (to ?? from); seed++) {
    const below = seeded(seed);
    const dir = mkdtempSync(join(tmpdir(), 'deposit-runs-'));
    const reg = new HostRegistry(join(dir, 'hosts.json'));
    const book = new CapitalBook(join(dir, 'capital.json'));
    const charged = new Map<string, bigint>();
    const locked = capitalAtRisk(book, (h) => charged.get(h) ?? 0n);
    const ids: string[] = [];
    const large = new Set<string>();
    const caps = {
      probeDeposit: BigInt(1 + below(5)) * 10_000n, hostDeposit: BigInt(1 + below(9)) * 10_000n,
      probeCap: BigInt(below(12)) * 10_000n + BigInt(below(3)), hostCap: BigInt(below(30)) * 10_000n + BigInt(below(3)),
    };
    const alloc = capitalAllocator({ registry: reg, locked, ...caps, largeHosts: large });
    const log: string[] = [];
    for (let step = 0; step < STEPS; step++) {
      const act = below(10);
      if (ids.length === 0 || act === 0) {
        const id = (reg.register(`https://h${seed}-${ids.length}.example`, step) as { hostId: string }).hostId;
        ids.push(id);
        if (below(5) === 0) large.add(id);
        log.push(`add ${ids.length - 1}`);
        continue;
      }
      const i = below(ids.length);
      const id = ids[i]!;
      if (act === 1) {
        const passed = below(3) > 0;
        reg.probeResult(id, passed, step);
        log.push(`probe ${i} ${passed}`);
      } else if (act === 2) {
        const c = (charged.get(id) ?? 0n) + BigInt(below(3)) * 5000n;
        charged.set(id, c > book.locked(id) ? book.locked(id) : c);
        log.push(`charge ${i}`);
      } else if (act === 3) {
        book.withdrawn(id, book.locked(id));
        charged.delete(id);
        log.push(`withdraw ${i}`);
      } else {
        const ruled = alloc.ruling!(id);
        const d = alloc(id);
        if (ruled === undefined) {
          assert.equal(d, 'over_cap', `seed ${seed}: an unknown or dropped host gets nothing`);
          log.push(`deposit ${i}: no host`);
          continue;
        }
        const { question: q, answer } = ruled;
        assert.equal(d, 'give' in answer ? answer.give : 'over_cap', `seed ${seed}: depositFor and its ruling are one`);
        const yes = 'give' in answer && (deposits ? await deposits.decide(id, q, answer) : true);
        if ('give' in answer) {
          // The rule, checked against the door's own records rather than the question it was sent.
          const standing = reg.all().filter((h) => (h.probes.passed > 0) === (reg.get(id)!.probes.passed > 0));
          assert.equal(standing.reduce((sum, h) => sum + locked(h.hostId), 0n), q.tier, `seed ${seed}: the tier is the standing's sum`);
          assert.ok(locked(id) < answer.give && q.tier + answer.give <= q.cap, `seed ${seed}: ${log.join(' ')}`);
        }
        if (yes) book.deposited(id, (answer as { give: bigint }).give);
        log.push(`deposit ${i}: ${depositAnswerText(answer)}${yes || !('give' in answer) ? '' : ' held'}`);
      }
    }
    story.push(`seed ${seed}: ${log.join(', ')}`);
  }
  return story;
}

let alone: Promise<string[]> | undefined;
const doorAlone = (): Promise<string[]> => (alone ??= depositRuns());

test('deposit runs: every deposit the door makes is inside its standing\'s cap, to a host that holds less than one', async () => {
  const runs = await doorAlone();
  const all = runs.join(' ');
  for (const k of ['give', 'no host', 'no cap']) assert.ok(all.split(k).length > 20, `${k}: ${all.split(k).length - 1}`);
});

const inCharge = (o: { program: string; args?: string[] }) => {
  const dir = mkdtempSync(join(tmpdir(), 'deposit-core-'));
  return new CoreShadow({ file: join(dir, 'core.jsonl'), stateFile: join(dir, 'state.json'), deposit: 'on', answerMs: 10_000, waitMs: 10_000, log: () => undefined, ...o });
};

test('deposit runs with kind 3 in charge: the same deposits as the door alone, every give asked', async () => {
  const core = inCharge(nodeProgram(FAKE_CORE));
  try {
    assert.deepEqual(await depositRuns(core.deposits), await doorAlone());
    assert.ok(core.counts.asked > 100, String(core.counts.asked));
    // `lost` counts record lines the disk did not keep up with: the answers themselves are all here.
    assert.deepEqual({ ...core.counts, asked: 0, same: 0, lost: 0 }, { asked: 0, same: 0, different: 0, otherVoucher: 0, unanswered: 0, lost: 0 });
  } finally {
    await core.stop();
  }
});

test('deposit runs, the real charter-core in charge: the same deposits as the door alone, every answer the same', { skip: coreRunsHere(), timeout: 600_000 }, async () => {
  const core = inCharge({ program: CORE_PROGRAM });
  try {
    const without = await doorAlone();
    assert.deepEqual(await depositRuns(core.deposits), without);
    // `lost` counts record lines the disk did not keep up with: the answers themselves are all here.
    assert.deepEqual({ ...core.counts, asked: 0, same: 0, lost: 0 }, { asked: 0, same: 0, different: 0, otherVoucher: 0, unanswered: 0, lost: 0 });
    console.log(`${CORE_PROGRAM}, deposit on: ${without.length} runs, ${core.counts.asked} deposits asked, all as the door alone`);
  } finally {
    await core.stop();
  }
});
