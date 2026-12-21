import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_RANGES, rangeAnswerText, rangeVerdict, type RangeQuestion } from './tick-range-rule.js';
import { TickRanges } from './tick-ranges.js';

const TOP = (1n << 64n) - 1n;
const q = (o: Partial<RangeQuestion>): RangeQuestion => ({ price: 5000n, elsewhere: 0n, floor: 50_000n, voucher: 55_000n, late: 0n, mine: [], ...o });

test('the first voucher of a tick takes its price', () => {
  assert.deepEqual(rangeVerdict(q({})), { take: 5000n });
  assert.equal(rangeAnswerText(rangeVerdict(q({}))), 'take 5000');
});

test('a second full price for the same tick is refused', () => {
  assert.deepEqual(rangeVerdict(q({ mine: [[50_000n, 55_000n]], floor: 60_000n, voucher: 65_000n })), { no: 'price' });
  assert.equal(rangeAnswerText({ no: 'price' }), 'no price');
});

test('a re-sign over the same part owns the same part', () => {
  assert.deepEqual(rangeVerdict(q({ mine: [[50_000n, 55_000n]], floor: 50_000n, voucher: 55_000n })), { take: 5000n });
  // A voucher under the part the tick owns adds nothing to it.
  assert.deepEqual(rangeVerdict(q({ mine: [[50_000n, 55_000n]], floor: 45_000n, voucher: 50_000n })), { no: 'price' });
  assert.deepEqual(rangeVerdict(q({ mine: [[50_000n, 55_000n]], floor: 60_000n, voucher: 60_000n })), { take: 5000n });
});

test('a tick paid on another channel gets nothing more here', () => {
  assert.deepEqual(rangeVerdict(q({ elsewhere: 5000n })), { no: 'price' });
  assert.deepEqual(rangeVerdict(q({ elsewhere: 5000n, floor: 0n, voucher: 1n })), { no: 'price' });
  assert.deepEqual(rangeVerdict(q({ elsewhere: 5000n, voucher: 50_000n })), { take: 0n }, 'nothing new is no new part');
});

test('a late tick, nine ranges and ranges out of order are refused by name', () => {
  assert.deepEqual(rangeVerdict(q({ late: 1n })), { no: 'late' });
  const nine = Array.from({ length: MAX_RANGES + 1 }, (_, i) => [BigInt(i * 10), BigInt(i * 10 + 1)] as const);
  assert.deepEqual(rangeVerdict(q({ mine: nine })), { no: 'many' });
  assert.deepEqual(rangeVerdict(q({ price: 10_000n, mine: nine.slice(0, MAX_RANGES) })), { take: 5000n + 8n });
  assert.deepEqual(rangeVerdict(q({ mine: [[5n, 5n]] })), { no: 'order' });
  assert.deepEqual(rangeVerdict(q({ mine: [[20n, 30n], [5n, 10n]] })), { no: 'order' });
  assert.deepEqual(rangeVerdict(q({ mine: [[5n, 10n], [9n, 30n]] })), { no: 'order' });
  assert.deepEqual(rangeVerdict(q({ price: 10_000n, mine: [[5n, 10n], [10n, 30n]] })), { take: 5025n }, 'touching is in order');
});

test('numbers at the top of 64 bits: no too_big, never a wrapped sum', () => {
  assert.deepEqual(rangeVerdict(q({ price: TOP, elsewhere: TOP, floor: 0n, voucher: TOP })), { no: 'too_big' });
  assert.deepEqual(rangeVerdict(q({ price: TOP, elsewhere: 0n, floor: 0n, voucher: TOP })), { take: TOP });
  assert.deepEqual(rangeVerdict(q({ price: TOP, elsewhere: 1n, floor: 0n, voucher: TOP })), { no: 'too_big' });
});

/** The decision of TickRanges before it was a function, kept here word for word as a second opinion. */
function before(q: RangeQuestion): boolean {
  if (q.late) return false;
  const without = (rs: Array<[bigint, bigint]>, from: bigint, to: bigint) =>
    rs.flatMap(([a, b]): Array<[bigint, bigint]> => [...(a < from ? [[a, b < from ? b : from] as [bigint, bigint]] : []), ...(b > to ? [[a > to ? a : to, b] as [bigint, bigint]] : [])]);
  const mine = q.mine.map(([a, b]) => [a, b] as [bigint, bigint]);
  const next = q.voucher > q.floor ? [...without(mine, q.floor, q.voucher), [q.floor, q.voucher] as [bigint, bigint]] : mine;
  return q.elsewhere + next.reduce((s, [a, b]) => s + b - a, 0n) <= q.price;
}

/** A book on disk that holds exactly these numbers for channel `ch`, lease `a`, tick 1. */
function bookOf(question: RangeQuestion, file: string): void {
  const all: Record<string, { charged: string; leases: Record<string, { index: number; ranges: [string, string][] }> }> = {
    ch: { charged: String(question.floor), leases: { a: { index: 1, ranges: question.mine.map(([x, y]) => [String(x), String(y)]) } } },
  };
  if (question.elsewhere > 0n) all.other = { charged: '0', leases: { a: { index: 1, ranges: [['0', String(question.elsewhere)]] } } };
  if (question.late) all.later = { charged: '0', leases: { a: { index: 2, ranges: [] } } };
  writeFileSync(file, JSON.stringify(all));
}

// The book keeps a tick's parts in any order (they were appended), and TickRanges sorts them before it asks.
test('100,000 random questions: TickRanges.may on a book of the same numbers answers as rangeVerdict', () => {
  let s = 7;
  const below = (n: number): number => ((s = (Math.imul(s, 1_103_515_245) + 12_345) >>> 0) >>> 8) % n;
  const num = (): bigint => [0n, 1n, TOP, TOP - 1n][below(40)] ?? BigInt(below(40));
  const dir = mkdtempSync(join(tmpdir(), 'range-rule-'));
  const counts = { take: 0, late: 0, price: 0, order: 0, many: 0, too_big: 0 };
  for (let run = 0; run < 100_000; run++) {
    const mine: Array<readonly [bigint, bigint]> = [];
    let at = BigInt(below(5));
    const n = below(12);
    for (let i = 0; i < n; i++) {
      // Mostly in order; sometimes touching, sometimes broken.
      const from = below(10) === 0 ? BigInt(below(40)) : at + BigInt(below(3));
      const to = from + BigInt(below(8)) + (below(10) === 0 ? 0n : 1n);
      mine.push([from, to]);
      at = to;
    }
    const question: RangeQuestion = { price: BigInt(below(60)), elsewhere: below(3) === 0 ? num() : 0n, floor: num(), voucher: num(), late: below(20) === 0 ? 1n : 0n, mine };
    const file = join(dir, `${run % 16}.json`);
    bookOf(question, file);
    const said = rangeVerdict({ ...question, mine: [...mine].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) });
    counts['take' in said ? 'take' : said.no]++;
    const may = new TickRanges(file).may('ch', { lease: 'a', index: 1 }, { price: question.price, charged: question.floor, unanswered: 0n, voucher: question.voucher });
    assert.equal(may, 'take' in said, `run ${run}: ${JSON.stringify(question, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v))}`);
    if (!('no' in said && ['many', 'order'].includes(said.no))) assert.equal(may, before(question), `run ${run}: against the rule as it was: ${JSON.stringify(question, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v))}`);
  }
  for (const [k, v] of Object.entries(counts)) assert.ok(v > 100, `${k}: ${v}`);
});
