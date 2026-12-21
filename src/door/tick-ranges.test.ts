import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TickRanges } from './tick-ranges.js';

const P = 5000n;
const fresh = () => join(mkdtempSync(join(tmpdir(), 'ranges-')), 'signed.json');
const at = (charged: bigint, unanswered = 0n, amount = P) => ({ price: P, charged, unanswered, voucher: charged + amount });

test('one tick is signed the same range again, and never a second one, whatever the record says and after a restart', () => {
  const file = fresh();
  const a = { lease: 'a', index: 0 };
  assert.equal(new TickRanges(file).take('ch', a, at(50_000n)), true);
  assert.equal(new TickRanges(file).take('ch', a, at(50_000n)), true, 'an honest retry');
  assert.equal(new TickRanges(file).take('ch', a, at(45_000n)), true, 'a lower number gives a host nothing');
  for (const claimed of [50_001n, 54_999n, 55_000n, 60_000n]) assert.equal(new TickRanges(file).take('ch', a, at(claimed)), false, `claimed ${claimed}`);
  assert.equal(new TickRanges(file).take('ch', { lease: 'a', index: 1 }, at(55_000n)), true, 'the next tick');
  assert.equal(new TickRanges(file).take('ch', a, at(50_000n)), false, 'a tick before the last one is over');
});

test('a range another tick was charged for is that tick\'s: an honest host\'s failed tick can still be paid', () => {
  const r = new TickRanges(fresh());
  const [a, b] = [{ lease: 'a', index: 0 }, { lease: 'b', index: 0 }];
  assert.ok(r.take('ch', a, at(50_000n)));
  assert.ok(r.take('ch', b, at(50_000n)), 'b is signed the same number and the host charges it');
  assert.ok(r.take('ch', a, at(55_000n)), 'a was never charged');
  assert.equal(r.take('ch', b, at(60_000n)), false, 'b was');
});

test('a range booked as spent stays with its tick, so the tick after a lost answer can be paid', () => {
  const r = new TickRanges(fresh());
  const [lost, next] = [{ lease: 'a', index: 0 }, { lease: 'b', index: 0 }];
  assert.ok(r.take('ch', lost, at(50_000n)));
  assert.ok(r.take('ch', next, at(50_000n, 55_000n)));
  assert.ok(r.take('ch', next, at(55_000n, 55_000n)), 'the host had charged the lost one');
  assert.equal(r.take('ch', next, at(60_000n, 55_000n)), false);
  assert.equal(r.take('ch', lost, at(60_000n, 55_000n)), false);
});

test('may() answers as take() would and changes nothing; a file that does not parse signs nothing', () => {
  const file = fresh();
  const r = new TickRanges(file);
  const a = { lease: 'a', index: 0 };
  assert.ok(r.may('ch', a, at(50_000n)));
  assert.ok(r.may('ch', a, at(55_000n)));
  writeFileSync(file, '{');
  assert.throws(() => r.take('ch', a, at(50_000n)));
});

test('any order of signing, claiming and restarting: no more is signed than one price for each tick', () => {
  let s = 1;
  const below = (n: number): number => ((s = (Math.imul(s, 1_103_515_245) + 12_345) >>> 0) >>> 8) % n;
  let refused = 0;
  for (let run = 0; run < 400; run++) {
    const file = fresh();
    let max = 50_000n;
    let record = 50_000n;
    let unanswered = 0n;
    const ticks = new Set<string>();
    for (let i = 0; i < 60; i++) {
      const tick = { lease: String(below(4)), index: Math.floor(i / 20) };
      const amount = BigInt(1 + below(Number(P)));
      const q = at(record, unanswered, below(3) ? P : amount);
      if (new TickRanges(file).take('ch', tick, q)) {
        ticks.add(`${tick.lease}:${tick.index}`);
        if (q.voucher > max) max = q.voucher;
        if (below(6) === 0 && q.voucher > unanswered) unanswered = q.voucher;
      } else refused++;
      // The host claims anything it was signed for, or shows the door an old number.
      record = below(3) ? record : BigInt(below(Number(max) + 1));
      if (below(4) === 0) record = max;
      assert.ok(max - 50_000n <= P * BigInt(ticks.size), `run ${run}, step ${i}: ${max - 50_000n} for ${ticks.size} ticks`);
    }
  }
  assert.ok(refused > 1000, String(refused));
});
