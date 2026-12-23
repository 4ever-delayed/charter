/**
 * The paid time a payer is shown. Every payer (the home's own renew, the CLI, the lease page, the grant fund, the
 * allowance biller) pays the next tick when `paidThrough` is about to run out, and that time comes from the host, a
 * stranger: one that names an earlier time, or none, would be paid early, again and again. The door opened the lease and
 * paid each tick, and a tick buys at least one interval (asleep it buys more), so it never shows an earlier time than that.
 * charter-core answers the same as kind 13 (core/src/rules/floor.rt, core/specs/Floor.antt). Times are epoch ms.
 */
import { asleep } from '../sleep.js';
import type { Lease } from '../types.js';
import type { DoorLease } from './ledger.js';

/** What the rule reads of the door's own record of a lease. */
export type PaidRecord = Pick<DoorLease, 'createdAt' | 'ticksPaidToHost' | 'slept'> & { offer: Pick<DoorLease['offer'], 'intervalSeconds'> };

export interface FloorQuestion {
  /** When the door opened the lease: before its first tick, so the floor is never past what an honest host says. */
  opened: bigint;
  interval: bigint;
  /** Ticks the door has paid the host on it. */
  ticks: bigint;
  /** The paid time the host names, or 0 when it names none that is a time. */
  said: bigint;
}

export type FloorAnswer = { show: bigint } | { no: 'too_big' };

/** The largest number a line may carry. */
const TOP = (1n << 64n) - 1n;

/** Kind 13: the later of what the host says and what the paid ticks bought at the least. */
export function floorVerdict(q: FloorQuestion): FloorAnswer {
  const floor = q.opened + q.interval * q.ticks;
  if (floor > TOP) return { no: 'too_big' };
  return { show: q.said > floor ? q.said : floor };
}

/** The answer as charter-core writes it, after its kind and id: `show 7201000`, `no too_big`. */
export const floorAnswerText = (a: FloorAnswer): string => ('show' in a ? `show ${a.show}` : `no ${a.no}`);

/** A question's fields, in the order of its line. */
export const floorFields = (q: FloorQuestion): bigint[] => [q.opened, q.interval, q.ticks, q.said];

const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** The earliest the paid time of a lease can honestly end. */
export const floorOf = (rec: PaidRecord): number => rec.createdAt + rec.offer.intervalSeconds * 1000 * rec.ticksPaidToHost;

/** The later of the floor and `said`, a host's answer of any type. */
export const paidTimeShown = (rec: PaidRecord, said: unknown): number => Math.max(floorOf(rec), isTime(said) ? said : 0);

/** Kind 13's question about the time `said` (a host's answer of any type). */
export const askAbout = (rec: PaidRecord, said: unknown): FloorQuestion => ({
  opened: BigInt(rec.createdAt), interval: BigInt(rec.offer.intervalSeconds) * 1000n, ticks: BigInt(rec.ticksPaidToHost), said: isTime(said) ? BigInt(said) : 0n,
});

/** A lease whose next tick is a payer's to time: the door has paid a tick on it, and the host does not say it is over. */
const paying = (lease: Lease, rec: PaidRecord): boolean => rec.ticksPaidToHost > 0 && lease.state !== 'done' && lease.state !== 'closed';

/** Kind 13's question about a lease as its host answered it; undefined when it has no paid time to weigh. */
export const floorQuestion = (lease: Lease, rec: PaidRecord): FloorQuestion | undefined => (paying(lease, rec) ? askAbout(rec, lease.paidThrough) : undefined);

/**
 * A host's lease as payers are shown it. Besides the paid time, two things a host could say to be paid at once or hours
 * ahead: that a lease with a paid tick still waits for its first (it is `running`), and that a home is asleep which
 * nobody put to sleep through the door (`sleep` is left out).
 */
export function shownLease(lease: Lease, rec: PaidRecord): Lease {
  if (!paying(lease, rec)) return lease;
  const { sleep, ...rest } = lease;
  const kept = sleep !== undefined && (rec.slept || !asleep(lease)) ? { sleep } : {};
  return { ...rest, ...kept, state: 'running', paidThrough: paidTimeShown(rec, lease.paidThrough) };
}
